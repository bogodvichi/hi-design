import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { communityDesignHeadings, type CommunityDesignSelection, type ConversationExecutionSelection } from '@open-design/contracts';
import { designApi } from './community-design-api.js';
import { designLocal } from './community-design-local.js';
import { communityDesignPrompt } from '../prompts/community-design.js';
import { hdwPost } from '../http/hdw.js';

export interface DesignEvidence {
  sources: { name: string; text: string }[];
  screenshot: Buffer | null;
  locale: string;
  selection: ConversationExecutionSelection | undefined;
  signal?: AbortSignal;
}

const sectionKeys = ['visualStyle', 'layout', 'designTokens', 'components', 'interactions'] as const;

// Render the headings ourselves so switching providers cannot change the outline.
export function formatDesignNotes(raw: string, locale: string): string {
  let data: unknown;
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    return '';
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
  const headings = communityDesignHeadings(locale);
  const sections = sectionKeys.map(key => {
    const value = (data as Record<string, unknown>)[key];
    return typeof value === 'string' ? value.replace(/^\s*#{1,6}\s+/gm, '').trim() : '';
  });
  if (!sections.some(Boolean)) return '';
  return sections.map((body, index) => headings[index] + '\n' + body).join('\n\n').trim();
}

export function createCommunityAnalyzer(dataDir: string) {
  return async ({ sources, screenshot, locale, selection, signal }: DesignEvidence) => {
    signal?.throwIfAborted();
    const image = screenshot && await sharp(screenshot, { limitInputPixels: 40_000_000 })
      .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
      .png().toBuffer().catch(() => null);
    if (!image && !sources.length) throw new Error('Missing design evidence');
    if (!selection) throw new Error('Design model unavailable');
    const snippets = sources.map(({ name, text }) => ({
      name: name.split('/').pop(),
      text: text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/data:[^\s"')]+/gi, '[asset]').slice(0, 12000),
    }));
    signal?.throwIfAborted();
    const complete = selection.kind === 'api' ? await designApi(dataDir, selection) : await designLocal(dataDir, selection);
    const source = snippets.length ? JSON.stringify({ sources: snippets }) : '';
    let truncated = false;
    for (const compact of [false, true]) {
      const prompt = communityDesignPrompt(locale) + (compact ? '\nKeep it under 500 characters. Use one sentence per field. Return valid JSON.' : '');
      signal?.throwIfAborted();
      const result = await complete(prompt, source, image, signal);
      signal?.throwIfAborted();
      truncated = result.truncated;
      if (truncated) continue;
      const notes = formatDesignNotes(result.text, locale);
      if (notes && notes.length <= 8000) return notes;
    }
    throw new Error(truncated ? 'Design output truncated' : 'Invalid analysis');
  };
}

// A client-generated analysis ID lets publish attach to work still running after
// the dialog has closed. Retain only the result promise, never source files.
export class CommunityDesignJobs {
  // Cancellation can reach the daemon before the original request finishes authorization.
  private earlyCancellations = new Set<string>();
  private jobs = new Map<string, {
    task: string | null;
    controller: AbortController | null;
    result: Promise<{ notes: string } | { error: string } | null>;
  }>();

  cancel(id: string) {
    const job = this.jobs.get(id);
    if (!job) {
      if (this.earlyCancellations.size < 128 && !this.earlyCancellations.has(id)) {
        this.earlyCancellations.add(id);
        setTimeout(() => this.earlyCancellations.delete(id), 30_000).unref();
      }
      return false;
    }
    if (!job.controller) return false;
    job.controller.abort();
    job.controller = null;
    return true;
  }

  start(id: string, task: string | null, generate: (signal: AbortSignal) => Promise<string>) {
    if (this.earlyCancellations.has(id)) return Promise.resolve(null);
    const previous = this.jobs.get(id);
    if (previous) return previous.task === task ? previous.result : null;
    if (this.jobs.size >= 128) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const result = generate(signal).then(notes => signal.aborted ? null : { notes }, (error: unknown) => signal.aborted ? null : ({
      error: error instanceof Error && error.message === 'Design output truncated'
        ? 'Design output truncated' : error instanceof Error && error.message === 'Invalid analysis'
          ? 'Design analysis failed' : 'Design model unavailable',
    }));
    const job = { task, controller: controller as AbortController | null, result };
    this.jobs.set(id, job);
    void result.then(() => { job.controller = null; });
    setTimeout(() => {
      if (this.jobs.get(id) === job) this.jobs.delete(id);
    }, 10 * 60_000).unref();
    return result;
  }

  publication(task: string, selection: CommunityDesignSelection, generate: (signal: AbortSignal) => Promise<string>) {
    if (selection.designNotes !== undefined || !selection.designAnalysisId) {
      return { fields: { designNotes: selection.designNotes?.trim() }, complete: null };
    }
    const id = selection.designAnalysisId;
    const job = this.jobs.get(id);
    // A staged selection can be published before the browser finishes reading
    // its zip. In that case analyze the newly imported task instead.
    const result = job?.task === null ? job.result : this.start(id, task, generate);
    const fallback = selection.designNotesFallback?.trim();
    const token = randomBytes(32).toString('hex');
    return {
      fields: { designWriteHash: createHash('sha256').update(token).digest('hex') },
      complete: async (versionId: string) => {
        const outcome = await result;
        const designNotes = (outcome && 'notes' in outcome && outcome.notes) || fallback;
        if (!designNotes) return false;
        const reply = await hdwPost<{ updated: boolean }>('/community/design-notes',
          { versionId, token, designNotes }, []);
        return reply?.updated === true;
      },
    };
  }
}
