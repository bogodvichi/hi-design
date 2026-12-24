import { execFile, spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

type SupportedPlatform = NodeJS.Platform;

export type BrowserOpenInvocation = {
  command: string;
  args: string[];
  options: SpawnOptions;
};

type OpenBrowserDeps = {
  platform?: SupportedPlatform;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  warn?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
};

const execFileAsync = promisify(execFile);
const FIND_MAC_DEFAULT_BROWSER = [
  'ObjC.import("AppKit");',
  'const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.invalid/"));',
  'if (app.isNil()) throw Error("No registered browser");',
  'ObjC.unwrap(app.path);',
].join('\n');

type RunBrowserCommand = (command: string, args: string[]) => Promise<string>;

async function runBrowserCommand(command: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(command, args, { timeout: 5_000, maxBuffer: 16 * 1024 });
  return stdout;
}

/** Launch the HTTPS handler explicitly so local scripts, styles and images
 * bypass the OS file-type associations and are opened as browser documents. */
export async function openLocalFileInDefaultBrowser(
  fileUrl: URL,
  { platform = process.platform, run = runBrowserCommand }: { platform?: SupportedPlatform; run?: RunBrowserCommand } = {},
): Promise<boolean> {
  if (platform !== 'darwin' || fileUrl.protocol !== 'file:' || fileUrl.hostname) return false;
  try {
    const browser = (await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FIND_MAC_DEFAULT_BROWSER])).trimEnd();
    if (!isAbsolute(browser) || !browser.endsWith('.app')) return false;
    await run('/usr/bin/open', ['-a', browser, fileUrl.href]);
    return true;
  } catch {
    return false;
  }
}

function quoteWindowsCommandArg(value: string, { force = false }: { force?: boolean } = {}): string {
  if (value.length === 0) return '""';
  if (!force && !/[\s"&<>|^%]/.test(value)) return value;
  const escaped = value.replace(/"/g, '""').replace(/%/g, '"^%"');
  return `"${escaped}"`;
}

export function createBrowserOpenInvocation(
  platform: SupportedPlatform,
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): BrowserOpenInvocation {
  if (platform === 'win32') {
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    // `start` is a cmd.exe builtin on Windows, not a real executable. The empty
    // title argument keeps cmd from treating the URL itself as the window title.
    // Match @open-design/platform's cmd.exe shim shape: Node's default Windows
    // argv quoting uses backslash escapes that cmd.exe does not understand, so
    // the inner command must be wrapped for `/s /c` and passed verbatim.
    const inner = [
      'start',
      quoteWindowsCommandArg(''),
      quoteWindowsCommandArg(url, { force: true }),
    ].join(' ');
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${inner}"`],
      options: { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true },
    };
  }

  return {
    command: 'open',
    args: [url],
    options: { detached: true, stdio: 'ignore' },
  };
}

export function openBrowser(url: string, deps: OpenBrowserDeps = {}): ChildProcess | null {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32' && platform !== 'darwin') return null;
  const spawn = deps.spawn ?? nodeSpawn;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const invocation = createBrowserOpenInvocation(platform, url, deps.env);

  try {
    const child = spawn(invocation.command, invocation.args, invocation.options);
    // Browser opening is best-effort. A missing opener must not crash the daemon
    // after the server has already started and printed its URL.
    child.on('error', (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      warn(`[od] failed to open browser: ${detail}`);
    });
    child.unref();
    return child;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    warn(`[od] failed to open browser: ${detail}`);
    return null;
  }
}
