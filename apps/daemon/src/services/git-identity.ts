import {
  execFileBuffered,
  type BufferedCommandResult,
} from './login-shell.js';

const GIT_CONFIG_TIMEOUT_MS = 5_000;
const GIT_CONFIG_MAX_BUFFER = 64 * 1024;
const GIT_IDENTITY_EMAIL_DOMAIN = 'hikvision.com.cn';

type GitConfigKey = 'user.name' | 'user.email';

export type GitConfigRunner = (
  args: readonly string[],
) => Promise<BufferedCommandResult>;

export interface ConfigureGitIdentityOptions {
  runGit?: GitConfigRunner;
}

function defaultGitConfigRunner(args: readonly string[]): Promise<BufferedCommandResult> {
  return execFileBuffered('git', args, {
    timeout: GIT_CONFIG_TIMEOUT_MS,
    maxBuffer: GIT_CONFIG_MAX_BUFFER,
    windowsHide: true,
  });
}

function normalizedIdentityUsername(username: string): string {
  const normalized = username.trim();
  if (!normalized || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    throw new Error('Git identity username is invalid');
  }
  return normalized;
}

async function isGitConfigSet(
  key: GitConfigKey,
  runGit: GitConfigRunner,
): Promise<boolean> {
  const result = await runGit(['config', '--global', '--get', key]);
  if (result.ok) return result.stdout.trim().length > 0;
  if (result.code === 1) return false;
  throw new Error(`Unable to read global Git config ${key}`);
}

async function setGitConfig(
  key: GitConfigKey,
  value: string,
  runGit: GitConfigRunner,
): Promise<void> {
  const result = await runGit(['config', '--global', key, value]);
  if (!result.ok) throw new Error(`Unable to set global Git config ${key}`);
}

/**
 * Fill missing global Git author fields after an OA account signs in.
 * Existing values are never overwritten, and the two fields are handled
 * independently because users may have configured only one of them.
 */
export async function configureGitIdentity(
  username: string,
  options: ConfigureGitIdentityOptions = {},
): Promise<void> {
  const normalizedUsername = normalizedIdentityUsername(username);
  const email = `${normalizedUsername}@${GIT_IDENTITY_EMAIL_DOMAIN}`;
  const runGit = options.runGit ?? defaultGitConfigRunner;

  if (!await isGitConfigSet('user.name', runGit)) {
    await setGitConfig('user.name', normalizedUsername, runGit);
  }
  if (!await isGitConfigSet('user.email', runGit)) {
    await setGitConfig('user.email', email, runGit);
  }
}
