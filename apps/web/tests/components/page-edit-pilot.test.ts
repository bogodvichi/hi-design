import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSrcdoc } from '../../src/runtime/srcdoc';
import {
  addPilotVueSources, createPilotSource, editableInteractionStates, editableTextAttributes, emptyDraft, marker, normalizeStyleValue, pilotVariableTarget,
  renderPilotSource, renderPilotStylesheets, resolvedTokenValue, validTokenEdit,
} from '../../src/page-edit-pilot/source';
import { controlStateSelector, controlStyleAnchor, controlStyleMarker, previewStateSelector } from '../../src/page-edit-pilot/interaction-styles';

describe('page editing pilot source', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('edits the original markup inside Vue runtime templates without treating executable scripts as markup', () => {
    const template = '<script type="text/x-template" id="controls"><div><button>Search</button></div></script>';
    const runtime = '<script>const sample = "<button>Runtime string</button>";</script>';
    const model = createPilotSource(template + runtime);
    const buttons = [...model.nodes.values()].filter(node => node.tag === 'button');
    expect(buttons.map(node => node.texts[0]?.value)).toEqual(['Search']);
    const [button] = buttons;
    const draft = { ...emptyDraft, elements: { [button!.id]: { texts: { [button!.texts[0]!.key]: 'Find' } } } };
    expect(renderPilotSource(model, draft)).toBe(template.replace('>Search<', '>Find<') + runtime);
    expect(renderPilotSource(model, emptyDraft, true)).toContain(`<button ${marker}="${button!.id}">Search</button>`);
  });
  it('keeps edited copy inside a browser Vue component’s JavaScript literal', () => {
    const filePath = 'src/Workbench.js';
    const source = 'export default { template: `<h1>Workbench</h1>` };';
    const textStart = source.indexOf('Workbench');
    const endOffset = textStart + 'Workbench'.length;
    const id = 'heading';
    const html = createPilotSource('<div id="app"></div>');
    const { files } = addPilotVueSources('index.html', html, {
      html: '', entrySource: html.source, stylesheets: [],
      components: [{ filePath, source, globalStyles: [], nodes: [{
        id, tag: 'h1', parentId: null, attrs: [], conditional: false, boundStyle: false,
        range: { startOffset: textStart - 4, endOffset: endOffset + 5 },
        startTag: { startOffset: textStart - 4, endOffset: textStart },
        endTag: { startOffset: endOffset, endOffset: endOffset + 5 },
        texts: [{ key: 0, value: 'Workbench', range: { startOffset: textStart, endOffset } }],
      }] }],
    });
    const value = 'A ` name ${tag} \\ path';
    const saved = renderPilotSource(files.get(filePath)!, {
      ...emptyDraft, elements: { [id]: { texts: { 0: value } } },
    });
    expect(saved).toBe('export default { template: `<h1>A &#96; name &#36;{tag} &#92; path</h1>` };');
  });
  it('applies the prototype sizing limits and accepts unitless pixel input', () => {
    expect(normalizeStyleValue('font-size', '24')).toBe('24px');
    expect(normalizeStyleValue('font-size', '120px')).toBeUndefined();
    expect(normalizeStyleValue('width', '0')).toBeUndefined();
    expect(normalizeStyleValue('height', '130%')).toBeUndefined();
    expect(normalizeStyleValue('width', '240px;display:none')).toBeUndefined();
  });

  it('writes independent control states with a stable anchor and keeps the authored stylesheet intact', () => {
    vi.stubGlobal('CSS', { supports: () => true });
    const html = '<html><head><style>.action:hover{color:blue}</style></head><body>'
      + '<button class="action" style="font-size: 16px">Edit</button><button class="action">Other</button><p>Copy</p></body></html>';
    const initial = createPilotSource(html);
    const button = [...initial.nodes.values()].find(node => node.tag === 'button')!;
    expect(editableInteractionStates(button)).toEqual(['hover', 'focus', 'focus-visible', 'active', 'disabled']);
    expect(editableInteractionStates([...initial.nodes.values()].find(node => node.tag === 'p')!)).toBeUndefined();
    const updated = renderPilotSource(initial, { ...emptyDraft, elements: {
      [button.id]: { stateStyles: { hover: { color: 'var(--brand)' }, active: { color: 'green' } } },
    } });
    expect(updated).toContain('<style>.action:hover{color:blue}</style>');
    expect(updated).toContain(`<button class="action" style="font-size: 16px" ${controlStyleAnchor}="${button.id}">Edit</button>`);
    expect(updated).toContain('<button class="action">Other</button>');
    const anchor = `[${controlStyleAnchor}="${button.id}"]`;
    expect(updated).toContain(controlStateSelector(anchor, 'hover') + ' {color:var(--brand)!important}');
    const reopened = createPilotSource(updated);
    const reopenedButton = [...reopened.nodes.values()].find(node => node.tag === 'button')!;
    const merged = renderPilotSource(reopened, { ...emptyDraft, elements: {
      [reopenedButton.id]: {
        styles: { color: 'purple' },
        stateStyles: { hover: { 'background-color': 'yellow' }, focus: { color: 'gray' } },
      },
    } });
    expect(merged.split(controlStyleMarker)).toHaveLength(2);
    expect(merged).toContain(controlStateSelector(anchor, 'normal') + ' {color:purple!important}');
    expect(merged).toContain('style="font-size: 16px"');
    expect(merged).toContain(controlStateSelector(anchor, 'hover') + ' {color:var(--brand)!important;background-color:yellow!important}');
    expect(merged).toContain(controlStateSelector(anchor, 'focus') + ' {color:gray!important}');
    expect(merged.indexOf(controlStateSelector(anchor, 'focus'))).toBeLessThan(merged.indexOf(controlStateSelector(anchor, 'active')));
    expect(merged).toContain(`${controlStyleAnchor}="${button.id}"`);
  });

  it('mirrors state selectors without changing quoted attributes or pseudo-elements', () => {
    const selector = '[title=":hover"].action:hover:focus-visible::before,button[aria-disabled="true"]';
    expect(previewStateSelector(selector, 'data-state')).toBe('[title=":hover"].action'
      + ':is(:hover:not(:where([data-state])),[data-state~="hover"])'
      + ':is(:focus-visible:not(:where([data-state])),[data-state~="focus-visible"])::before,'
      + 'button:is([aria-disabled="true"]:not(:where([data-state])),[data-state~="disabled"])');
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
    expect(validTokenEdit(model.themes, {}, brand, 'var(--brand-label)')).toBe(false);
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

  it('uses the effective HUI theme declarations and ignores component-scoped declarations at scale', () => {
    const components = Array.from({ length: 2000 }, (_, i) => `:root .el-component-${i} { --h-component-${i}: var(--h-brand); }`).join('\n');
    const text = `:root { --h-brand: #b00; --h-spacing: 4px; }
html.dark { --h-brand: #9cf; --h-label: var(--h-brand); --h-local-alias: var(--h-spacing); }
:root { color-scheme: lightBlue; --h-brand: #248; --h-label: var(--h-brand); }
html.dark .el-button { --h-brand: hotpink; }
${components}`;
    const source = '<link rel="stylesheet" href="vendor/hui.css"><p>Preview</p>';
    const model = createPilotSource(source, [{ filePath: 'vendor/hui.css', hrefs: ['vendor/hui.css'], text }]);
    expect(model.themes.map(({ id, tokens }) => [id, tokens.map(token => token.name)])).toEqual([
      ['blue-light', ['--h-brand', '--h-label']],
      ['blue-dark', ['--h-brand', '--h-label', '--h-local-alias']],
      ['base', ['--h-spacing']],
    ]);
    const [light, dark, shared] = model.themes;
    const lightBrand = light!.definitions.get('--h-brand')!;
    const darkBrand = dark!.definitions.get('--h-brand')!;
    const draft = { ...emptyDraft, tokens: { [lightBrand.id]: '#789' } };
    expect(resolvedTokenValue(light!.definitions, draft.tokens, light!.definitions.get('--h-label')!)).toBe('#789');
    expect(resolvedTokenValue(dark!.definitions, draft.tokens, dark!.definitions.get('--h-label')!)).toBe('#9cf');
    expect(validTokenEdit(model.themes, draft.tokens, darkBrand, 'var(--h-label)')).toBe(false);
    expect(validTokenEdit(model.themes, draft.tokens, shared!.tokens[0]!, 'var(--h-local-alias)')).toBe(false);
    expect(renderPilotStylesheets(model, draft).get('vendor/hui.css')).toBe(text.replace('#248', '#789'));
  });

  it('isolates named theme files and honors stylesheets and inline declarations in document order', () => {
    const light = ':root, html { --h-color: #234; }';
    const dark = ':root { --h-color: #abc; }';
    const source = `<style>:root { --layout-gap: 2px; }</style>
<link rel="stylesheet" href="./base.css">
<link rel="stylesheet" href="./color-blue-light.tokens.css" media="(prefers-color-scheme: light)">
<link rel="stylesheet" href="./color-blue-dark.tokens.css" media="(prefers-color-scheme: dark)">
<style>@media (max-width: 900px) { :root { --responsive: 1; } }</style>`;
    const model = createPilotSource(source, [
      { filePath: 'base.css', text: ':root { --layout-gap: 4px; }', hrefs: ['./base.css'] },
      { filePath: 'color-blue-light.tokens.css', text: light, hrefs: ['./color-blue-light.tokens.css'] },
      { filePath: 'color-blue-dark.tokens.css', text: dark, hrefs: ['./color-blue-dark.tokens.css'] },
    ]);
    expect(model.themes.map(({ id, tokens }) => [id, tokens[0]?.value])).toEqual([
      ['blue-light', '#234'], ['blue-dark', '#abc'], ['base', '4px'],
    ]);
    const color = model.themes[1]!.tokens[0]!;
    const writes = renderPilotStylesheets(model, { ...emptyDraft, tokens: { [color.id]: '#eec' } });
    expect(writes.get('color-blue-light.tokens.css')).toBe(light);
    expect(writes.get('color-blue-dark.tokens.css')).toBe(dark.replace('#abc', '#eec'));
  });

  it('prefers the HUI theme source sheets over the bundled library and bridge declarations', () => {
    const files = new Map([
      ['runtime/hui.css', ':root { color-scheme: lightBlue; --h-color-brand: blue; --h-unused: 4px } html.dark { --h-color-brand: skyblue }'],
      ['theme/tokens.runtime.css', ':root { --hui-radius: 4px }'],
      ['theme/tokens.hui-blue-light.scope.runtime.css', '[data-hui-theme-scope="HUI-蓝light"] { --hui-color-brand: #123; --hui-color-link: var(--hui-color-brand); }'],
      ['theme/tokens.hui-blue-dark.scope.runtime.css', '[data-hui-theme-scope="HUI-蓝dark"] { --hui-color-brand: #abc; --hui-color-link: var(--hui-color-brand); }'],
      ['runtime/theme-bridge.css', '[data-hui-runtime], [data-hui-theme-scope] { --h-color-brand: var(--hui-color-brand); }'],
    ]);
    const source = [...files.keys()].map(path => `<link rel="stylesheet" href="${path}">`).join('');
    const model = createPilotSource(source, [...files].map(([filePath, text]) => ({ filePath, text, hrefs: [filePath] })));
    const [light, dark, shared] = model.themes;
    expect(light!.tokens.map(token => token.name)).toEqual(['--hui-color-brand', '--hui-color-link']);
    expect(dark!.tokens.map(token => token.name)).toEqual(['--hui-color-brand', '--hui-color-link']);
    expect(shared!.tokens.map(token => token.name)).toEqual(['--hui-radius']);
    const brand = dark!.definitions.get('--hui-color-brand')!;
    const draft = { ...emptyDraft, tokens: { [brand.id]: '#eef' } };
    expect(resolvedTokenValue(dark!.definitions, draft.tokens, dark!.definitions.get('--hui-color-link')!)).toBe('#eef');
    for (const [filePath, text] of renderPilotStylesheets(model, draft)) {
      expect(text).toBe(filePath === brand.filePath ? files.get(filePath)!.replace('#abc', '#eef') : files.get(filePath));
    }
  });

  it('injects the runtime bridge only for the pilot preview', () => {
    const source = '<main><p>Prototype</p></main><script>window.started = true;</script>';
    const output = buildSrcdoc(source, { pagePilotRuntime: 'test' });
    expect(output).toContain('data-od-page-pilot-bridge');
    expect(output.indexOf('data-od-page-pilot-bridge')).toBeLessThan(output.indexOf('window.started = true'));
    expect(buildSrcdoc(source)).not.toContain('data-od-page-pilot-bridge');
  });

  it('maps controls, conditional overlays, and generated table rows back to constrained source edits', () => {
    vi.stubGlobal('CSS', { supports: () => true });
    const source = '<!doctype html><html><head></head><body><main>'
      + '<el-date-picker v-model="date"></el-date-picker><el-input placeholder="Name" :value="search"></el-input>'
      + '<el-table :data="records"><el-table-column label="Name" prop="name" class-name="existing">'
      + '<template slot-scope="s"><span>{{s.row.name}}</span></template></el-table-column></el-table>'
      + '<el-drawer title="Details" :visible.sync="open"><template v-if="record"><p>Explanation</p></template></el-drawer>'
      + '<template id="unmounted"><p>External template</p></template></main></body></html>';
    const model = createPilotSource(source);
    const find = (tag: string) => [...model.nodes.values()].find(node => node.tag === tag)!;
    const search = find('el-input');
    const column = find('el-table-column');
    const rows = find('table-rows');
    const details = find('p');
    expect(editableTextAttributes(find('el-date-picker'))).toEqual({ placeholder: '' });
    expect(details.conditional).toBe(true);
    expect(details.texts[0]?.value).toBe('Explanation');
    expect(find('span')).toMatchObject({ repeated: true, texts: [] });
    expect(model.nodes.size).toBe(9);
    const output = renderPilotSource(model, { ...emptyDraft, elements: {
      [search.id]: { attributes: { placeholder: 'Name / ID' } },
      [column.id]: { styles: { color: 'red', width: '100px' }, attributes: { label: 'Employee' } },
      [rows.id]: { styles: { 'background-color': 'pink' }, hidden: true },
    } });
    expect(output).toContain('placeholder="Name / ID" :value="search"');
    expect(output).toContain('label="Employee" prop="name"');
    expect(output).toContain('class-name="existing od-pilot-column-');
    expect(output).toContain('color: red !important');
    expect(output).toContain('background-color: pink !important');
    expect(output).not.toMatch(/width: 100px|display: none|data-od-page-pilot=/);
    const reopened = createPilotSource(output);
    const reopenedColumn = [...reopened.nodes.values()].find(node => node.tag === 'el-table-column')!;
    expect(reopenedColumn.projection).toMatchObject({ anchor: column.projection?.anchor, columnClass: column.projection?.columnClass });
    const updated = renderPilotSource(reopened, { ...emptyDraft, elements: { [reopenedColumn.id]: { styles: { color: 'blue' } } } });
    expect(updated.match(/data-od-pilot-table-style/g)).toHaveLength(1);
    expect(updated).toContain('color: blue !important');
    expect(updated).not.toContain('color: red !important');
    expect(updated).toContain('background-color: pink !important');
  });

  it('opens a variable under the effective theme or the shared theme that owns its definition', () => {
    const { themes } = createPilotSource(`<style>
      :root { --shared: #123 }
      [data-hui-theme-scope="HUI-蓝light"] { --brand: #345 }
      [data-hui-theme-scope="HUI-蓝dark"] { --brand: #abc; --alias: var(--shared) }
    </style>`);
    expect(pilotVariableTarget(themes, '--brand', ['HUI-蓝dark', 'light'])).toMatchObject({ themeId: 'blue-dark', token: { value: '#abc' } });
    expect(pilotVariableTarget(themes, '--shared', ['HUI-蓝dark'])).toMatchObject({ themeId: 'base' });
    expect(pilotVariableTarget(themes, '--unknown', ['HUI-蓝dark'])).toBeUndefined();
  });
});
