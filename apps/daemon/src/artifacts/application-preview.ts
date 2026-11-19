import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { RequestHandler } from 'express';
import type { ProjectPreviewUrlResponse } from '@open-design/contracts';
import type { ProjectPreviewScopeDeps } from '../server-context.js';

const HOST_PATTERN = /^od-preview-.*\.localhost\.?$/u;
const COOKIE = '__Host-od-preview';

interface ApplicationLease {
  taskId: string;
  scope: string;
  root: string;
  entry: string;
  hostname: string;
}

/** A read-only origin per task/application. All file reads retain scoped-route ACLs. */
export function createApplicationPreviews(options: {
  scopes: ProjectPreviewScopeDeps;
  daemonOrigin: () => string;
}): ApplicationPreviews {
  const leases = new Map<string, ApplicationLease>();
  const valid = (lease: ApplicationLease) => options.scopes.validate(lease.taskId, lease.scope);
  const fileUrl = (lease: ApplicationLease, file: string) =>
    `${options.daemonOrigin()}/api/projects/${encodeURIComponent(lease.taskId)}/preview/${lease.scope}/${file.split('/').map(encodeURIComponent).join('/')}`;

  function prepare(taskId: string, scope: string, root: string, entry: string): NonNullable<ProjectPreviewUrlResponse['application']> | null {
    const daemon = new URL(options.daemonOrigin());
    // Remote hosts need a separately provisioned wildcard preview domain. Never
    // send their browser to its own loopback interface.
    if (!['127.0.0.1', 'localhost'].includes(daemon.hostname)) return null;
    for (const [key, lease] of leases) if (!valid(lease)) leases.delete(key);
    const workspace = options.scopes.resolve(taskId, scope);
    const principal = workspace ? `${workspace.workspaceId}\0${workspace.workspaceMemberId}` : 'local';
    const hostname = `od-preview-${createHash('sha256').update(`${taskId}\0${root}\0${principal}`).digest('hex').slice(0, 32)}.localhost`;
    const lease = { taskId, scope, root, entry, hostname };
    leases.set(scope, lease);
    daemon.hostname = hostname;
    const origin = daemon.origin;
    return {
      url: `${origin}/_od_bootstrap?scope=${encodeURIComponent(scope)}`,
      baseHref: `${origin}/${entry.slice(root === '.' ? 0 : root.length + 1).split('/').slice(0, -1).map(encodeURIComponent).join('/')}`.replace(/\/?$/u, '/'),
      documentUrl: new URL(fileUrl(lease, entry)).pathname,
    };
  }

  const middleware: RequestHandler = async (req, res, next) => {
    if (!HOST_PATTERN.test(req.hostname.toLowerCase())) return next();
    // Reserve the entire hostname before API-token/origin middleware, including
    // direct navigation and requests without Fetch Metadata or an Origin header.
    if (!['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/api/')) {
      res.sendStatus(403);
      return;
    }
    const bootstrap = req.path === '/_od_bootstrap';
    const scope = bootstrap && typeof req.query.scope === 'string'
      ? req.query.scope
      : req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const lease = scope ? leases.get(scope) : undefined;
    if (!lease || lease.hostname !== req.hostname.toLowerCase() || !valid(lease)) {
      res.sendStatus(403);
      return;
    }
    try {
      const relative = decodeURIComponent(req.path).slice(1);
      if (relative.split('/').some((part) => part === '..' || part.includes('\\'))) {
        res.sendStatus(400);
        return;
      }
      const file = bootstrap ? lease.entry
        : relative.startsWith('.od-skills/') ? relative
          : [lease.root === '.' ? '' : lease.root, relative || 'index.html'].filter(Boolean).join('/');
      const upstream = await fetch(fileUrl(lease, file), {
        method: bootstrap ? 'HEAD' : req.method,
        redirect: 'error',
        ...(req.headers.range ? { headers: { Range: req.headers.range } } : {}),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (bootstrap && upstream.ok) {
        res.setHeader('Document-Isolation-Policy', 'isolate-and-credentialless');
        res.setHeader('Set-Cookie', `${COOKIE}=${lease.scope}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/`);
        const entry = lease.entry.slice(lease.root === '.' ? 0 : lease.root.length + 1);
        res.type('html').send(applicationShell(`/${entry.split('/').map(encodeURIComponent).join('/')}`));
        return;
      }
      if (bootstrap) {
        res.sendStatus(upstream.status);
        return;
      }
      res.status(upstream.status);
      for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const value = upstream.headers.get(header);
        if (value) res.setHeader(header, value);
      }
      if (req.method === 'HEAD' || !upstream.body) res.end();
      else {
        const stream = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream);
        res.on('close', () => stream.destroy());
        stream.on('error', () => res.destroy());
        stream.pipe(res);
      }
    } catch {
      if (!res.headersSent) res.sendStatus(502);
      else res.destroy();
    }
  };
  return { prepare, middleware };
}

/** Only the child srcDoc receives enhanced HTML. The URL shell relays messages. */
function applicationShell(entry: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{width:100%;height:100%;border:0;margin:0;display:block}</style></head><body><iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals allow-pointer-lock"></iframe><script>
  (function(){
    var child=document.querySelector('iframe'), queue=[];
    if(parent===window){
      var entry=${JSON.stringify(entry).replaceAll('<', '\\u003c')};
      fetch(entry).then(function(response){if(!response.ok)throw new Error('Preview unavailable');return response.text();}).then(function(html){
        var doc=new DOMParser().parseFromString(html,'text/html');
        if(!doc.querySelector('base')){var base=doc.createElement('base');base.href=new URL(entry,location.href).href;doc.head.prepend(base);}
        child.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
      }).catch(function(){document.body.textContent='Preview unavailable';});
      return;
    }
    function ready(){parent.postMessage({type:'od:srcdoc-transport-ready'},'*');}
    addEventListener('message',function(event){
      var data=event.data;
      if(event.source===parent){
        if(data&&data.type==='od:srcdoc-transport-shell-probe'){ready();return;}
        if(data&&data.type==='od:srcdoc-transport-activate'&&typeof data.html==='string'&&typeof data.generation==='string'){
          queue=[];child.srcdoc=data.html;
          return;
        }
        if(!child.hasAttribute('srcdoc')){queue.push(data);return;}
        child.contentWindow.postMessage(data,'*');
      }else if(event.source===child.contentWindow){
        parent.postMessage(data,'*');
      }
    });
    child.addEventListener('load',function(){queue.splice(0).forEach(function(data){child.contentWindow.postMessage(data,'*');});});
    ready();
  })();
  </script></body></html>`;
}

export interface ApplicationPreviews {
  prepare(taskId: string, scope: string, root: string, entry: string): NonNullable<ProjectPreviewUrlResponse['application']> | null;
  middleware: RequestHandler;
}
