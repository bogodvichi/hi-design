/**
 * HTTPS form of an SSH repository address.
 *
 * Configuration keeps the address the user typed: project settings, the
 * personal Git repository configuration, and task metadata are never
 * rewritten. Repository operations try the configured address first.
 */

const URL_FORM = /^([a-z][a-z0-9+.-]*):\/\//iu;
// scp-like syntax needs a `user@` prefix so Windows drive paths (`C:\repo`)
// and local paths are never mistaken for a remote.
const SCP_FORM = /^[^@/:\s\\]+@(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):(.+)$/u;
const SSH_SCHEMES = new Set(['ssh', 'git+ssh', 'ssh+git']);

export function toHttpsGitRemoteUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;

  const scheme = URL_FORM.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme) {
    // HTTPS is already the fallback target; every other transport
    // (`http://`, `git://`, `file://`) is used as configured.
    if (!SSH_SCHEMES.has(scheme)) return trimmed;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return trimmed;
    }
    // Userinfo and the transport port belong to the original protocol: HTTPS
    // takes credentials from the credential helper and uses the default port.
    return `https://${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  const scp = SCP_FORM.exec(trimmed);
  if (!scp) return trimmed;
  const host = scp[1]!;
  const remotePath = scp[2]!;
  return `https://${host}${remotePath.startsWith('/') ? '' : '/'}${remotePath}`;
}

/**
 * Addresses a repository operation tries, in order: the configured one, then
 * the HTTPS form when the configured one is an SSH address.
 */
export function gitRemoteUrlAttempts(value: string): string[] {
  const trimmed = value.trim();
  const httpsUrl = toHttpsGitRemoteUrl(trimmed);
  return httpsUrl === trimmed ? [trimmed] : [trimmed, httpsUrl];
}

/** Project repositories can also use an existing SSH key when HTTPS fails. */
export function projectGitRemoteUrlAttempts(value: string): string[] {
  const url = value.trim();
  // Only infer the standard git@host:path form for plain clone URLs. Custom
  // ports, credentials, query strings and encoded paths have no clear mapping.
  const match = /^https:\/\/([\w.-]+)\/([\w.-]+\/[\w./-]+)$/iu.exec(url);
  if (!match || match[2]!.split('/').some(part => !part || part === '.' || part === '..')) {
    return gitRemoteUrlAttempts(url);
  }
  return [url, `git@${match[1]}:${match[2]}`];
}
