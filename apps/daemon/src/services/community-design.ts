import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL, type CommunityDesignSelection } from '@open-design/contracts';
import { LanzAccountService } from '../integrations/lanz-account.js';
import { readLanzCompletion } from '../runtimes/lanz-vision-extraction.js';
import { communityDesignPrompt } from '../prompts/community-design.js';
import { hdwPost } from '../http/hdw.js';

export interface DesignEvidence {
  sources: { name: string; text: string }[];
  screenshot: Buffer | null;
  locale: string;
}

export function createCommunityAnalyzer(dataDir: string) {
  const account = new LanzAccountService(dataDir);
  return async ({ sources, screenshot, locale }: DesignEvidence) => {
    const image = screenshot && await sharp(screenshot, { limitInputPixels: 40_000_000 })
      .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
      .png().toBuffer().catch(() => null);
    if (!image && !sources.length) throw new Error('Missing design evidence');
    const credentials = await account.load();
    if (!credentials.ok) throw new Error('Lanz unavailable');
    const snippets = sources.map(({ name, text }) => ({
      name: name.split('/').pop(),
      text: text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/data:[^\s"')]+/gi, '[asset]').slice(0, 12000),
    }));
    const response = await fetch(`${LANZ_OPENAI_BASE_URL}/chat/completions`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.apiKey}` },
      body: JSON.stringify({
        model: LANZ_DEFAULT_MODEL, temperature: 0.2, max_tokens: 3000, stream: true,
        messages: [
          { role: 'system', content: communityDesignPrompt(locale) },
          { role: 'user', content: [
            { type: 'text', text: JSON.stringify({ sources: snippets }) },
            ...(image ? [{ type: 'image_url', image_url: { url: `data:image/png;base64,${image.toString('base64')}` } }] : []),
          ] },
        ],
      }),
    });
    if (!response.ok) throw new Error('Design model unavailable');
    const completion = await readLanzCompletion(response);
    const notes = completion.text.trim();
    if (completion.issue || completion.finishReason !== 'stop' || !notes || notes.length > 8000) {
      throw new Error('Invalid analysis');
    }
    return notes;
  };
}

// A client-generated analysis ID lets publish attach to work still running after
// the dialog has closed. Retain only the result promise, never source files.
export class CommunityDesignJobs {
  private jobs = new Map<string, { task: string | null; result: Promise<string | null> }>();

  start(id: string, task: string | null, generate: () => Promise<string>) {
    const previous = this.jobs.get(id);
    if (previous) return previous.task === task ? previous.result : null;
    if (this.jobs.size >= 128) return null;
    const result = generate().catch(() => null);
    this.jobs.set(id, { task, result });
    setTimeout(() => this.jobs.delete(id), 10 * 60_000).unref();
    return result;
  }

  publication(task: string, selection: CommunityDesignSelection, generate: () => Promise<string>) {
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
        const designNotes = await result || fallback;
        if (!designNotes) return false;
        const reply = await hdwPost<{ updated: boolean }>('/community/design-notes',
          { versionId, token, designNotes }, []);
        return reply?.updated === true;
      },
    };
  }
}
