import type { Express, Request, Response } from 'express';
import type { CommunityDesignRequest, CommunityDesignResponse, StagedCommunityDesignRequest } from '@open-design/contracts';
import type { RegisterProjectExportRoutesDeps } from '../import-export-routes.js';
import { requireLocalDaemonRequest } from '../http/local-daemon-request.js';
import { readProjectCover } from '../artifacts/project-cover-storage.js';
import { renderProjectCover, selectProjectCoverEntry, isLikelyBlankCover } from '../artifacts/project-cover.js';
import { CommunityDesignJobs, createCommunityAnalyzer, type DesignEvidence } from '../services/community-design.js';

export function validAnalysisId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{16,128}$/.test(value);
}

export function registerCommunityDesignRoutes(
  app: Express,
  ctx: RegisterProjectExportRoutesDeps,
  authorize: (req: Request, res: Response) => Promise<unknown>,
) {
  const jobs = new CommunityDesignJobs();
  const analyze = ctx.analyzeCommunityDesign ?? createCommunityAnalyzer(ctx.paths.RUNTIME_DATA_DIR_CANONICAL);
  const { sendApiError } = ctx.http;
  const { PROJECTS_DIR } = ctx.paths;
  const { desktopArtifactExporter, buildDesktopArtifactExportInput, daemonUrlRef } = ctx.exports;

  async function generate(task: string, preferred?: string, locale = 'zh-CN') {
    const project = ctx.projectStore.getProject(ctx.db, task);
    if (!project) throw new Error('Template unavailable');
    const { metadata } = project;
    const files: { name: string; size: number }[] = await ctx.projectFiles.listFiles(PROJECTS_DIR, task, { metadata });
    const entry = selectProjectCoverEntry(files, preferred || metadata?.entryFile);
    const read = async (name: string): Promise<Buffer> =>
      (await ctx.projectFiles.readProjectFile(PROJECTS_DIR, task, name, metadata)).buffer;
    const sources: DesignEvidence['sources'] = [];
    const candidates = files.filter(f => f.size < 3_000_000 && /\.(html?|css|scss|vue|svelte|jsx|tsx)$/i.test(f.name))
      .sort((a, b) => Number(b.name === entry) - Number(a.name === entry));
    for (const { name } of candidates.slice(0, 5)) {
      const content = await read(name).catch(() => null);
      if (content) sources.push({ name, text: content.toString('utf8', 0, 64_000) });
    }
    const cover = await readProjectCover(PROJECTS_DIR, task, metadata).catch(() => null);
    let screenshot: Buffer | null = cover && !await isLikelyBlankCover(cover.buffer) ? cover.buffer : null;
    if (!screenshot && entry && files.some(f => f.name === entry && f.size <= 12_000_000)) {
      try {
        const buffer = await read(entry);
        if (/\.(png|webp|jpe?g)$/i.test(entry)) screenshot = buffer;
        else if (desktopArtifactExporter) {
          const base = await buildDesktopArtifactExportInput({
            daemonUrl: daemonUrlRef.current, fileName: entry, format: 'image', sourceHtml: '',
            projectId: task, projectsRoot: PROJECTS_DIR,
          });
          screenshot = await renderProjectCover({
            file: { name: entry, buffer }, title: project.name || entry,
            ...(base.baseHref ? { baseHref: base.baseHref } : {}), exporter: desktopArtifactExporter,
          });
        }
      } catch { /* Source analysis is still useful without a renderer. */ }
    }
    return analyze({ sources, screenshot, locale });
  }

  async function respond(res: Response, input: CommunityDesignRequest, task: string | null, run: () => Promise<string>) {
    if (!validAnalysisId(input.analysisId) || (input.entryFile !== undefined && typeof input.entryFile !== 'string')
      || (input.locale !== undefined && typeof input.locale !== 'string')) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid design request');
    }
    const designNotes = await jobs.start(input.analysisId, task, run);
    if (!designNotes) return sendApiError(res, 502, 'UPSTREAM_UNAVAILABLE', 'Design analysis failed');
    res.json({ designNotes } satisfies CommunityDesignResponse);
  }

  app.post('/api/projects/:id/community-design', async (req, res) => {
    const task = req.params.id;
    if (!ctx.validation.isSafeId(task)) return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid task');
    if (!await authorize(req, res)) return;
    const input: CommunityDesignRequest = req.body ?? {};
    await respond(res, input, task, () => generate(task, input.entryFile, input.locale));
  });

  app.post('/api/community/design-analysis', requireLocalDaemonRequest, async (req, res) => {
    const input: StagedCommunityDesignRequest = req.body ?? {};
    if (!Array.isArray(input.sources) || input.sources.length > 5
      || input.sources.some(f => typeof f?.text !== 'string' || f.text.length > 16000 || typeof f.name !== 'string' || f.name.length > 512)
      || (input.image !== undefined && typeof input.image !== 'string')) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid staged design');
    }
    await respond(res, input, null, async () => {
      let screenshot: Buffer | null = input.image ? Buffer.from(input.image, 'base64') : null;
      const html = input.sources.find(f => /\.html?$/i.test(f.name));
      if (!screenshot && html && desktopArtifactExporter) {
        screenshot = await renderProjectCover({
          file: { name: html.name, buffer: Buffer.from(html.text) }, title: 'Template', exporter: desktopArtifactExporter,
        }).catch(() => null);
      }
      return analyze({ sources: input.sources, screenshot, locale: input.locale ?? 'zh-CN' });
    });
  });
  return { jobs, generate };
}
