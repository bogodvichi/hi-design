import { mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

const TEMP_KEYS = ['TEMP', 'TMP', 'TMPDIR'];

export const WINDOWS_OPENCODE_FILE_SCRIPT_HINT =
  'For Windows file changes involving non-ASCII text or multi-line logic, write a UTF-8 script with the file tool in the working directory or the runtime temporary directory, then execute the script by path. Read and write text using explicit encodings and preserve the target file’s BOM when editing.';

export function configureOpenCodeProjectTemp(
  cwd: string,
  env: NodeJS.ProcessEnv,
): () => Promise<void> {
  // OpenCode advertises an os.tmpdir()-relative directory to the model.
  // Keep it beneath the already-authorized task directory. The hidden
  // run-private directory is skipped by project listings and artifact scans.
  const directory = mkdtempSync(path.join(realpathSync.native(cwd), '.od-opencode-'));
  for (const key of Object.keys(env)) {
    if (TEMP_KEYS.includes(key.toUpperCase())) delete env[key];
  }
  for (const key of TEMP_KEYS) env[key] = directory;
  return () => rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
