import type { Express, RequestHandler } from 'express';
import { posix } from 'node:path';
import { load } from 'cheerio';
import type { PagePilotDocument, PagePilotPreparationRequest, PagePilotPreparationResponse } from '@open-design/contracts';
import { findPagePilotBuild } from '../../artifacts/compiled-artifact.js';
import type { RegisterDeveloperToolsRoutesDeps } from '../developer-tools.js';
import { preparePagePilotVueWithVite } from './page-pilot-vite.js';
import { preparePagePilotVue } from './page-pilot-vue.js';

export function isPagePilotFile(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && /\.html?$/i.test(value) && !/[\\:\0]/.test(value)
    && value.split('/').every(segment => segment && !segment.startsWith('.') && segment !== 'node_modules');
}

type SourceReader = (file: string) => Promise<string | null>;
type PrepareOptions = {
  root: string;
  target: PagePilotPreparationRequest;
  read: SourceReader;
  listFiles: () => Promise<string[]>;
  previewCwd?: string;
  signal: AbortSignal;
};

function previewPath(page: URL) {
  const route = page.hash.startsWith('#/') ? page.hash.slice(1) : page.pathname + page.search;
  return route === '/' ? undefined : '#' + route;
}

async function previewEntries(page: URL, cwd: string | undefined, read: SourceReader, listFiles: PrepareOptions['listFiles']) {
  const urlPath = decodeURIComponent(page.pathname.slice(1));
  const relative = urlPath.endsWith('/') || !urlPath ? urlPath + 'index.html' : urlPath;
  const root = !cwd || cwd === '.' ? '' : cwd + '/';
  for (const file of new Set([root + relative, ...(cwd !== undefined ? [root + 'index.html'] : [])])) {
    if (isPagePilotFile(file) && await read(file) !== null) return [file];
  }
  const files = await listFiles();
  const known = new Set(files);
  return files.filter(file => isPagePilotFile(file) && !/(?:^|\/)(?:dist|preview-dist)\//.test(file)
    && known.has(posix.join(posix.dirname(file), 'package.json'))).sort();
}

export async function preparePagePilotDocument({ root, target, read, listFiles, previewCwd, signal }: PrepareOptions): Promise<PagePilotPreparationResponse> {
  const page = target.kind === 'preview' ? new URL(target.url) : undefined;
  const managedFolder = previewCwd === undefined ? undefined : posix.normalize(previewCwd.replaceAll('\\', '/')).replace(/\/$/, '');
  const build = await findPagePilotBuild(root, target);
  const entries = build ? [build.sourceFile]
    : target.kind === 'file' ? [target.file] : await previewEntries(page!, managedFolder, read, listFiles);
  if (target.kind === 'preview' && target.entryFile && !entries.includes(target.entryFile)) return { kind: 'unmapped' };
  const entry = target.kind === 'preview' && target.entryFile ? target.entryFile : entries.length === 1 ? entries[0] : undefined;
  if (!entry) return entries.length ? { kind: 'choose-entry', entries } : { kind: 'unmapped' };
  if (!isPagePilotFile(entry)) return { kind: 'unmapped' };
  const source = await read(entry);
  if (source === null) return { kind: 'unmapped' };
  const $ = load(source);
  const hasModules = $('script[type="module"]').length > 0;
  const hasScripts = $('script').length > 0;
  const hasTemplates = $('template,script[type="text/x-template"]').length > 0;
  $('script,style,link,template,noscript').remove();
  const hasStaticContent = Boolean($('body').text().trim()
    || $('body').find('input,textarea,select,button,img,canvas,svg,video,audio,[placeholder],[alt],el-input,el-select,el-table').length);
  const requiresSourceMap = (hasScripts && !hasStaticContent && !hasTemplates) || (!!build && hasModules);
  const initialHash = page && previewPath(page);

  if (hasModules || requiresSourceMap) {
    signal.throwIfAborted();
    const vite = () => preparePagePilotVueWithVite(root, entry, signal).catch(error => {
      if (requiresSourceMap) throw error;
      return null;
    });
    const lightweight = () => preparePagePilotVue(entry, source, read).catch(() => null);
    // Native Vite config runs in the task process. Use registered build inputs
    // or the app directory of the already-running managed preview.
    const managedEntry = target.kind === 'preview' && posix.dirname(entry) === managedFolder;
    const vue = build ? await vite() ?? await lightweight() : await lightweight() ?? (managedEntry ? await vite() : null);
    signal.throwIfAborted();
    if (vue?.components.some(component => component.nodes.length)) {
      return { kind: 'ready', document: {
        fileName: entry, assetFile: entry, source: vue.entrySource, vue, requiresBuild: !!build,
        writableFiles: [entry, ...vue.components.map(component => component.filePath), ...vue.stylesheets.map(sheet => sheet.filePath)],
        ...(vue.instrumentedHtml && initialHash ? { initialHash } : {}),
      } };
    }
    if (requiresSourceMap) return { kind: 'unmapped' };
  }

  const templatePath = posix.join(posix.dirname(entry), 'source/template.html');
  const template = build ? null : await read(templatePath);
  const document: PagePilotDocument = template === null
    ? { fileName: entry, assetFile: entry, source, writableFiles: [entry], requiresBuild: !!build }
    : { fileName: templatePath, assetFile: entry, source: template, embeddedHtml: source, writableFiles: [templatePath], requiresBuild: true };
  return { kind: 'ready', document };
}

function preparationRequest(value: unknown): PagePilotPreparationRequest | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Partial<PagePilotPreparationRequest>;
  if (body.kind === 'file' && isPagePilotFile(body.file)) return { kind: 'file', file: body.file };
  if (body.kind === 'preview' && typeof body.conversationId === 'string' && body.conversationId.length <= 128
    && typeof body.url === 'string' && body.url.length <= 4096 && (body.entryFile === undefined || isPagePilotFile(body.entryFile))) {
    const url = URL.parse(body.url);
    if (url && url.protocol === 'http:' && !url.username && !url.password) {
      return { kind: 'preview', conversationId: body.conversationId, url: url.href,
        ...(body.entryFile === undefined ? {} : { entryFile: body.entryFile }) };
    }
  }
  return null;
}

export function registerPagePilotPreparationRoute(app: Express, ctx: RegisterDeveloperToolsRoutesDeps) {
  const prepare: RequestHandler = async (req, res) => {
    const project = ctx.projectStore.getProject(ctx.db, req.params.id);
    const error = ctx.http.sendApiError;
    if (!project || project.metadata?.teamMirrorRevokedAt) return error(res, 404, 'PROJECT_NOT_FOUND', 'Task not found');
    if (!await ctx.authorizeProjectRequest(req, res, project.id, { mode: 'write', capability: 'writeFiles' })) return;
    const target = preparationRequest(req.body);
    if (!target) return error(res, 400, 'BAD_REQUEST', 'Invalid page editing target');
    const { PROJECTS_DIR } = ctx.paths;
    const { resolveProjectDir, resolveProjectFilePath, readProjectFile, listFiles } = ctx.projectFiles;
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', abort);
    try {
      const root = resolveProjectDir(PROJECTS_DIR, project.id, project.metadata);
      let previewCwd: string | undefined;
      if (target.kind === 'preview') {
        const conversation = ctx.conversations.getConversation(ctx.db, target.conversationId);
        if (!conversation || conversation.projectId !== project.id) return error(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found in this task');
        const { preview, cwd } = ctx.developerTools.pageEditingPreview(conversation.id, root);
        if (preview.state !== 'running' || !preview.url || new URL(preview.url).origin !== new URL(target.url).origin) {
          return error(res, 400, 'BAD_REQUEST', 'The URL is outside the registered preview');
        }
        previewCwd = cwd;
      }
      let bytes = 0;
      const sources = new Map<string, Promise<string | null>>();
      function read(file: string) {
        const cached = sources.get(file);
        if (cached) return cached;
        if (sources.size >= 400) throw new Error('Too many page editing source files');
        const result = (async () => {
          controller.signal.throwIfAborted();
          const meta = await resolveProjectFilePath(PROJECTS_DIR, project!.id, file, project!.metadata).catch(() => null);
          if (!meta || meta.size > 24_000_000) return null;
          bytes += meta.size;
          if (bytes > 32_000_000) throw new Error('Page editing source exceeds its byte budget');
          return (await readProjectFile(PROJECTS_DIR, project!.id, file, project!.metadata)).buffer.toString('utf8');
        })();
        sources.set(file, result);
        return result;
      }
      const result = await preparePagePilotDocument({ root, target, read, signal: controller.signal,
        ...(previewCwd === undefined ? {} : { previewCwd }),
        listFiles: async () => (await listFiles(PROJECTS_DIR, project.id, { metadata: project.metadata })).map((file: { name: string }) => file.name) });
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(result);
    } catch (cause) {
      if (!controller.signal.aborted) error(res, 400, 'BAD_REQUEST', cause instanceof Error ? cause.message : 'Could not prepare page editing');
    } finally {
      res.off('close', abort);
    }
  };
  app.post('/api/projects/:id/page-pilot/prepare', prepare);
}
