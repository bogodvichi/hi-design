import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { SHARE_REVIEW_LOOPBACK } from '@open-design/contracts';
import { startShareReviewBridge } from '../../src/main/share-review-bridge.js';

it('returns a review ticket only to the configured share origin', async () => {
  const origin = 'https://share.test';
  const token = 'testsharecomment0001';
  const challenge = 'A'.repeat(43);
  const ticket = 'payload.' + 'B'.repeat(43);
  const issue = vi.fn();
  const daemon = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET') {
      response.end(JSON.stringify({ origin }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    issue(JSON.parse(body));
    response.end(JSON.stringify({ returnUrl: origin + '/hdw/share/' + token + '#review_ticket=' + ticket }));
  });
  daemon.listen(0, '127.0.0.1');
  await once(daemon, 'listening');
  const desktop = startShareReviewBridge({
    port: 0, resolveDaemonBaseUrl: async () => 'http://127.0.0.1:' + (daemon.address() as AddressInfo).port,
  });
  try {
    await once(desktop, 'listening');
    const url = new URL(SHARE_REVIEW_LOOPBACK);
    url.port = String((desktop.address() as AddressInfo).port);
    const headers = { Origin: origin, 'Content-Type': 'application/json' };
    const payload = { token, challenge, page: 1, reference: 'reference-1' };
    const request = { method: 'POST', headers, body: JSON.stringify(payload) };
    const wrongOrigin = await fetch(url, { ...request, headers: { ...headers, Origin: 'https://other.test' } });
    expect(wrongOrigin.status).toBe(403);
    expect(wrongOrigin.headers.get('access-control-allow-origin')).toBeNull();
    const preflight = await fetch(url, {
      method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(issue).not.toHaveBeenCalled();
    const exchange = await fetch(url, request);
    expect(exchange.status).toBe(200);
    expect(await exchange.json()).toEqual({ ticket });
    expect(exchange.headers.get('access-control-allow-origin')).toBe(origin);
    expect(issue).toHaveBeenCalledWith(payload);
  } finally {
    desktop.close();
    daemon.close();
  }
});

it('recovers when the loopback port is released after desktop startup', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const occupant = createServer();
  occupant.listen(0, '127.0.0.1');
  await once(occupant, 'listening');
  const { port } = occupant.address() as AddressInfo;
  const desktop = startShareReviewBridge({ port, resolveDaemonBaseUrl: async () => 'http://127.0.0.1' });
  try {
    const [error] = await once(desktop, 'error');
    expect(error.code).toBe('EADDRINUSE');
    const released = once(occupant, 'close');
    occupant.close();
    await released;
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(desktop.address()).toMatchObject({ address: '127.0.0.1', port });
  } finally {
    desktop.close();
    occupant.close();
    vi.useRealTimers();
  }
});
