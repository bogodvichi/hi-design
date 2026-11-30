export interface ParsedGitRepository {
  name: string;
  provider: string;
}

export function parseGitRepository(value: string): ParsedGitRepository | null {
  const input = value.trim();
  if (!input) return null;

  let normalized = input;
  const scpLikeMatch = /^(?:([^/@\s]+)@)?([^/:@\s]+):([^/\\].*)$/.exec(input);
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
  if (url.protocol !== 'https:') return null;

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
