import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const dynamic = 'force-static';

export async function GET() {
  // tools-dev starts Next from the workspace root, while next build runs from apps/web.
  const path = 'packages/components/src/preview-page-sidebar.css';
  const styles = await readFile(resolve(path), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return readFile(resolve('../..', path), 'utf8');
  });
  return new Response(styles, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
}
