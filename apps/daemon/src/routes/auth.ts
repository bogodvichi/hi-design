import type { Express, RequestHandler } from 'express';
import sharp from 'sharp';
import { parseSignedOaAvatarUrl } from '@open-design/contracts';
import type {
  AiResearchLaunchResponse,
  CommentAvatarThumbnailRequest,
  GetCurrentUserAvatarResponse,
  HiMindLaunchResponse,
  IrdmsLaunchRequest,
  IrdmsLaunchResponse,
  LoginRequest,
  LoginResponse,
  LogoutResponse,
  ShareReviewDesktopRequest,
  ShareReviewDesktopResponse,
  UedroLaunchRequest,
  UedroLaunchResponse,
} from '@open-design/contracts';
import type { Cookie } from '../http/http.js';
import { hdwSessionHeaders, hdwSessionIdentity } from '../http/hdw-session.js';
import { resolveHdwAddress } from '../http/hdw-constants.js';
import {
  readSsoConfigFile,
  writeSsoConfigFile,
  removeSsoConfigFile,
  hicooLogin,
  hicooLogout,
  hicooValidate,
  type SsoSession,
} from '../http/hik_logins/hicoo.js';
import {
  createIrdmsLaunchUrl,
  IrdmsUnauthorizedError,
} from '../http/hik_logins/irdms.js';
import {
  createUedroLaunchUrl,
  normalizeUedroLaunchTarget,
  uedroLogout,
} from '../http/hik_logins/uedro.js';
import { ensureForDesignerInstalled } from '../http/hik_logins/for-designer.js';
import { encryptPassword, ensureUedroSession } from '../http/hik_logins/session-guard.js';
import { normalizeLoginError } from '../http/hik_logins/login-error.js';
import {
  fetchAiResearchLaunch,
  fetchHiMindLaunch,
  syncHdwCommunityAvatar,
} from '../http/hdw.js';
import {
  fetchUplusAvatarOnLogin,
  type UplusAvatarResult,
} from '../integrations/uplus-profile.js';
import { configureGitIdentity as configureGitIdentityDefault } from '../services/git-identity.js';

/**
 * Web login gate endpoint.
 *
 * The daemon is the single source of truth for the web login credential
 * check. Credentials are validated against one configured account:
 * `OD_WEB_USERNAME` / `OD_WEB_PASSWORD`, defaulting to `admin` / `admin123`.
 * This endpoint intentionally is NOT behind `requireLocalDaemonRequest` — the
 * web app must reach it from the browser before the gate has been passed.
 */

export const DEFAULT_WEB_USERNAME = 'admin';
export const DEFAULT_WEB_PASSWORD = 'admin123';

export interface RegisterAuthRoutesDeps {
  env: NodeJS.ProcessEnv;
  sendApiError: (...args: any[]) => any;
  dataDir: string;
  FOR_DESIGNER_DIR?: string;
  requireLocalDaemonRequest?: RequestHandler;
  createHiMindLaunch?: () => Promise<{ launchUrl: string; expiresIn: number } | null>;
  createAiResearchLaunch?: () => Promise<{ launchUrl: string; expiresIn: number } | null>;
  createUedroLaunch?: (targetUrl: string) => Promise<{ launchUrl: string; expiresIn: number } | null>;
  createIrdmsLaunch?: (projectNumber: string) => Promise<{ launchUrl: string; expiresIn: number } | null>;
  fetchAvatarThumbnailSource?: typeof fetch;
  fetchUplusAvatar?: (username: string, password: string) => Promise<UplusAvatarResult>;
  syncCommunityAvatar?: (dataDir: string, username: string, avatarUrl: string) => Promise<boolean>;
  configureGitIdentity?: (username: string) => Promise<void>;
}

const UPLUS_AVATAR_TIMEOUT_MS = 15 * 1000;
const COMMUNITY_AVATAR_SYNC_TIMEOUT_MS = 15 * 1000;

function cachedAvatarUrl(session: SsoSession): string | null {
  const value = session.userInfo?.avatarUrl;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function registerAuthRoutes(app: Express, deps: RegisterAuthRoutesDeps): void {
  const { env, sendApiError, dataDir, FOR_DESIGNER_DIR } = deps;
  const expectedUsername = (env.OD_WEB_USERNAME ?? '').trim() || DEFAULT_WEB_USERNAME;
  const expectedPassword = env.OD_WEB_PASSWORD ?? DEFAULT_WEB_PASSWORD;
  const fetchUplusAvatar = deps.fetchUplusAvatar ?? fetchUplusAvatarOnLogin;
  const syncCommunityAvatar = deps.syncCommunityAvatar ?? syncHdwCommunityAvatar;
  const configureGitIdentity = deps.configureGitIdentity ?? configureGitIdentityDefault;
  const requireLocalDaemonRequest: RequestHandler =
    deps.requireLocalDaemonRequest ?? ((_req, _res, next) => next());
  let lastCommunityAvatarSyncKey = '';
  let pendingCommunityAvatarSync: { key: string; promise: Promise<boolean> } | null = null;
  const cachedCommunityAvatarSyncAttempts = new Set<string>();
  const completedGitIdentityUsers = new Set<string>();
  const pendingGitIdentitySetups = new Map<string, Promise<void>>();

  async function tryConfigureGitIdentity(username: string): Promise<void> {
    const normalizedUsername = username.trim();
    if (!normalizedUsername || completedGitIdentityUsers.has(normalizedUsername)) return;

    const pendingSetup = pendingGitIdentitySetups.get(normalizedUsername);
    if (pendingSetup) {
      await pendingSetup;
      return;
    }

    const setup = configureGitIdentity(normalizedUsername)
      .then(() => {
        completedGitIdentityUsers.add(normalizedUsername);
      })
      .catch((error) => {
        console.warn(
          'Git identity setup failed after OA login:',
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        pendingGitIdentitySetups.delete(normalizedUsername);
      });
    pendingGitIdentitySetups.set(normalizedUsername, setup);
    await setup;
  }

  // Startup session verification may run repeatedly; sync the collector once
  // per authenticated user per daemon lifetime, not on every auth request.
  let lastForDesignerAuthUser = '';
  function ensureCollectorForCachedSso(session: SsoSession): void {
    const username = session.username?.trim();
    if (!FOR_DESIGNER_DIR || !username || !session.userInfo || username === lastForDesignerAuthUser) return;
    try {
      ensureForDesignerInstalled(FOR_DESIGNER_DIR, session);
      lastForDesignerAuthUser = username;
    } catch (error) {
      console.warn('ForDesigner startup sync skipped:', error instanceof Error ? error.message : String(error));
    }
  }

  async function trySyncCommunityAvatar(username: string, avatarUrl: string): Promise<boolean> {
    const syncKey = `${username.trim().toLowerCase()}\0${avatarUrl.trim()}`;
    if (lastCommunityAvatarSyncKey === syncKey) return true;
    if (pendingCommunityAvatarSync?.key === syncKey) return pendingCommunityAvatarSync.promise;
    const promise = withTimeout(
      syncCommunityAvatar(dataDir, username, avatarUrl),
      COMMUNITY_AVATAR_SYNC_TIMEOUT_MS,
      false,
    );
    pendingCommunityAvatarSync = { key: syncKey, promise };
    try {
      const synced = await promise;
      if (synced) lastCommunityAvatarSyncKey = syncKey;
      return synced;
    } finally {
      if (pendingCommunityAvatarSync?.promise === promise) pendingCommunityAvatarSync = null;
    }
  }

  function getSsoCookie(): SsoSession {
    const session = readSsoConfigFile(dataDir);
    if (!session) return {};
    return session;
  }

  function setSsoSession(
    username: string,
    deferredPassword: string,
    userInfo?: any,
    cookies?: Cookie[],
  ) {
    const session: SsoSession = {
      cookies: cookies || [],
      username: username,
      userInfo,
      loginAt: Date.now(),
    };
    session.uedro = { password: encryptPassword(deferredPassword) };
    session.hikke = { password: encryptPassword(deferredPassword) };
    writeSsoConfigFile(dataDir, session, FOR_DESIGNER_DIR);
    if (FOR_DESIGNER_DIR) lastForDesignerAuthUser = username;
  }

  function clearSsoSession() {
    removeSsoConfigFile(dataDir);
    lastForDesignerAuthUser = '';
  }

  app.post('/api/auth/login', async (req, res) => {
    const body = (req.body ?? {}) as Partial<LoginRequest>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'username and password are required');
    }
    let result: any = null;
    let error = null;
    // Hicoo is the only login gate. Hikke and UEDRO are prepared for deferred
    // login instead of making the initial sign-in wait on them.
    try {
      result = await hicooLogin(username, password);
    } catch (err: unknown) {
      error = normalizeLoginError('hicoo', err);
      console.warn('SSO login failed:', { status: error.status, code: error.code });
    }
    if (result) {
      const authenticatedUsername =
        typeof result.username === 'string' && result.username.trim()
          ? result.username.trim()
          : username;
      const gitIdentitySetup = tryConfigureGitIdentity(authenticatedUsername);
      const uplusAvatar = await withTimeout(
        fetchUplusAvatar(authenticatedUsername, password),
        UPLUS_AVATAR_TIMEOUT_MS,
        { ok: false, reason: 'request_error' } as UplusAvatarResult,
      );
      if (!uplusAvatar.ok) {
        console.warn('UPlus avatar sync failed during OA login', {
          reason: uplusAvatar.reason,
          status: uplusAvatar.status,
          businessCode: uplusAvatar.businessCode,
        });
      }
      const baseUserInfo = result?.userInfo;
      const userInfo = uplusAvatar.ok && uplusAvatar.avatarUrl
        ? { ...(baseUserInfo ?? {}), avatarUrl: uplusAvatar.avatarUrl }
        : baseUserInfo;
      // 将 SSO cookie 写入本地 session，并保存两个平台的延迟登录密码。
      setSsoSession(
        authenticatedUsername,
        password,
        userInfo,
        result?.cookies,
      );
      if (uplusAvatar.ok && uplusAvatar.avatarUrl) {
        const communityAvatarSynced = await trySyncCommunityAvatar(
          authenticatedUsername,
          uplusAvatar.avatarUrl,
        );
        if (!communityAvatarSynced) {
          console.warn('HDW community avatar sync failed during OA login');
        }
      }
      await gitIdentitySetup;
      const response: LoginResponse = {
        ok: true,
        username: authenticatedUsername,
        userInfo
      };
      res.json(response);
    } else {
      const failure = normalizeLoginError('hicoo', error);
      return sendApiError(res, failure.status, failure.code, failure.message);
    }
  });

  app.get('/api/auth/share-review/desktop', requireLocalDaemonRequest, (_req, res) => {
    const { baseUrl } = resolveHdwAddress(env);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ origin: new URL(baseUrl).origin });
  });

  app.post('/api/auth/share-review/desktop', requireLocalDaemonRequest, async (req, res) => {
    const { token, challenge, page, reference } = (req.body ?? {}) as Partial<ShareReviewDesktopRequest>;
    if (typeof token !== 'string' || !/^[a-z0-9]{20}$/i.test(token)
      || typeof challenge !== 'string' || !/^[\w-]{43}$/.test(challenge)
      || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1
      || (reference !== undefined && (typeof reference !== 'string' || !/^[\w-]{1,200}$/.test(reference)))) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid share review handoff');
    }
    const session = getSsoCookie();
    if (!session?.username || !session.cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'OA login is required');
    }
    const { baseUrl, pathPrefix } = resolveHdwAddress(env);
    const share = new URL(pathPrefix.replace(/\/$/, '') + '/share/' + token, baseUrl);
    if ((share.protocol !== 'https:' && share.hostname !== '127.0.0.1')
      || share.origin !== new URL(baseUrl).origin) {
      return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'Share review is unavailable');
    }
    try {
      const desktopReview = new URL(share.href + '/review/desktop');
      if (reference !== undefined) desktopReview.searchParams.set('reference', reference);
      const response = await fetch(desktopReview, {
        method: 'POST',
        headers: { ...hdwSessionHeaders(session), 'content-type': 'application/json' },
        body: JSON.stringify({ challenge }),
        signal: AbortSignal.timeout(12_000),
        redirect: 'error',
      });
      if (response.status === 401 || response.status === 403) {
        return sendApiError(res, response.status, 'UNAUTHORIZED', 'Share review access denied');
      }
      if (!response.ok) throw new Error('Share review unavailable');
      const { ticket } = await response.json() as { ticket?: unknown };
      if (typeof ticket !== 'string' || !/^[\w-]{1,1024}\.[\w-]{43}$/.test(ticket)) {
        throw new Error('Invalid share review response');
      }
      if (reference === undefined) share.searchParams.set('page', String(page));
      else share.searchParams.set('reference', reference);
      share.hash = new URLSearchParams({ review_ticket: ticket }).toString();
      const payload: ShareReviewDesktopResponse = { returnUrl: share.href };
      res.setHeader('Cache-Control', 'no-store');
      return res.json(payload);
    } catch {
      return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'Share review is unavailable');
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    try {
      const session = getSsoCookie();
      // 先清除本地 session（无论 SSO 退出是否成功，本地都必须清掉）
      clearSsoSession();

      await hicooLogout(session);
      // 羽点登出：失败不影响本地清退结果
      if (session.uedro?.cookies?.length) {
        await uedroLogout(session.uedro.cookies);
      }

      const response: LogoutResponse = { ok: true };
      return res.json(response);
    } catch (err) {
      return sendApiError(res, 500, 'INTERNAL_ERROR', 'SSO logout failed');
    }
  });

  app.get('/api/auth/avatar', async (_req, res) => {
    const session = getSsoCookie();
    if (!session.username?.trim() || !session.cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'OA login is required');
    }

    const avatarUrl = cachedAvatarUrl(session);
    if (avatarUrl) {
      const syncKey = `${session.username.trim().toLowerCase()}\0${avatarUrl}`;
      if (!cachedCommunityAvatarSyncAttempts.has(syncKey)) {
        cachedCommunityAvatarSyncAttempts.add(syncKey);
        void trySyncCommunityAvatar(session.username, avatarUrl).then((synced) => {
          if (!synced) console.warn('HDW community avatar sync failed from cached OA session');
        });
      }
    }
    const response: GetCurrentUserAvatarResponse = {
      ok: true,
      avatarUrl,
    };
    return res.json(response);
  });

  app.post('/api/auth/avatar/thumbnail', async (req, res) => {
    const body = req.body as Partial<CommentAvatarThumbnailRequest> | undefined;
    const url = parseSignedOaAvatarUrl(body?.avatarUrl);
    if (!url) return sendApiError(res, 400, 'BAD_REQUEST', 'A signed OA avatar URL is required');

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const response = await (deps.fetchAvatarThumbnailSource ?? fetch)(url.href, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const reader = response.body?.getReader();
      if (reader) {
        try {
          if (response.ok) {
            const chunks: Uint8Array[] = [];
            let bytes = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              bytes += value.byteLength;
              if (bytes > 3 * 1024 * 1024) throw new Error('Avatar exceeds size limit');
              chunks.push(value);
            }
            const image = sharp(Buffer.concat(chunks, bytes), { limitInputPixels: 16_000_000 });
            const { format } = await image.metadata();
            if (format && ['jpeg', 'png', 'webp', 'gif'].includes(format)) {
              const thumbnail = await image.autoOrient().resize(80, 80).png().toBuffer();
              return res.type('png').send(thumbnail);
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
    } catch {
      // The preview can still show the author's initial if the avatar is unavailable.
    }
    return sendApiError(res, 502, 'UPSTREAM_UNAVAILABLE', 'OA avatar could not be loaded');
  });

  app.post('/api/auth/uedro/launch', requireLocalDaemonRequest, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body ?? {}) as Partial<UedroLaunchRequest>;
    const targetUrl = normalizeUedroLaunchTarget(body.targetUrl);
    if (!targetUrl) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'targetUrl must be an official UEDRO page');
    }

    const cookies = await ensureUedroSession(dataDir);
    if (!cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'UEDRO login is required');
    }

    try {
      const launch = await (
        deps.createUedroLaunch
        ?? ((target: string) => createUedroLaunchUrl(cookies, target).then((launchUrl) => ({
          launchUrl,
          expiresIn: 60,
        })))
      )(targetUrl);
      if (!launch) {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'UEDRO login ticket could not be issued');
      }
      const response: UedroLaunchResponse = {
        ok: true,
        launchUrl: launch.launchUrl,
        expiresIn: launch.expiresIn,
      };
      return res.json(response);
    } catch (err) {
      console.warn('UEDRO SSO launch failed:', err instanceof Error ? err.message : String(err));
      return sendApiError(res, 502, 'BAD_GATEWAY', 'UEDRO login ticket could not be issued');
    }
  });

  app.post('/api/auth/irdms/launch', requireLocalDaemonRequest, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body ?? {}) as Partial<IrdmsLaunchRequest>;
    const projectNumber = typeof body.projectNumber === 'string' ? body.projectNumber.trim() : '';
    if (!projectNumber || projectNumber.length > 128 || /[\u0000-\u001f\u007f]/.test(projectNumber)) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'valid projectNumber is required');
    }

    const session = readSsoConfigFile(dataDir);
    if (!session?.cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'OA login is required');
    }
    const cookies = session.cookies;

    try {
      const launch = await (
        deps.createIrdmsLaunch
        ?? ((project: string) => createIrdmsLaunchUrl(cookies, project).then((launchUrl) => ({
          launchUrl,
          expiresIn: 60,
        })))
      )(projectNumber);
      if (!launch) {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'IRDMS login ticket could not be issued');
      }
      const response: IrdmsLaunchResponse = {
        ok: true,
        launchUrl: launch.launchUrl,
        expiresIn: launch.expiresIn,
      };
      return res.json(response);
    } catch (err) {
      if (err instanceof IrdmsUnauthorizedError) {
        return sendApiError(res, 401, 'UNAUTHORIZED', err.message);
      }
      console.warn('IRDMS SSO launch failed:', err instanceof Error ? err.message : String(err));
      return sendApiError(res, 502, 'BAD_GATEWAY', 'IRDMS login ticket could not be issued');
    }
  });

  app.post('/api/auth/himind/launch', async (_req, res) => {
    const session = getSsoCookie();
    if (!session.username?.trim() || !session.cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'OA login is required');
    }
    try {
      const launch = await (deps.createHiMindLaunch ?? (() => fetchHiMindLaunch(dataDir)))();
      if (!launch) {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'HiMind login ticket could not be issued');
      }
      const response: HiMindLaunchResponse = {
        ok: true,
        launchUrl: launch.launchUrl,
        expiresIn: launch.expiresIn,
      };
      return res.json(response);
    } catch (err) {
      console.warn('HiMind SSO launch failed:', err);
      return sendApiError(res, 502, 'BAD_GATEWAY', 'HiMind login ticket could not be issued');
    }
  });

  app.post('/api/auth/ai-research/launch', async (_req, res) => {
    const session = getSsoCookie();
    if (!session.username?.trim() || !session.cookies?.length) {
      return sendApiError(res, 401, 'UNAUTHORIZED', 'OA login is required');
    }
    try {
      const launch = await (
        deps.createAiResearchLaunch ?? (() => fetchAiResearchLaunch(dataDir))
      )();
      if (!launch) {
        return sendApiError(
          res,
          502,
          'BAD_GATEWAY',
          'AI research login ticket could not be issued',
        );
      }
      const response: AiResearchLaunchResponse = {
        ok: true,
        launchUrl: launch.launchUrl,
        expiresIn: launch.expiresIn,
      };
      return res.json(response);
    } catch (err) {
      console.warn('AI research SSO launch failed:', err);
      return sendApiError(
        res,
        502,
        'BAD_GATEWAY',
        'AI research login ticket could not be issued',
      );
    }
  });

  // GET /api/auth/valid — 验证海康 SSO 登录状态
  // 通过访问 https://oa.hikvision.com.cn/ 判断是否跳转到登录页来验证会话是否有效
  app.get('/api/auth/valid', async (req, res) => {
    try {
      const session = getSsoCookie();
      const result = await hicooValidate(session, dataDir, FOR_DESIGNER_DIR);
      // A verification started before a new login must not clear or restore
      // that replacement account when the old OA request finishes later.
      if (hdwSessionIdentity(session) !== hdwSessionIdentity(readSsoConfigFile(dataDir))) {
        return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'OA session changed during verification');
      }
      if (!result.ok) {
        // 会话失效，清除本地 session
        clearSsoSession();
        const response: any = { ok: false, username: result.username || '' };
        return res.json(response);
      }
      const authenticatedUsername =
        result.username?.trim() || session.username?.trim() || '';
      await tryConfigureGitIdentity(authenticatedUsername);
      // 旧登录态启动客户端时也检查采集器，不必强制用户重新登录。
      ensureCollectorForCachedSso(session);
      // 会话有效
      const response: any = {
        ok: true,
        username: authenticatedUsername,
        userInfo: result.userInfo
      };
      return res.json(response);
    } catch (err) {
      return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'OA session verification is temporarily unavailable');
    }
  });
}
