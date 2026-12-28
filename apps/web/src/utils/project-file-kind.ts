import type { ProjectFileKind } from '../types';

export function inferProjectFileKind(name: string): ProjectFileKind {
  const lower = name.toLowerCase();
  const normalized = lower.replace(/\\/g, '/');
  const baseName = normalized.split('/').pop() ?? normalized;
  if (lower.endsWith('.sketch.json')) return 'sketch';
  if (/\.(html|htm)$/.test(lower)) return 'html';
  if (lower.endsWith('.vue')) return 'vue';
  if (lower.endsWith('.svg')) return 'sketch';
  if (/\.(png|jpe?g|gif|webp|avif)$/.test(lower)) {
    return baseName.startsWith('sketch-') ? 'sketch' : 'image';
  }
  if (/\.(mp4|mov|webm)$/.test(lower)) return 'video';
  if (/\.(mp3|wav|m4a)$/.test(lower)) return 'audio';
  if (/\.(md|txt)$/.test(normalized) && baseName !== 'cmakelists.txt') return 'text';
  if (inferProjectFileCodeLanguage(normalized, baseName)) return 'code';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'document';
  if (lower.endsWith('.pptx')) return 'presentation';
  if (lower.endsWith('.xlsx')) return 'spreadsheet';
  return 'binary';
}

const CODE_FILE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'mts', 'cts', 'json', 'jsonc', 'json5', 'jsonl',
  'ndjson', 'map',
  'css', 'scss', 'sass', 'less', 'pcss', 'postcss', 'styl', 'stylus', 'py',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'sh', 'bash',
  'zsh', 'shell', 'ps1', 'bat', 'cmd', 'mk', 'diff', 'patch', 'xml', 'xsl',
  'csv', 'tsv', 'gql', 'graphql', 'prisma', 'proto', 'mdx', 'astro', 'svelte',
  'pug', 'handlebars', 'hbs', 'webmanifest',
]);

const CODE_FILE_BASENAMES = new Set([
  '.editorconfig', '.gitconfig', '.npmrc', '.yarnrc', '.prettierrc',
  '.postcssrc', '.babelrc', '.eslintrc', '.stylelintrc', '.nvmrc', '.node-version',
  '.tool-versions', 'codeowners', 'dockerfile', 'gnumakefile', 'makefile',
  '.gitignore', '.gitattributes', '.dockerignore', '.npmignore',
  '.eslintignore', '.prettierignore', '.stylelintignore', 'yarn.lock',
  'bun.lock', 'deno.lock',
]);

function inferProjectFileCodeLanguage(normalized: string, baseName: string): boolean {
  if (baseName.startsWith('.env') || baseName.startsWith('dockerfile.')) return true;
  if (baseName.startsWith('.gitignore')) return true;
  if (baseName.startsWith('makefile.') || baseName === 'cmakelists.txt') return true;
  if (CODE_FILE_BASENAMES.has(baseName)) return true;
  const extensionIndex = baseName.lastIndexOf('.');
  return extensionIndex >= 1 && CODE_FILE_EXTENSIONS.has(baseName.slice(extensionIndex + 1));
}
