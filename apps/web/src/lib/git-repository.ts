import { normalizeGitRepositoryUrl, type WorkspaceCollabContext } from '@open-design/contracts';

export function projectGitTeamId(teamId: string | null, context?: WorkspaceCollabContext | null) {
  return context?.isSharedSpace || context?.isDefaultTeam || context?.workspaceType === 'personal'
    ? null
    : teamId;
}

export interface ParsedGitRepository {
  name: string;
  provider: string;
}

/** `.git` suffix the dialog appended on its own, kept so typing can replace it. */
export interface AutoAppendedGitSuffix {
  base: string;
  derived: string;
}

const GIT_SUFFIX = '.git';
const SCP_LIKE_PATTERN = /^(?:([^/@\s]+)@)?([^/:@\s]+):([^/\\].*)$/;

// Segments that only appear in browser URLs of a repository page, never in a clone URL.
const WEB_PAGE_PATH_SEGMENTS = new Set([
  '-',
  'blame',
  'blob',
  'branches',
  'commit',
  'commits',
  'compare',
  'edit',
  'files',
  'find_file',
  'graphs',
  'history',
  'issues',
  'merge_requests',
  'network',
  'pulls',
  'raw',
  'refs',
  'releases',
  'search',
  'settings',
  'snippets',
  'src',
  'tags',
  'tree',
  'wikis',
]);

function toHttpsRepositoryUrl(input: string): URL | null {
  let normalized = input;
  const scpLikeMatch = SCP_LIKE_PATTERN.exec(input);
  const scpHost = scpLikeMatch?.[2];
  const scpPath = scpLikeMatch?.[3];
  if (input.startsWith('ssh://')) {
    normalized = input.replace(/^ssh:\/\//i, 'https://');
  } else if (scpHost && scpPath?.includes('/')) {
    normalized = `https://${scpHost}/${scpPath}`;
  }

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }
  return url.protocol === 'https:' ? url : null;
}

/** Compare transport aliases without rewriting the clone URL used for a branch. */
export function projectGitRepositoryKey(value: string): string {
  const input = value.trim();
  const url = toHttpsRepositoryUrl(input);
  if (!url) return normalizeGitRepositoryUrl(input);
  if (input.startsWith('ssh://') && url.port === '22') url.port = '';
  return normalizeGitRepositoryUrl(`https://${url.host}${url.pathname}`);
}

export function parseGitRepository(value: string): ParsedGitRepository | null {
  const input = value.trim();
  if (!input) return null;

  const url = toHttpsRepositoryUrl(input);
  if (!url) return null;

  const pathParts = url.pathname.split('/').filter(Boolean);
  if (pathParts.length < 2) return null;
  const repositoryName = pathParts.at(-1)!.replace(/\.git$/i, '');
  const owner = pathParts.at(-2);
  if (!owner || !repositoryName) return null;

  const host = url.hostname.toLowerCase();
  const provider = host.includes('github')
    ? 'GitHub'
    : host.includes('gitlab')
      ? 'GitLab'
      : host.includes('gitee')
        ? 'Gitee'
        : host;

  return {
    name: `${owner} / ${repositoryName}`,
    provider,
  };
}

/**
 * Clone URL for a repository address typed without the `.git` suffix.
 * Addresses that are not repository URLs come back trimmed and unchanged.
 */
export function deriveGitRepositoryUrl(value: string): string {
  const input = value.trim();
  const url = toHttpsRepositoryUrl(input);
  if (!url || /[?#]/.test(input)) return input;

  const pathParts = url.pathname.split('/').filter(Boolean);
  if (pathParts.length < 2) return input;
  if (pathParts.slice(2).some((part) => WEB_PAGE_PATH_SEGMENTS.has(part.toLowerCase()))) {
    return input;
  }

  const withoutTrailingSlashes = input.replace(/\/+$/, '');
  return withoutTrailingSlashes.toLowerCase().endsWith(GIT_SUFFIX)
    ? withoutTrailingSlashes
    : `${withoutTrailingSlashes}${GIT_SUFFIX}`;
}

/** Records a `.git` suffix that `deriveGitRepositoryUrl` appended to `base`. */
export function toAutoAppendedGitSuffix(
  base: string,
  derived: string,
): AutoAppendedGitSuffix | null {
  return derived === `${base}${GIT_SUFFIX}` ? { base, derived } : null;
}

/**
 * Keeps typing fluid behind an auto-appended `.git`: characters typed after it
 * replace the suffix instead of landing behind it. Edits elsewhere in the URL
 * are kept as typed.
 */
export function resolveGitRepositoryUrlEdit(
  value: string,
  appended: AutoAppendedGitSuffix | null,
): { value: string; appended: AutoAppendedGitSuffix | null } {
  if (!appended || value === appended.derived) return { value, appended };
  if (!value.startsWith(appended.base)) return { value, appended: null };

  const remainder = value.slice(appended.base.length);
  if (remainder.startsWith(GIT_SUFFIX)) {
    return { value: appended.base + remainder.slice(GIT_SUFFIX.length), appended: null };
  }
  return { value: GIT_SUFFIX.startsWith(remainder) ? appended.base : value, appended: null };
}

export function repositoryDisplay(input: string) {
  // Convert Git's scp-like syntax before parsing the full namespace.
  const address = input.trim();
  const normalized = address.includes('://')
    ? address
    : address.replace(/^(?:[^/@\s]+@)?([^/:@\s]+):/, 'ssh://$1/');
  try {
    const url = new URL(normalized);
    const parts = url.pathname.split('/').filter(Boolean);
    const name = parts.pop()?.replace(/\.git$/i, '') || url.hostname;
    const prefix = url.hostname.replace(/^www\./, '').split('.')[0] ?? '';
    const service = prefix === 'github' ? 'GitHub' : prefix === 'gitlab' ? 'GitLab'
      : prefix.charAt(0).toUpperCase() + prefix.slice(1);
    return { name, host: url.host, namespace: parts.join('/'), service };
  } catch {
    return { name: address, host: '', namespace: '', service: '' };
  }
}
