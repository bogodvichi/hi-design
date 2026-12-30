import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import type { RequestHandler } from 'express';
import type { ProjectPreviewUrlResponse } from '@open-design/contracts';
import type { ProjectPreviewScopeDeps } from '../server-context.js';

const HOST_PATTERN = /^od-preview-.*\.localhost\.?$/u;
const COOKIE = '__Host-od-preview';
const ENTRY_SCOPE = 'odPreviewScope';

interface ApplicationLease {
  taskId: string;
  scope: string;
  root: string;
  entry: string;
  hostname: string;
  nativeDocument: boolean;
}

/** A read-only origin per task/application. All file reads retain scoped-route ACLs. */
export function createApplicationPreviews(options: {
  scopes: ProjectPreviewScopeDeps;
  daemonOrigin: () => string;
  applicationOrigin?: string;
}): ApplicationPreviews {
  const publicOrigin = options.applicationOrigin ? new URL(options.applicationOrigin) : null;
  if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.username || publicOrigin.password
    || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash
    || !/^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(publicOrigin.hostname))) {
    throw new Error('Application previews require a dedicated HTTPS wildcard origin');
  }
  const leases = new Map<string, ApplicationLease>();
  const valid = (lease: ApplicationLease) => options.scopes.validate(lease.taskId, lease.scope);
  const fileUrl = (lease: ApplicationLease, file: string) =>
    `${options.daemonOrigin()}/api/projects/${encodeURIComponent(lease.taskId)}/preview/${lease.scope}/${file.split('/').map(encodeURIComponent).join('/')}`;

  function prepare(taskId: string, scope: string, root: string, entry: string, nativeDocument = false): NonNullable<ProjectPreviewUrlResponse['application']> | null {
    const daemon = new URL(publicOrigin?.origin ?? options.daemonOrigin());
    // Remote hosts need a separately provisioned wildcard preview domain. Never
    // send their browser to its own loopback interface.
    if (!publicOrigin && !['127.0.0.1', 'localhost'].includes(daemon.hostname)) return null;
    for (const [key, lease] of leases) if (!valid(lease)) leases.delete(key);
    const workspace = options.scopes.resolve(taskId, scope);
    const previous = leases.get(scope);
    if (previous && (previous.root !== root || previous.entry !== entry)) {
      scope = options.scopes.mint(taskId, workspace ?? undefined);
    }
    const principal = workspace ? `${workspace.workspaceId}\0${workspace.workspaceMemberId}` : 'local';
    const logicalRoot = root.replace(/(?:^|\/)\.od-preview\/[a-f0-9]{64}$/, '') || '.';
    const hostname = `od-preview-${createHash('sha256').update(`${taskId}\0${logicalRoot}\0${principal}`).digest('hex').slice(0, 32)}.${publicOrigin?.hostname ?? 'localhost'}`;
    const lease = { taskId, scope, root, entry, hostname, nativeDocument };
    leases.set(scope, lease);
    daemon.hostname = hostname;
    const origin = daemon.origin;
    return {
      url: `${origin}/_od_bootstrap?scope=${encodeURIComponent(scope)}`,
      baseHref: `${origin}/_od/${scope}/${entry.slice(root === '.' ? 0 : root.length + 1).split('/').slice(0, -1).map(encodeURIComponent).join('/')}`.replace(/\/?$/u, '/'),
      documentUrl: new URL(fileUrl(lease, entry)).pathname,
      ...(nativeDocument ? { transport: 'document-url' as const } : {}),
    };
  }

  const middleware: RequestHandler = async (req, res, next) => {
    const hostname = req.hostname.toLowerCase();
    const reserved = HOST_PATTERN.test(hostname) || Boolean(publicOrigin
      && (hostname === publicOrigin.hostname || hostname.endsWith(`.${publicOrigin.hostname}`)));
    if (!reserved) return next();
    // Reserve the entire hostname before API-token/origin middleware, including
    // direct navigation and requests without Fetch Metadata or an Origin header.
    if (!['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/api/')) {
      res.sendStatus(403);
      return;
    }
    const bootstrap = req.path === '/_od_bootstrap';
    const scopedPath = /^\/_od\/([^/]+)\/(.*)$/.exec(req.path);
    const referrer = req.get('referer');
    let referrerScope: string | undefined;
    if (referrer) {
      try {
        const url = new URL(referrer);
        if (url.host === req.get('host')) {
          referrerScope = /^\/_od\/([^/]+)\//.exec(url.pathname)?.[1] ?? url.searchParams.get(ENTRY_SCOPE) ?? undefined;
        }
      }
      catch { /* no scope from an invalid referrer */ }
    }
    const entryScope = req.query[ENTRY_SCOPE];
    const scope = bootstrap && typeof req.query.scope === 'string'
      ? req.query.scope
      : scopedPath?.[1] ?? (typeof entryScope === 'string' ? entryScope : undefined)
        ?? referrerScope ?? req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const lease = scope ? leases.get(scope) : undefined;
    if (!lease || lease.hostname !== req.hostname.toLowerCase() || !valid(lease)) {
      res.sendStatus(403);
      return;
    }
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const relative = decodeURIComponent(scopedPath?.[2] ?? req.path.slice(1));
      if (relative.split('/').some((part) => part === '..' || part.includes('\\'))) {
        res.sendStatus(400);
        return;
      }
      const file = bootstrap ? lease.entry
        : /^\.od-(?:skills|resources)\//.test(relative) ? relative
          : [lease.root === '.' ? '' : lease.root, relative || 'index.html'].filter(Boolean).join('/');
      let upstream = await fetch(fileUrl(lease, file), {
        method: bootstrap ? 'HEAD' : req.method,
        redirect: 'error',
        signal: controller.signal,
        ...(req.headers.range ? { headers: { Range: req.headers.range } } : {}),
      });
      // Only native document navigation may use the SPA entry fallback. Missing
      // scripts, styles, data and runtime resources retain their actual status.
      if (!bootstrap && lease.nativeDocument && upstream.status === 404
        && req.headers['sec-fetch-mode'] === 'navigate'
        && ['document', 'iframe'].includes(String(req.headers['sec-fetch-dest']))
        && req.accepts('html') && relative && !relative.startsWith('.') && !path.posix.extname(relative)) {
        await upstream.body?.cancel();
        upstream = await fetch(fileUrl(lease, lease.entry), { method: req.method, redirect: 'error', signal: controller.signal });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (/^text\/html\b/i.test(upstream.headers.get('content-type') ?? '')) {
        res.setHeader('Document-Isolation-Policy', 'isolate-and-credentialless');
        if ((scopedPath || entryScope === lease.scope) && req.headers['sec-fetch-mode'] === 'navigate') {
          res.setHeader('Set-Cookie', `${COOKIE}=${lease.scope}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/`);
        }
      }
      if (bootstrap && upstream.ok) {
        res.setHeader('Document-Isolation-Policy', 'isolate-and-credentialless');
        res.setHeader('Set-Cookie', `${COOKIE}=${lease.scope}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/`);
        const entry = lease.entry.slice(lease.root === '.' ? 0 : lease.root.length + 1);
        // Vite applications resolve relative API routes against document.baseURI.
        // Keep the lease out of the pathname while retaining per-document authority.
        const encoded = entry.split('/').map(encodeURIComponent).join('/');
        const entryUrl = lease.nativeDocument && /(?:^|\/)\.od-preview\/[a-f0-9]{64}$/.test(lease.root)
          ? `/${encoded}?${ENTRY_SCOPE}=${encodeURIComponent(lease.scope)}`
          : `/_od/${lease.scope}/${encoded}`;
        res.type('html').send(lease.nativeDocument ? nativeApplicationShell(entryUrl) : applicationShell(entryUrl));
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
    var child=document.querySelector('iframe'), queue=[], generation=null, complete=false, probe=null;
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
          // A repeated ready handshake can reach a mounted document. Probe
          // that generation instead of destroying its live child frames.
          if(complete&&generation===data.generation&&child.getAttribute('srcdoc')===data.html){
            child.contentWindow.postMessage({type:'od:srcdoc-transport-ready-probe',generation:generation},'*');
            return;
          }
          generation=data.generation;complete=false;queue=[];child.srcdoc=data.html;
          return;
        }
        // The host can challenge the shell while the child still has its
        // initial about:blank document. Replay that challenge on child load.
        if(data&&data.type==='od:srcdoc-transport-ready-probe'){
          probe=data;
          if(!child.hasAttribute('srcdoc'))return;
        }
        if(!child.hasAttribute('srcdoc')){queue.push(data);return;}
        child.contentWindow.postMessage(data,'*');
      }else if(event.source===child.contentWindow){
        if(data&&data.type==='od:srcdoc-transport-activated'&&data.generation===generation&&data.bodyComplete){
          complete=true;
          if(probe&&data.probeId===probe.probeId)probe=null;
        }
        parent.postMessage(data,'*');
      }
    });
    child.addEventListener('load',function(){
      if(generation&&!complete){
        child.contentWindow.postMessage(probe&&probe.generation===generation
          ?probe:{type:'od:srcdoc-transport-ready-probe',generation:generation},'*');
      }
      queue.splice(0).forEach(function(data){child.contentWindow.postMessage(data,'*');});
    });
    ready();
  })();
  </script></body></html>`;
}

/** Application scripts run at their native URL; enhanced scripts run only in srcDoc. */
function nativeApplicationShell(entry: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe[data-od-application]{width:100%;height:100%;border:0;margin:0;display:block}</style></head><body><iframe data-od-application sandbox="allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals allow-pointer-lock"></iframe><script>
  (function(){
    var entry=${JSON.stringify(entry).replaceAll('<', '\\u003c')};
    if(parent===window){location.replace(entry);return;}
    var child=document.querySelector('[data-od-application]'),bridge=null,html=null,generation=null,ready=false,queue=[];
    function announce(){parent.postMessage({type:'od:srcdoc-transport-ready'},'*');}
    function forward(data){child.contentWindow.postMessage(data,'*');}
    function navigate(){
      ready=false;
      if(bridge){bridge.remove();bridge=null;}
      var url=new URL(entry,location.href);
      try{if(child.contentWindow.location.origin===location.origin)url=new URL(child.contentWindow.location.href);}catch(_){}
      url.searchParams.set('odApplicationGeneration',generation);
      child.src=url.href;
    }
    child.addEventListener('load',function(){
      if(!html)return;
      try{if(child.contentWindow.location.origin!==location.origin)return;}catch(_){return;}
      ready=false;
      if(bridge)bridge.remove();
      bridge=document.createElement('iframe');
      bridge.setAttribute('data-od-application-bridge','');
      bridge.hidden=true;
      bridge.setAttribute('sandbox','allow-scripts allow-same-origin');
      bridge.srcdoc=html;
      document.body.append(bridge);
    });
    addEventListener('message',function(event){
      var data=event.data;
      if(event.source===parent){
        if(data&&data.type==='od:srcdoc-transport-shell-probe'){announce();return;}
        if(data&&data.type==='od:srcdoc-transport-activate'&&typeof data.html==='string'&&typeof data.generation==='string'){
          if(ready&&html===data.html&&generation===data.generation){forward({type:'od:srcdoc-transport-ready-probe',generation:generation});return;}
          html=data.html;generation=data.generation;navigate();return;
        }
        if(!ready){queue.push(data);return;}
        forward(data);
      }else if(bridge&&event.source===bridge.contentWindow){
        if(data&&data.type==='od:srcdoc-transport-activated'&&data.generation===generation){
          ready=true;queue.splice(0).forEach(forward);
        }
        parent.postMessage(data,'*');
      }else if(event.source===child.contentWindow){parent.postMessage(data,'*');}
    });
    announce();
  })();
  </script></body></html>`;
}

export interface ApplicationPreviews {
  prepare(taskId: string, scope: string, root: string, entry: string, nativeDocument?: boolean): NonNullable<ProjectPreviewUrlResponse['application']> | null;
  middleware: RequestHandler;
}
