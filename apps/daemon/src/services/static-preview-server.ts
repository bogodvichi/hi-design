import express, { type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { gitPreviewResourcePath } from '../artifacts/preview-resource-path.js';

export type PreviewResourceReader = (
  file: string,
) => Promise<{ buffer: Buffer; mime: string } | null>;

export interface StaticPreviewHandle {
  server: Server;
  port: number;
  origin: string;
}

/**
 * Serve one directory on a daemon-owned loopback port. Each preview gets its
 * own Express instance so request handling stays isolated from the main API.
 */
export async function startStaticPreviewServer(options: {
  root: string;
  spa: boolean;
  readResource?: PreviewResourceReader;
  legacyGitResources?: boolean;
}): Promise<StaticPreviewHandle> {
  const app = express();
  app.disable('x-powered-by');
  if (options.legacyGitResources) {
    // Normalize the same decoded path that express.static would serve.
    app.use((request, response, next) => {
      let name: string;
      try {
        name = path.posix.normalize(decodeURIComponent(request.path).replaceAll('\\', '/')).slice(1);
      } catch {
        response.sendStatus(400);
        return;
      }
      const resource = gitPreviewResourcePath(name);
      if (resource !== name) {
        request.url = '/' + resource.split('/').map(encodeURIComponent).join('/');
      }
      next();
    });
  }
  // Do not enable dotfiles on express.static. Only registered task resources
  // may cross this boundary, through the same authorization as file preview.
  app.get('/.od-resources/*resource', async (request, response) => {
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      response.sendStatus(403);
      return;
    }
    const parts = request.params.resource;
    if (!Array.isArray(parts) || parts.some(part => !part || part.startsWith('.') || /[\\/:\0]/u.test(part))) {
      response.sendStatus(404);
      return;
    }
    const resource = await options.readResource?.('.od-resources/' + parts.join('/')).catch(() => null);
    if (!resource) {
      response.sendStatus(404);
      return;
    }
    response.set('Cache-Control', 'no-store').set('Cross-Origin-Resource-Policy', 'same-origin')
      .set('Content-Type', resource.mime).send(resource.buffer);
  });
  app.use(express.static(options.root, {
    dotfiles: 'ignore', etag: true, lastModified: true, index: 'index.html', fallthrough: true,
  }));
  if (options.spa) {
    app.get('/*splat', (request, response, next) => {
      const indexPath = path.join(options.root, 'index.html');
      if (!fs.existsSync(indexPath)) return next();
      response.sendFile(indexPath, { dotfiles: 'ignore' });
    });
  }
  app.use((_request, response) => { response.status(404).type('text/plain').send('Not found'); });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (response.headersSent) return _next(error);
    const status = typeof error === 'object' && error !== null && 'status' in error
      && typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 500;
    response.status(status >= 400 && status < 600 ? status : 500).type('text/plain').send('Static preview error');
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  // Bounded so a stuck browser connection cannot pin a daemon preview forever.
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 15_000;
  server.maxHeadersCount = 100;
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Cannot allocate static preview port');
  }
  return { server, port: address.port, origin: `http://127.0.0.1:${address.port}` };
}

export async function closeStaticPreviewServer(server: Server): Promise<void> {
  await new Promise<void>(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections();
      finish();
    }, 2000);
    server.close(() => finish());
    server.closeAllConnections();
  });
}
