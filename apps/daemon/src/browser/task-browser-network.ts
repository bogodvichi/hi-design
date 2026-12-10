import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as forward, type OutgoingHttpHeaders, type Server } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { compiledArtifactPath } from '../artifacts/compiled-artifact.js';
import { mimeFor } from '../projects.js';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a task browser port');
  return address.port;
}

export async function startTaskBrowserProxy(target?: URL) {
  const tunnels = new Set<Duplex>();
  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '');
    if (!target || !url || url.origin !== target.origin || url.username || url.password) {
      res.writeHead(403).end();
      return;
    }
    const headers: OutgoingHttpHeaders = { ...req.headers, host: target.host };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const upstream = forward(target.origin, {
      method: req.method, path: url.pathname + url.search, headers, timeout: 5000,
    }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    res.on('close', () => upstream.destroy());
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); });
    req.pipe(upstream);
  });
  server.on('connect', (req, socket, head) => {
    // Same-origin WebSockets include Vite's HMR connection.
    if (!target || req.url !== target.host) { socket.destroy(); return; }
    tunnels.add(socket);
    const upstream = connect(Number(target.port), target.hostname, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.once('close', () => { tunnels.delete(socket); upstream.destroy(); });
    socket.once('error', () => upstream.destroy());
    upstream.once('close', () => socket.destroy());
    upstream.once('error', () => socket.destroy());
  });
  server.on('upgrade', (_, socket) => socket.destroy());
  return { port: await listen(server), close() {
    server.close(); server.closeAllConnections();
    for (const socket of tunnels) socket.destroy();
  } };
}

const isAsset = (name: string) => name.length <= 1024 && !/[\\:\0]/.test(name)
  && name.split('/').every(segment => segment && !segment.startsWith('.') && segment !== 'node_modules');

export async function taskBrowserHtml(root: string, file: string) {
  if (!isAsset(file) || !/\.html?$/i.test(file)) throw new Error('Expected a task-relative HTML file');
  const resolved = await compiledArtifactPath(root, file);
  if (!(await stat(resolved)).isFile()) throw new Error('Expected a task HTML file');
  return resolved;
}

export async function startTaskBrowserFrame(root: string, file: string) {
  await taskBrowserHtml(root, file);
  const wrapper = `/__preview-${randomUUID()}`;
  const entry = `/${file.split('/').map(encodeURIComponent).join('/')}`;
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === wrapper) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(`<!doctype html><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><iframe title="Task preview" sandbox="allow-scripts allow-downloads" src="${entry}"></iframe>`);
        return;
      }
      const name = decodeURIComponent(pathname.slice(1));
      if (!isAsset(name)) { res.writeHead(404).end(); return; }
      const target = await compiledArtifactPath(root, name);
      const info = await stat(target);
      if (!info.isFile()) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': mimeFor(name), 'Content-Length': info.size, 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') { res.end(); return; }
      const data = createReadStream(target);
      res.on('close', () => data.destroy());
      data.on('error', () => res.destroy());
      data.pipe(res);
    })().catch(() => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  });
  const origin = `http://127.0.0.1:${await listen(server)}`;
  return { url: new URL(wrapper, origin), entry: new URL(entry, origin), close() { server.close(); server.closeAllConnections(); } };
}
