// Shared HDW backend address constants.
//
// All HDW clients — the `http/hdw.ts` proxy client, the
// `integrations/hdw-cloud.ts` cloud client, and the `/api/hdw`
// reverse proxy — derive their upstream target from these values
// so the prod/dev entry points live in a single maintainable place.
//
// Both the base URL and the path prefix can be overridden at packaging
// time via `OD_HDW_BASE_URL` / `OD_HDW_PATH_PREFIX` (baked into
// `open-design-config.json` by tools/pack and forwarded to the daemon
// spawn env by the packaged launcher). Do not add per-request URL
// overrides.

/** Resolve the environment-specific HDW base URL and path prefix. */
export function resolveHdwAddress(env: NodeJS.ProcessEnv = process.env): {
  baseUrl: string;
  pathPrefix: string;
} {
  const isProduction = env.NODE_ENV === 'production';
  return {
    baseUrl: resolveHdwBaseUrl(env, isProduction),
    pathPrefix: resolveHdwPathPrefix(env, isProduction),
  };
}

/**
 * Resolve the HDW backend origin. When `OD_HDW_BASE_URL` is set (by the
 * packaged launcher from the baked config), it overrides the hardcoded
 * constant. Otherwise the prod/dev constant is used.
 */
function resolveHdwBaseUrl(env: NodeJS.ProcessEnv, isProduction: boolean): string {
  const override = env.OD_HDW_BASE_URL?.trim();
  if (override) return override.replace(/\/+$/, '');
  return isProduction ? PROD_HDW_BASE_URL : DEV_HDW_BASE_URL;
}

/**
 * Resolve the HDW path prefix. When `OD_HDW_PATH_PREFIX` is set (by the
 * packaged launcher from the baked config), it overrides the hardcoded
 * constant. Otherwise the prod/dev constant is used.
 */
function resolveHdwPathPrefix(env: NodeJS.ProcessEnv, isProduction: boolean): string {
  const override = env.OD_HDW_PATH_PREFIX?.trim();
  if (override) return override;
  return isProduction ? PROD_HDW_PATH_PREFIX : DEV_HDW_PATH_PREFIX;
}

/**
 * Resolve the public origin and mount path that serve HDW share pages.
 * HDW APIs live under `<base><prefix>/api`, while share pages live under
 * `<base><prefix>/share`. The effective HDW path prefix already ends in
 * `/hdw`, so callers must not append another one.
 */
export function resolveHdwSharePublicBase(env: NodeJS.ProcessEnv = process.env): string {
  const { baseUrl, pathPrefix } = resolveHdwAddress(env);
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPrefix = pathPrefix.trim().replace(/\/+$/, '');
  const sharePath = normalizedPrefix.replace(/\/hdw$/i, '');
  if (!sharePath) return normalizedBase;
  return `${normalizedBase}/${sharePath.replace(/^\/+/, '')}`;
}

/** Production HDW backend origin (Pixso). */
export const PROD_HDW_BASE_URL = 'https://pixso.hikvision.com.cn';

/** Development clients use the local HDW backend. */
export const DEV_HDW_BASE_URL = PROD_HDW_BASE_URL //'http://127.0.0.1:7002';

/** Remote HDW gateway backed by the server on port 7002. */
export const PROD_HDW_PATH_PREFIX = '/hik-plugin/hidesign-web/hdw';

/** Local HDW API mount path used during development. */
export const DEV_HDW_PATH_PREFIX = PROD_HDW_PATH_PREFIX // '/hdw';
