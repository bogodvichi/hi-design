import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { SHARE_REVIEW_LOOPBACK, type ShareReviewDesktopRequest } from '@open-design/contracts';

const address = new URL(SHARE_REVIEW_LOOPBACK);
const desktopRoute = '/api/auth/share-review/desktop';
const ticketPattern = /^[\w-]{1,1024}\.[\w-]{43}$/;
const listenRetryDelayMs = 1_000;

interface ShareReviewBridgeOptions {
  resolveDaemonBaseUrl: () => Promise<string>;
  port?: number;
  onError?: (error: Error) => void;
}

async function readReviewRequest(request: IncomingMessage): Promise<ShareReviewDesktopRequest> {
  let body = '';
  for await (const chunk of request) {
    body += chunk.toString();
    if (body.length > 1024) throw new Error('Request is too large');
  }
  const { token, challenge, page, reference } = JSON.parse(body) as Partial<ShareReviewDesktopRequest>;
  if (typeof token !== 'string' || !/^[a-z0-9]{20}$/i.test(token)
    || typeof challenge !== 'string' || !/^[\w-]{43}$/.test(challenge)
    || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1
    || (reference !== undefined && (typeof reference !== 'string' || !/^[\w-]{1,200}$/.test(reference)))) {
    throw new Error('Invalid share review request');
  }
  return { token, challenge, page, reference };
}

export function startShareReviewBridge({ resolveDaemonBaseUrl, port = Number(address.port), onError }: ShareReviewBridgeOptions) {
  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    const localAddress = server.address();
    const origin = request.headers.origin;
    if (!localAddress || typeof localAddress === 'string'
      || request.headers.host !== address.hostname + ':' + localAddress.port
      || request.url !== address.pathname || !origin || origin === 'null'
      || (request.method !== 'OPTIONS' && request.method !== 'POST')) {
      response.writeHead(404).end();
      return;
    }
    const daemon = new URL(desktopRoute, await resolveDaemonBaseUrl());
    const policy = await fetch(daemon, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!policy.ok || (await policy.json()).origin !== origin) {
      response.writeHead(403).end();
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'POST');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      response.writeHead(204).end();
      return;
    }
    if (request.headers['content-type'] !== 'application/json') {
      response.writeHead(415).end();
      return;
    }
    let input;
    try {
      input = await readReviewRequest(request);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const handoff = await fetch(daemon, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input), signal: AbortSignal.timeout(13000), redirect: 'error',
    });
    if (!handoff.ok) {
      response.writeHead(handoff.status).end();
      return;
    }
    const destination = new URL((await handoff.json()).returnUrl);
    const ticket = new URLSearchParams(destination.hash.slice(1)).get('review_ticket');
    if (destination.origin !== origin || !ticket || !ticketPattern.test(ticket)) {
      response.writeHead(502).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ticket }));
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 3000 }, (request, response) => {
    void handle(request, response).catch(() => response.writeHead(503).end());
  });
  let listenRetry: NodeJS.Timeout | undefined;
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (!listenRetry || error.code !== 'EADDRINUSE') onError?.(error);
    if (error.code === 'EADDRINUSE') {
      listenRetry = setTimeout(() => server.listen(port, address.hostname), listenRetryDelayMs).unref();
    }
  });
  server.on('listening', () => { listenRetry = undefined; });
  server.once('close', () => clearTimeout(listenRetry));
  server.listen(port, address.hostname);
  server.unref();
  return server;
}
