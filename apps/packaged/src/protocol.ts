import { net, protocol, session } from "electron";

const OD_SCHEME = "od";

import { isHarmlessSocketOptionError } from "./logging.js";

const OD_ENTRY_URL = `${OD_SCHEME}://app/`;
const OD_APP_ORIGIN = OD_ENTRY_URL.slice(0, -1);
const SCOPED_PREVIEW_PATH = /^\/api\/projects\/[^/]+\/preview\/(?:linked\/)?[A-Za-z0-9_-]{8,128}\/.+$/u;
const LINKED_PREVIEW_SCOPE = /^\/api\/projects\/[^/]+\/preview\/linked\/[a-f0-9-]{36}\//u;
type OdProtocolFetch = (request: Request) => Promise<Response>;

/**
 * The web sidecar's HTTP origin, or `null` when there is no usable one.
 *
 * `WebStatusSnapshot.url` is nullable at the source, so the nullability is
 * carried all the way into the proxy instead of being papered over at the
 * registration site with a placeholder address.
 */
type OdProtocolTarget = string | null;

/**
 * Supplies the CURRENT web sidecar address, consulted once per proxied
 * request.
 *
 * Deliberately a provider and not a plain string. The packaged restart
 * supervisor can respawn the web sidecar on a fresh ephemeral port, so a
 * snapshot would keep dialling the retired process. Resolving per request also
 * preserves the explicit unavailable state while a replacement starts.
 */
type OdProtocolTargetResolver = () => OdProtocolTarget;

protocol.registerSchemesAsPrivileged([
  {
    privileges: {
      corsEnabled: true,
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
    scheme: OD_SCHEME,
  },
]);

/**
 * Rewrite an incoming `od://` request onto the web sidecar's current address,
 * or report that there is nothing to rewrite onto.
 *
 * Returns `null` — rather than throwing — for both "no address" and "address
 * is not a URL". Throwing here used to escape the handler entirely (the call
 * sat outside its try/catch), which is precisely the unhandled-rejection shape
 * that surfaces as Electron's "JavaScript error in main process" dialog and
 * that the #895 catch exists to prevent. A `null` lets the caller answer with
 * an honest status instead.
 */
function toWebRuntimeUrl(webRuntimeUrl: OdProtocolTarget, requestUrl: string): string | null {
  if (webRuntimeUrl == null || webRuntimeUrl.length === 0) return null;
  let target: URL;
  try {
    target = new URL(webRuntimeUrl);
  } catch {
    return null;
  }
  const incoming = new URL(requestUrl);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  target.hash = incoming.hash;
  return target.toString();
}

const OD_PROXY_RETRYABLE_METHODS = new Set(["GET", "HEAD"]);

/**
 * Error tokens that mean the LOCAL machine is out of network resources —
 * sockets, file descriptors, ephemeral ports, kernel buffers. Kept as an
 * explicit whitelist: everything not listed here retains the proxy's normal
 * resilience behavior (undici fallback, transient retry).
 */
const OD_RESOURCE_EXHAUSTION_ERROR_TOKENS: readonly string[] = [
  "ERR_INSUFFICIENT_RESOURCES",
  "EMFILE",
  "ENFILE",
  "EADDRNOTAVAIL",
  "ENOBUFS",
];

/**
 * Is this failure the local machine running out of network resources?
 *
 * INVARIANT: a request that fails because this machine is out of
 * sockets/file descriptors must cost exactly ONE upstream attempt. Both of
 * the proxy's resilience layers amplify load, and when the failure is
 * exhaustion, amplification is precisely the wrong medicine: in the incident
 * that motivated this classifier, the undici fallback re-issued every failed
 * net.fetch (7890 doubled requests measured) and the linear-backoff transient
 * retry stacked another 1334 attempts on top — each new attempt consuming
 * exactly the resource the machine had already run out of, and prolonging the
 * outage it was trying to ride through.
 *
 * Matching looks at BOTH `Error.code` and the message because the two fetch
 * transports report differently: Electron's net.fetch surfaces Chromium
 * network-stack failures as plain Errors whose message carries the
 * `net::ERR_...` token while `code` stays unset, whereas Node/undici throws
 * ErrnoExceptions that carry the token in `code`.
 */
function isLocalResourceExhaustionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return OD_RESOURCE_EXHAUSTION_ERROR_TOKENS.some(
    (token) => code === token || error.message.includes(token),
  );
}
const OD_PROXY_RETRY_ATTEMPTS = 3;
const OD_PROXY_RETRY_BACKOFF_MS = 150; // 150ms, 300ms — throw path only, ~450ms worst-case added

type OdProxyRetryOptions = {
  attempts?: number;
  backoffMs?: number;
  delay?: (ms: number) => Promise<void>;
};

const defaultRetryDelay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Whether a hostname resolves to this machine. The `od://` proxy only
 * ever targets the local web sidecar (127.0.0.1 / localhost / ::1), so
 * a loopback target can safely bypass any configured HTTP proxy — the
 * request never leaves the machine, and routing it through an external
 * proxy (corporate VPN, Clash, V2ray, …) is what breaks login on the
 * subset of clients that have a proxy set without a loopback bypass.
 */
export function isLoopbackHost(hostname: string): boolean {
  // Strip brackets from the IPv6 literal form ([::1]) before comparing.
  const host = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  return (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.startsWith("127.")
  );
}

/**
 * Lazily create a single undici `Agent` with no proxy wiring. Used as the
 * `dispatcher` for loopback targets so the fetch ignores `HTTP_PROXY` /
 * `HTTPS_PROXY` / `ALL_PROXY` regardless of `NODE_USE_ENV_PROXY` or the
 * Electron session proxy. Dynamic-imported + defensive: if the bundled
 * undici is not resolvable in some Electron build, the bypass degrades
 * to plain `fetch` (no worse than today).
 */
let loopbackAgentPromise: Promise<unknown | null> | null = null;

function getLoopbackDirectAgent(): Promise<unknown | null> {
  if (loopbackAgentPromise) return loopbackAgentPromise;
  loopbackAgentPromise = (async () => {
    try {
      // `undici` ships with Node 24 but not as a typed package in this
      // workspace, so the specifier is kept non-literal: TypeScript
      // then types the dynamic import as untyped (no "Cannot find
      // module 'undici'"), and esbuild leaves it as a runtime import
      // under `packages: external`. Node resolves it from its bundle.
      const specifier = "undici";
      const mod = (await import(specifier)) as { Agent?: new () => unknown };
      return mod.Agent ? new mod.Agent() : null;
    } catch {
      return null;
    }
  })();
  return loopbackAgentPromise;
}

type OdFetchInit = RequestInit & { dispatcher?: unknown };

/**
 * Wrap a base `fetch` so loopback targets are issued with a direct
 * undici dispatcher, bypassing any proxy. Exported so unit tests can
 * pin that a loopback target receives a `dispatcher` and a non-loopback
 * target does not.
 */
export function createLoopbackBypassFetch(
  baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): OdProtocolFetch {
  return async (request: Request): Promise<Response> => {
    if (isLoopbackHost(new URL(request.url).hostname)) {
      const agent = await getLoopbackDirectAgent();
      const init: OdFetchInit = agent == null ? {} : { dispatcher: agent };
      return baseFetch(request, init as RequestInit);
    }
    return baseFetch(request);
  };
}

/**
 * Fetch the rewritten sidecar target, absorbing transient socket throws
 * for idempotent requests — and for non-idempotent requests when the
 * throw is a harmless pre-connect socket-option error.
 *
 * A single transient fetch failure must never become the document the
 * window renders: undici can throw mid-fetch from socket internals (the
 * `setTypeOfService EINVAL` family of issue #895) even while the web
 * sidecar is healthy, and when that happens on the top navigation
 * (`od://app/`) the synthetic 502 from `buildProxyErrorResponse` IS the
 * whole window — the React app never mounts and nothing reloads it.
 * GET/HEAD carry no body, so re-issuing the Request per attempt is safe;
 * non-idempotent methods stay single-attempt for arbitrary errors, but
 * a harmless `setTypeOfService EINVAL` is retried too because that
 * throw happens during socket setup — before any request bytes are
 * written — so re-issuing is side-effect-free even for
 * `POST /api/auth/login`, the exact flow that failed on VPN/macOS
 * clients. Responses that resolve — including upstream 5xx — are never
 * retried here: those are app-level answers the renderer owns.
 *
 * Each attempt clones the source request so a retried POST keeps a
 * re-sendable body stream: `new Request(target, request)` would null
 * the source body after the first attempt, so `request.clone()` tees a
 * fresh copy per attempt without disturbing the original.
 *
 * Deliberately not conditioned on `Sec-Fetch-Dest: document`: uniform
 * idempotent retry is simpler, and Sec-Fetch header presence on a custom
 * scheme is not a stable contract across Electron versions.
 */
/**
 * One proxied fetch with EXPLICIT cancellation plumbing. The renderer's 6-per-
 * origin connection pool made this load-bearing: an EventSource the renderer
 * closes (or a fetch it aborts) MUST release the upstream net.fetch connection,
 * or long-lived streams (workspace/collab SSE, chat run streams) leak pool
 * slots until every od:// request in the app hangs forever — tofu icons,
 * dead fetches, the works. Electron's protocol.handle does not reliably
 * propagate client disconnects to the handler's Response, so we wire BOTH
 * paths ourselves:
 *   - request.signal abort (when Electron does fire it) aborts the upstream;
 *   - the returned body stream's cancel() (fired when the protocol consumer
 *     tears down) aborts the upstream too.
 */
/**
 * Two response-header repairs every proxied response needs:
 *
 * 1. Drop `content-encoding`/`content-length`/`transfer-encoding`. The
 *    main-process fetch has ALREADY decompressed the upstream body, but the
 *    stale headers ride along, so Chromium's renderer-side consumers that
 *    honor them (the font loader chief among them) try to gunzip plain
 *    bytes and fail with a generic network error. That is exactly why every
 *    packaged icon font rendered as tofu squares while plain fetch() of the
 *    same TTF returned 200 — the fetch path never re-decodes. Classic
 *    protocol.handle-proxy pitfall.
 * 2. Stamp `Access-Control-Allow-Origin: *`. Font loads are CORS-mode
 *    requests per the CSS Fonts spec; od:// is reachable only from this
 *    app's own renderer, so the wildcard leaks nothing.
 */
function sanitizeProxyResponseHeaders(headers: Headers, target: URL): Headers {
  const out = new Headers(headers);
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");
  out.set("Access-Control-Allow-Origin", "*");
  const previewScope = target.pathname.match(LINKED_PREVIEW_SCOPE)?.[0];
  const policy = out.get("Content-Security-Policy");
  if (previewScope && policy) {
    // Keep the same file scope when the document is served to the renderer
    // over od:// instead of the loopback HTTP transport.
    out.set("Content-Security-Policy", policy.replaceAll(
      `${target.origin}${previewScope}`,
      `${OD_APP_ORIGIN}${previewScope}`,
    ));
  }
  return out;
}

async function fetchOdTargetOnce(
  request: Request,
  target: string,
  fetchImpl: OdProtocolFetch,
): Promise<Response> {
  const targetUrl = new URL(target);
  const controller = new AbortController();
  const abortUpstream = () => controller.abort();
  if (request.signal != null) {
    if (request.signal.aborted) controller.abort();
    else request.signal.addEventListener("abort", abortUpstream, { once: true });
  }
  let headers = request.headers;
  // Sandboxed Blob-backed previews can send our custom scheme as the
  // Origin of module requests. Preserve their opaque-origin permissions
  // through both proxy transports. The daemon still validates the scope
  // and workspace access before serving the file.
  if (request.method === "GET" && request.url.startsWith(OD_ENTRY_URL)
    && headers.get("origin") === OD_APP_ORIGIN && SCOPED_PREVIEW_PATH.test(targetUrl.pathname)) {
    headers = new Headers(headers);
    headers.set("origin", "null");
  }
  const upstream = await fetchImpl(
    new Request(target, {
      method: request.method,
      headers,
      body: request.body,
      // @ts-expect-error -- duplex is required by undici/net.fetch for
      // streaming request bodies and absent from the lib.dom Request typings.
      duplex: "half",
      signal: controller.signal,
    }),
  );
  if (upstream.body == null) {
    return new Response(null, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: sanitizeProxyResponseHeaders(upstream.headers, targetUrl),
    });
  }
  const reader = upstream.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          streamController.close();
          return;
        }
        streamController.enqueue(value);
      } catch (error) {
        streamController.error(error);
      }
    },
    cancel() {
      // Protocol consumer went away (renderer closed the EventSource, tab
      // navigated, fetch aborted) — release the upstream connection NOW.
      abortUpstream();
      return reader.cancel().catch(() => undefined);
    },
  });
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: sanitizeProxyResponseHeaders(upstream.headers, targetUrl),
  });
}

/**
 * Did the RENDERER walk away from this request?
 *
 * Rapid navigation (project page ⇄ Community) cancels the in-flight
 * subresource requests of the page being left — that is Chromium working as
 * designed, not a fault. It matters here because `fetchOdTargetOnce` forwards
 * the incoming signal to the upstream, so a cancelled request rejects: without
 * this check the retry loop treats it as a transient socket fault, re-issues a
 * request whose signal is ALREADY aborted (so every remaining attempt fails
 * instantly), and the handler then manufactures a 502 for a response nobody is
 * going to read. Packaged 0.16.2-beta.139 logged 84 such "proxy fetch failed"
 * warnings — all fonts, icons and a `presence/leave` POST, all clustered inside
 * navigation bursts — which is pure noise masquerading as a gateway outage.
 */
function isClientCancelled(request: Request): boolean {
  return request.signal?.aborted === true;
}

const OD_CLIENT_CANCELLED_STATUS = 499; // nginx's "Client Closed Request"

/**
 * A cancelled request still needs SOME response — rejecting would bubble to
 * Electron's uncaught handler (the #895 dialog). Answer with a status that is
 * honestly distinguishable from an upstream failure so logs and any consumer
 * that does read it can tell "you cancelled this" from "the sidecar is down".
 */
function buildClientCancelledResponse(target: string): Response {
  return new Response(
    JSON.stringify({ error: "OD_PROTOCOL_CLIENT_ABORTED", target }),
    {
      status: OD_CLIENT_CANCELLED_STATUS,
      headers: {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      },
    },
  );
}

const OD_TARGET_UNAVAILABLE_STATUS = 503; // Service Unavailable

/**
 * Answer for a request that has nowhere to go: the web sidecar reported no
 * address, or reported one that will not parse.
 *
 * The registration site used to substitute `http://127.0.0.1:0` whenever the
 * address was missing. Port 0 means "kernel, pick me a free port" to a
 * *listener*; as a *connect* target it is meaningless, so that fallback turned
 * "the web runtime is not up" into a connection error against a nonsense port
 * — a misleading symptom that costs real time to chase. 503 says the true
 * thing, and is distinguishable from both the 502 upstream-failure document
 * and the 499 client-cancellation document.
 */
function buildTargetUnavailableResponse(request: Request, address: OdProtocolTarget): Response {
  return new Response(
    JSON.stringify({
      error: "OD_PROTOCOL_TARGET_UNAVAILABLE",
      message:
        address == null || address.length === 0
          ? "web sidecar reported no address"
          : "web sidecar address is not a valid URL",
      ...(address == null || address.length === 0 ? {} : { address }),
      requested: request.url,
    }),
    {
      status: OD_TARGET_UNAVAILABLE_STATUS,
      headers: {
        "content-type": "application/json",
        // Same rationale as the 502 path: keep the failure readable from
        // CORS-mode consumers instead of masking it as an opaque network error.
        "access-control-allow-origin": "*",
      },
    },
  );
}

async function fetchOdTargetWithTransientRetry(
  request: Request,
  target: string,
  fetchImpl: OdProtocolFetch,
  options: OdProxyRetryOptions,
): Promise<Response> {
  const isIdempotent = OD_PROXY_RETRYABLE_METHODS.has(request.method);
  const maxAttempts = options.attempts ?? OD_PROXY_RETRY_ATTEMPTS;
  const backoffMs = options.backoffMs ?? OD_PROXY_RETRY_BACKOFF_MS;
  const delay = options.delay ?? defaultRetryDelay;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      // Clone per attempt so a retried POST keeps a re-sendable body
      // stream: `fetchOdTargetOnce` reads `request.body`, which is
      // consumed after the first attempt, so `request.clone()` tees a
      // fresh copy without disturbing the original.
      return await fetchOdTargetOnce(request.clone(), target, fetchImpl);
    } catch (error) {
      lastError = error;
      // Retrying a request the client abandoned can only fail again, and each
      // extra attempt is a misleading "proxy fetch failed" line in the log.
      if (isClientCancelled(request)) break;
      // Resource exhaustion fails fast: every extra attempt consumes exactly
      // the resource the machine has run out of. ECONNREFUSED is deliberately
      // NOT in that whitelist — this retry budget is what bridges the daemon
      // startup race. See isLocalResourceExhaustionError.
      if (isLocalResourceExhaustionError(error)) break;
      // Non-idempotent methods stay single-attempt for arbitrary errors, but
      // a harmless `setTypeOfService EINVAL` is retried too because that
      // throw happens during socket setup — before any request bytes are
      // written — so re-issuing is side-effect-free even for
      // `POST /api/auth/login`, the exact flow that failed on VPN/macOS
      // clients.
      const harmless = isHarmlessSocketOptionError(error);
      const retryable = isIdempotent || harmless;
      if (!retryable || attempt === maxAttempts) break;
      const waitMs = backoffMs * attempt;
      // Main-process console output lands in the packaged desktop logs, so
      // real-world transient frequency stays diagnosable.
      console.warn("[open-design packaged] od:// proxy fetch failed; retrying", {
        attempt,
        maxAttempts,
        harmless,
        message: error instanceof Error ? error.message : String(error),
        target,
        waitMs,
      });
      await delay(waitMs);
    }
  }
  throw lastError;
}

function buildProxyErrorResponse(error: unknown, target: string): Response {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string"
      ? (error as NodeJS.ErrnoException).code
      : null;
  return new Response(
    JSON.stringify({
      error: "OD_PROTOCOL_PROXY_FAILED",
      message,
      ...(code === null ? {} : { code }),
      target,
    }),
    {
      status: 502,
      headers: {
        "content-type": "application/json",
        // Keep proxy failures readable from CORS-mode consumers (fonts,
        // module scripts) instead of masking them as opaque network errors.
        "access-control-allow-origin": "*",
      },
    },
  );
}

/**
 * Inner request handler for the `od://` Electron protocol — every
 * renderer fetch flows through here and gets proxied to the local web
 * sidecar via Node's global `fetch` (which is undici under the hood).
 *
 * The default `fetchImpl` is `createLoopbackBypassFetch()`, which routes
 * loopback targets through a direct undici `Agent` so a client-side
 * HTTP proxy (corporate VPN, Clash, V2ray, …) can never intercept the
 * renderer-to-sidecar hop. That is the root fix for
 * `OD_PROTOCOL_PROXY_FAILED` surfacing on the subset of clients that
 * have a proxy configured without a loopback bypass.
 *
 * Pulled out as a named export so unit tests can drive it with a stub
 * `fetchImpl` without spinning up Electron, and so the try/catch
 * stays auditable from one place.
 *
 * Why the try/catch matters: undici can throw `setTypeOfService
 * EINVAL` from socket internals on certain macOS / VPN configurations
 * (issue #895). Without the catch, the rejection bubbles all the way
 * up to the Electron main process and surfaces as a native
 * "JavaScript error in main process" dialog the next time the user
 * does anything that triggers a renderer-to-sidecar fetch (e.g.
 * Settings → Pets → Community). Returning a 502 instead lets the
 * renderer see a normal failure and keeps the process alive.
 *
 * Idempotent requests first pass through
 * `fetchOdTargetWithTransientRetry`, so a one-off transient throw on
 * the top navigation cannot end up as the 502 document covering the
 * window; the 502 remains the exhaustion fallback. Non-idempotent
 * requests are retried only when the throw is the harmless
 * `setTypeOfService EINVAL` shape (pre-connect, side-effect-free).
 */
export async function handleOdRequest(
  request: Request,
  webRuntimeUrl: OdProtocolTarget,
  fetchImpl: OdProtocolFetch = createLoopbackBypassFetch(),
  retryOptions: OdProxyRetryOptions = {},
): Promise<Response> {
  const target = toWebRuntimeUrl(webRuntimeUrl, request.url);
  // No address to proxy to. Say so plainly rather than dialling a placeholder.
  if (target == null) return buildTargetUnavailableResponse(request, webRuntimeUrl);
  try {
    return await fetchOdTargetWithTransientRetry(request, target, fetchImpl, retryOptions);
  } catch (error) {
    // A request the renderer cancelled is not a gateway failure — reporting it
    // as 502 both lies in the logs and hands error-shaped JSON to any consumer
    // that fails to check `res.ok`.
    if (isClientCancelled(request)) return buildClientCancelledResponse(target);
    return buildProxyErrorResponse(error, target);
  }
}

export function packagedEntryUrl(): string {
  return OD_ENTRY_URL;
}

const REDIRECT_BLOCKED_MESSAGE = "Attempted to redirect, but redirect policy was 'error'";

function resolveOdProxyFetch(): OdProtocolFetch {
  const bypassFetch = createLoopbackBypassFetch(fetch);
  if (process.env.OD_OD_PROXY_FETCH === "undici") return bypassFetch;

  // A separate network session keeps Chromium's connection pool while
  // preventing system PAC initialization on the first local document.
  const loopbackSession = session.fromPartition("od-loopback");
  const directSession = loopbackSession.setProxy({ mode: "direct" }).then(
    () => loopbackSession,
    (error: unknown) => {
      console.warn("[open-design packaged] could not configure od:// direct session", error);
      return null;
    },
  );

  return async (request) => {
    const canReplay = OD_PROXY_RETRYABLE_METHODS.has(request.method);
    const url = new URL(request.url);
    try {
      if (canReplay && url.protocol === "http:" && isLoopbackHost(url.hostname)) {
        const direct = await directSession;
        if (direct != null) {
          try {
            // Let the default session handle redirects, including destinations
            // that require the system proxy. Only replay GET and HEAD here.
            return await direct.fetch(request, { redirect: "error" });
          } catch (error) {
            if (!(error instanceof Error) || error.message !== REDIRECT_BLOCKED_MESSAGE || isClientCancelled(request)) {
              throw error;
            }
          }
        }
      }
      return await net.fetch(request);
    } catch (error) {
      // Keep the existing fallback for Chromium failures on safe reads, such
      // as CSS-mask GETs. Resource exhaustion must cost only one attempt.
      if (!canReplay || isClientCancelled(request) || isLocalResourceExhaustionError(error)) {
        throw error;
      }
      console.warn("[open-design packaged] net.fetch failed; falling back to undici", {
        message: error instanceof Error ? error.message : String(error),
        method: request.method,
        target: request.url,
      });
      return await bypassFetch(request);
    }
  };
}

/**
 * Install the `od://` handler, resolving the proxy target through
 * `resolveWebRuntimeUrl` on EVERY request.
 *
 * See `OdProtocolTargetResolver` for why this takes a provider rather than the
 * address itself.
 */
export function registerOdProtocol(resolveWebRuntimeUrl: OdProtocolTargetResolver): void {
  const fetchImpl = resolveOdProxyFetch();
  protocol.handle(OD_SCHEME, async (request) => {
    return await handleOdRequest(request, resolveWebRuntimeUrl(), fetchImpl);
  });
}
