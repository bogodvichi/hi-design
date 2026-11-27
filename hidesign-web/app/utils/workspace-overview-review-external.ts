import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

const reserved = new BlockList();
for (const [base, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) reserved.addSubnet(base, bits, 'ipv4');

const MAX_ASSET_BYTES = 64 * 1024 * 1024;
const ASSET_IDLE_TIMEOUT_MS = 15_000;

/** Freeze public static assets using their own HTTPS origin and no application session. */
export async function readOverviewReviewExternal(url: URL, deadline: AbortSignal, remainingRedirects = 4): Promise<{
  bytes: Buffer; url: URL; contentType: string;
}> {
  if (url.protocol !== 'https:' || url.port || url.username || url.password || isIP(url.hostname) || !url.hostname.includes('.')) {
    throw new Error('Expected a public HTTPS host');
  }
  deadline.throwIfAborted();
  const { address } = await lookup(url.hostname, { family: 4 });
  if (reserved.check(address, 'ipv4')) throw new Error('Expected a public IPv4 address');

  const idle = new AbortController();
  const signal = AbortSignal.any([deadline, idle.signal]);
  const onIdle = () => idle.abort(new DOMException('External asset download stalled', 'TimeoutError'));
  let timer = setTimeout(onIdle, ASSET_IDLE_TIMEOUT_MS);
  function resetIdleTimer() {
    clearTimeout(timer);
    timer = setTimeout(onIdle, ASSET_IDLE_TIMEOUT_MS);
  }
  try {
    // Connect to the checked address while using the original host for TLS and HTTP.
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      request({
        hostname: address, servername: url.hostname, port: 443, method: 'GET',
        path: url.pathname + url.search, headers: { Host: url.host }, signal, agent: false,
      }, resolve).on('error', reject).end();
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location && remainingRedirects > 0) {
      response.destroy();
      return readOverviewReviewExternal(new URL(response.headers.location, url), deadline, remainingRedirects - 1);
    }
    if (status !== 200 || Number(response.headers['content-length']) > MAX_ASSET_BYTES) {
      response.destroy();
      throw new Error(`External asset HTTP ${status}`);
    }
    resetIdleTimer();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_ASSET_BYTES) throw new Error('External asset exceeds archive limit');
      chunks.push(chunk);
      resetIdleTimer();
    }
    return { bytes: Buffer.concat(chunks, size), url, contentType: response.headers['content-type'] ?? '' };
  } catch (error) {
    // An aborted response stream may report ECONNRESET without the timeout reason.
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
