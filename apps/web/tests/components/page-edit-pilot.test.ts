import { describe, expect, it } from 'vitest';
import { selectionCanvas } from '../../src/page-edit-pilot/canvas';
import { createPilotSource, emptyDraft, marker, normalizeStyleValue, renderPilotSource, renderPilotStylesheets, validTokenEdit } from '../../src/page-edit-pilot/source';

describe('page editing pilot source', () => {
  it('applies the prototype sizing limits and accepts unitless pixel input', () => {
    expect(normalizeStyleValue('font-size', '24')).toBe('24px');
    expect(normalizeStyleValue('font-size', '120px')).toBeUndefined();
    expect(normalizeStyleValue('width', '0')).toBeUndefined();
    expect(normalizeStyleValue('height', '130%')).toBeUndefined();
    expect(normalizeStyleValue('width', '240px;display:none')).toBeUndefined();
  });

  it('writes changed text and the selected theme declaration into the original source', () => {
    const source = `<!doctype html><style>
:root { --brand-color: #123; --brand-label: var(--brand-color) }
[data-theme="dark"] { --brand-color: #fff }
</style><main><h1 data-meta='keep'>Title &amp; subtitle</h1><script src="local.js"></script></main>`;
    const model = createPilotSource(source);
    const title = [...model.nodes.values()].find(node => node.tag === 'h1')!;
    const dark = model.tokens.find(token => token.selector === '[data-theme="dark"]')!;
    const edit = {
      ...emptyDraft,
      elements: { [title.id]: { texts: { [title.texts[0]!.key]: 'New <Title>' } } },
      tokens: { [dark.id]: '#456' },
    };
    expect(renderPilotSource(model, edit)).toBe(
      source.replace('Title &amp; subtitle', 'New &lt;Title&gt;').replace('#fff', '#456'),
    );
    expect(renderPilotSource(model, edit, true)).toContain(`${marker}="${title.id}"`);
    const brand = model.tokens.find(token => token.name === '--brand-color' && token.selector === ':root')!;
    expect(validTokenEdit(model.tokens, {}, brand, 'var(--brand-label)')).toBe(false);
  });

  it('keeps whitespace and nested edits in their source slots across two levels of reordering', () => {
    const source = '<main><article><p>A</p>\n<p>B</p></article> <!-- gap --> <article>C</article></main>';
    const model = createPilotSource(source);
    const [first, second] = [...model.nodes.values()].filter(node => node.tag === 'article').map(node => node.id);
    const [a, b] = [...model.nodes.values()].filter(node => node.tag === 'p').map(node => node.id);
    const output = renderPilotSource(model, {
      ...emptyDraft,
      elements: { [b!]: { texts: { 0: 'Changed' } } },
      orders: {
        outer: { slots: [first!, second!], order: [second!, first!] },
        inner: { slots: [a!, b!], order: [b!, a!] },
      },
    });
    expect(output).toBe('<main><article>C</article> <!-- gap --> <article><p>Changed</p>\n<p>A</p></article></main>');
  });

  it('edits a linked stylesheet declaration in place and leaves the HTML link and other theme intact', () => {
    const source = '<link rel="stylesheet" href="theme.css"><p>Preview</p>';
    const text = ':root { --brand-color: #123; }\n[data-theme="dark"] { --brand-color: #fff; }';
    const model = createPilotSource(source, [{ filePath: 'nested/theme.css', text }]);
    const dark = model.tokens.find(token => token.selector === '[data-theme="dark"]')!;
    const changes = { ...emptyDraft, tokens: { [dark.id]: '#456' } };
    expect(model.stylesheetRefs).toEqual(['theme.css']);
    expect(renderPilotSource(model, changes)).toBe(source);
    expect(renderPilotStylesheets(model, changes).get('nested/theme.css')).toBe(text.replace('#fff', '#456'));
  });

  it('prepares the head and strips navigation and scripts from the selection canvas', () => {
    const output = selectionCanvas('<meta http-equiv="refresh" content="0;url=/another"><base href="/other/"><p onclick="run()">Page</p><iframe src="/other"></iframe><script src="/other.js"></script>', '/project/assets/');
    expect(output).toContain('<base href="/project/assets/">');
    expect(output).toContain("script-src 'none'");
    expect(output).toContain('<p>Page</p>');
    expect(output).not.toMatch(/<iframe|<script|\/other|http-equiv="refresh"/);
  });
});
