import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { applyProjectFileTextEdits } from '@open-design/contracts';
import { composeProjectFileTextEdits, createProjectFileTextPatch, reverseProjectFileTextEdits } from '../../src/runtime/project-file-text-patch';
import { prepareManualEditSource } from '../../src/edit-mode/source-patches';
import { buildSourceRangeEdits } from '../../src/edit-mode/source-edit-plan';
import type { SourceEditRequest } from '../../src/edit-mode/source-edit-worker-client';

async function computeRanges(request: SourceEditRequest) {
  if (request.kind !== 'ranges') throw new Error('Expected a source range plan');
  return buildSourceRangeEdits(request.source, request.changes);
}

describe('incremental file writes', () => {
  it('composes distant and overlapping history steps without sending the untouched middle', () => {
    const source = 'ab' + 'x'.repeat(7 * 1024 * 1024) + 'cd';
    const steps = [
      [{ start: 1, deleteCount: 1, insert: '蓝色🎨' }, { start: source.length, deleteCount: 0, insert: '!' }],
      [{ start: 2, deleteCount: 1, insert: '天' }, { start: source.length + 2, deleteCount: 2, insert: '?' }],
      [{ start: 0, deleteCount: 2, insert: '' }],
    ];
    const edits = composeProjectFileTextEdits(source.length, steps);
    expect(edits).toHaveLength(2);
    expect(JSON.stringify(edits).length).toBeLessThan(200);
    const next = applyProjectFileTextEdits(source, edits);
    expect(next).toBe(steps.reduce(applyProjectFileTextEdits, source));
    expect(applyProjectFileTextEdits(next, reverseProjectFileTextEdits(source, edits))).toBe(source);
    expect(composeProjectFileTextEdits(0, [
      [{ start: 0, deleteCount: 0, insert: 'x' }], [{ start: 0, deleteCount: 1, insert: '' }],
    ])).toEqual([]);
  });

  it('updates runtime overrides without rewriting a seven MiB document', async () => {
    const dom = new JSDOM('');
    globalThis.DOMParser = dom.window.DOMParser;
    try {
      // Capture the editor's real serialization changes on a small document;
      // parsing a multi-MiB DOM is unrelated to this diff/round-trip contract.
      const template = '<!DOCTYPE html><html><body><div id="root"></div><!--LARGE_PAYLOAD--></body></html>\n';
      const operation = { kind: 'set-style', id: 'runtime:body > div:nth-of-type(1) > p:nth-of-type(1)', styles: { color: 'blue' } } as const;
      const result = await prepareManualEditSource(template, operation, computeRanges);
      expect(result.ok).toBe(true);
      expect(result.source).toContain('<!--LARGE_PAYLOAD-->');
      expect(result.edits).toHaveLength(1);
      const payload = 'x'.repeat(7 * 1024 * 1024);
      const before = template.replace('LARGE_PAYLOAD', payload);
      const after = result.source.replace('LARGE_PAYLOAD', payload);
      // The edit is before the large embedded payload, so the same ranges
      // apply to the full file without allocating a second HTML DOM in jsdom.
      const patch = await createProjectFileTextPatch(before, after, result.edits);
      expect(new TextEncoder().encode(JSON.stringify(patch)).length).toBeLessThan(4096);
      expect(applyProjectFileTextEdits(before, patch.edits)).toBe(after);
      expect(applyProjectFileTextEdits(after, reverseProjectFileTextEdits(before, patch.edits))).toBe(before);
    } finally {
      Reflect.deleteProperty(globalThis, 'DOMParser');
      dom.window.close();
    }
  });

  it('preserves source formatting and nested markup when updating text, styles, links, and images', async () => {
    const dom = new JSDOM('');
    globalThis.DOMParser = dom.window.DOMParser;
    try {
      const before = "<!DOCTYPE html>\r\n<html><head></head><body>\r\n<H1 data-od-id='heading'>Old</H1>\r\n"
        + "<a data-od-id='link' href=/old><i></i><span>Old link</span></a>\r\n<img data-od-id='img' src=assets/a/>\r\n</body></html>\r\n";
      const heading = await prepareManualEditSource(before, { kind: 'set-text', id: 'heading', value: '新 <标题> & color' }, computeRanges);
      expect(heading.source).toBe(before.replace('>Old<', '>新 &lt;标题&gt; &amp; color<'));
      const style = await prepareManualEditSource(heading.source, { kind: 'set-style', id: 'heading', styles: { color: 'blue' } }, computeRanges);
      expect(style.source).toBe(heading.source.replace("data-od-id='heading'", "data-od-id='heading' style=\"color: blue;\""));
      const link = await prepareManualEditSource(style.source, { kind: 'set-link', id: 'link', href: '/new?a=1&b=2', text: 'New link' }, computeRanges);
      expect(link.source).toBe(style.source.replace('href=/old', 'href="/new?a=1&amp;b=2"').replace('Old link', 'New link'));
      const image = await prepareManualEditSource(link.source, { kind: 'set-image', id: 'img', src: 'assets/a/', alt: 'A "photo"' }, computeRanges);
      expect(image.source).toBe(link.source.replace('src=assets/a/>', 'src=assets/a/ alt="A &quot;photo&quot;">'));
      for (const [input, result] of [[before, heading], [heading.source, style], [style.source, link], [link.source, image]] as const) {
        expect(result.edits).toBeDefined();
        expect(applyProjectFileTextEdits(input, result.edits!)).toBe(result.source);
        expect(applyProjectFileTextEdits(result.source, reverseProjectFileTextEdits(input, result.edits!))).toBe(input);
      }
    } finally {
      Reflect.deleteProperty(globalThis, 'DOMParser');
      dom.window.close();
    }
  });

  it('replaces the changed range when normalization would require thousands of edits', async () => {
    const before = '<body>\r\n' + '  <p>row</p>\r\n'.repeat(26000) + '</body>';
    const after = before.replaceAll('\r\n', '\n').replace('>row<', '>edited<');
    const patch = await createProjectFileTextPatch(before, after);
    expect(patch.edits).toHaveLength(1);
    expect(applyProjectFileTextEdits(before, patch.edits)).toBe(after);
  });
});
