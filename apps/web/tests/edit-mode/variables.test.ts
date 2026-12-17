import { describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '@open-design/contracts';
import { fileVariables, projectVariables, replaceVariable } from '../../src/edit-mode/variable-source';
import { boundVariable, displayVariableValue, resolveVariableSources, variableFiles, variableGraph } from '../../src/edit-mode/variables';

describe('manual edit variable tables', () => {
  it('round-trips long gradient tokens in stylesheets and JSON without loosening limits for other values', () => {
    const stops = Array.from({ length: 21 }, (_, i) => 'rgba(10, 20, 30, .5) ' + i * 5 + '%').join(', ');
    const value = 'linear-gradient(' + stops + ')';
    const next = 'radial-gradient(' + stops + ')';
    for (const [name, text] of [
      ['theme.css', ':root{--paint:' + value + ';--large:' + stops + '}'],
      ['tokens.json', JSON.stringify({ paint: value, large: stops })],
    ] as const) {
      const rows = fileVariables(name, text);
      expect(rows).toHaveLength(1);
      expect(variableGraph(rows).invalid(rows[0]!, next)).toBe(false);
      expect(replaceVariable(text, rows[0]!, next)).toBe(text.replace(value, next));
    }
  });

  it('reads nested tokens, dimension units and the exported design-token array without interpreting code', () => {
    const source = 'theme/tokens.json';
    expect(fileVariables(source, JSON.stringify({
      colors: { primary: { $type: 'color', $value: '#105aba' } },
      space: { sm: { $value: { value: 0.5, unit: 'rem' } } },
      tokens: [{ name: '--brand', value: '#ff00cc', sourceName: 'unused' }],
      weight: 600,
    }))).toEqual([
      { source, name: 'colors.primary', value: '#105aba' },
      { source, name: 'space.sm', value: '0.5rem' },
      { source, name: '--brand', value: '#ff00cc' },
      { source, name: 'weight', value: '600' },
    ]);
    expect(fileVariables(source, '{broken')).toEqual([]);
  });

  it('prefers nearby tables, skips dependencies and limits reads to small variable files', () => {
    const entries = ['theme.css', 'src/design-tokens.json', 'src/global.css', 'src/tokens/dark.json',
      'node_modules/ui/theme.css', 'data.json', 'src/tokens.js', 'vendor/vars.css', 'large/vars.json'];
    const files = entries.map(name => ({ name, size: name.startsWith('large/') ? 1024 ** 2 : 100 } as ProjectFile));
    expect(variableFiles(files, 'src/index.html').map(file => file.name))
      .toEqual(['src/design-tokens.json', 'src/global.css', 'src/tokens/dark.json', 'theme.css']);
  });

  it('prioritizes linked files, follows nested imports once and only reads project assets', async () => {
    const sources = new Map([
      ['assets/screen.css', '@import url("./layout/bundle.css?v=1") screen; @import "https://other.test/ignore.css";'],
      ['assets/layout/bundle.css', '@import "../screen.css"; @import "../day%20mode.css#colors" layer(day);'],
      ['assets/day mode.css', ':root { --light: #fff }'],
      ['extra.css', ':root { --extra: 10px }'],
      ['ignore.css', ':root { --ignore: red }'],
      ['tokens.json', '{"gap": 4}'],
    ]);
    const files = [...sources.keys()].map(name => ({ name, size: 64 } as ProjectFile));
    const read = vi.fn(async (name: string) => sources.get(name) ?? null);
    const rows = await projectVariables(files, 'pages/index.html', '<base href="../assets/"><link rel="stylesheet" href="screen.css"><style>@import "/extra.css";</style>', read);
    expect(rows.map(item => item.name)).toEqual(['--extra', '--light', 'gap']);
    expect(read.mock.calls.map(([name]) => name)).toEqual(['assets/screen.css', 'extra.css', 'assets/layout/bundle.css', 'assets/day mode.css', 'tokens.json']);
  });

  it('uses the winning theme even for identical computed values and writes only the proven occurrence', () => {
    const css = ':root{--ink:red} [data-theme=dark]{--ink:blue} [data-theme=dark]{--ink:red}';
    const rows = fileVariables('app.css', css);
    const live = { name: '--ink', value: 'red', origin: { file: 'app.css', scope: '[data-theme="dark"]', value: 'red', index: 1, count: 2 } };
    const { initial } = resolveVariableSources(rows, [live], 'index.html', '--ink');
    expect(initial?.scope).toBe('[data-theme=dark]');
    expect(replaceVariable(css, initial!, 'orange')).toBe(css.replace('blue} [data-theme=dark]{--ink:red', 'blue} [data-theme=dark]{--ink:orange'));
    expect(replaceVariable(css.replace('blue', 'green'), initial!, 'orange')).toBeNull();
    const conflicting = resolveVariableSources(rows, [{ ...live, origin: undefined }], 'index.html', '--ink');
    expect(conflicting.initial?.source).toBeUndefined();
  });

  it('recovers active page variables from materialized project CSS, including late declarations', async () => {
    const source = 'runtime/hui.css';
    const raw = 'rgb(93.137254902%, 38.7843137255%, 41.5294117647%)';
    const text = ':root{--ink:red;' + Array.from({ length: 1550 }, (_, i) => '--v' + i + ':1;').join('')
      + '}:root{--ink:' + raw + ';--late:blue}';
    const html = '<style data-od-inline-asset="./runtime/hui.css">' + text + '</style>';
    const files = [source, 'theme.css'].map(name => ({ name, size: text.length } as ProjectFile));
    const rows = await projectVariables(files, 'index.html', html, async file => file === source ? text : ':root{--ink:' + raw + '}');
    expect(fileVariables('index.html', html)).toHaveLength(0);
    const live = [{ name: '--ink', value: raw, origin: 'missing' as const }, { name: '--late', value: 'blue' }];
    const { graph, initial } = resolveVariableSources(rows, live, 'index.html', '--ink');
    expect(graph.active.get('--ink')).toBe(initial);
    expect(graph.active.get('--late')?.source).toBe(source);
    expect(initial).toMatchObject({ source, occurrence: 1, value: raw, ambiguous: false });
    expect(replaceVariable(text, initial!, '#fff')).toBe(text.replace(raw, '#fff'));
    const more = rows.map(item => ({ ...item, linked: true }));
    expect(resolveVariableSources(more, live, 'index.html', '--ink').initial?.ambiguous).toBe(true);
  });

  it('handles properties collapsed into one CSSOM rule and rejects indistinguishable occurrences', () => {
    const css = '@media(prefers-color-scheme:dark){:root{--ink:red;--ink:blue}}';
    const origin = { file: 'screen.css', scope: '@media (prefers-color-scheme: dark) · :root', value: 'blue', index: 0, count: 1 };
    const locate = (text: string) => resolveVariableSources(fileVariables('screen.css', text),
      [{ name: '--ink', value: 'blue', origin }], 'index.html', '--ink').initial!;
    expect(replaceVariable(css, locate(css), 'green')).toBe(css.replace('blue', 'green'));
    expect(locate(css.replace('red', 'blue'))).toMatchObject({ ambiguous: true });
    expect(locate(css.replace('blue', 'green'))).toMatchObject({ origin: 'mismatch' });
  });

  it('keeps unreadable rules read-only and traces aliases through the active theme', () => {
    const rows = fileVariables('theme.css', ':root{--brand:var(--ink);--ink:red}.dark{--ink:blue}');
    const active = (scope: string, value: string) => ({ file: 'theme.css', scope, value, index: 0, count: 1 });
    const { graph, initial } = resolveVariableSources(rows, [
      { name: '--brand', value: 'blue', origin: active(':root', 'var(--ink)') },
      { name: '--ink', value: 'blue', origin: active('.dark', 'blue') },
    ], 'index.html', '--brand');
    expect(graph.trace(initial!).path.map(item => item.scope)).toEqual([':root', '.dark']);
    expect(graph.trace(initial!).resolved).toBe('blue');
    for (const origin of ['missing', 'runtime', 'mismatch'] as const) {
      const unresolved = resolveVariableSources(rows, [{ name: '--ink', value: 'blue', origin }], 'index.html', '--ink');
      expect(unresolved.initial?.source).toBeUndefined();
      expect(unresolved.initial?.origin).toBe(origin);
    }
  });

  it('compacts percentage RGB for display without changing the source or other expressions', () => {
    const color = 'rgb(93.137254902%, 38.7843137255%, 41.5294117647%)';
    expect(displayVariableValue(color)).toBe('#EE636A');
    expect(displayVariableValue('rgb(100% 50% 0% / 40%)')).toBe('rgba(255, 128, 0, 0.4)');
    expect(displayVariableValue('rgba(0%, 0%, 0%, 0.25)')).toBe('rgba(0, 0, 0, 0.25)');
    expect(displayVariableValue('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)');
    expect(displayVariableValue('var(--brand)')).toBe('var(--brand)');
    expect(displayVariableValue('1px solid ' + color)).toBe('1px solid ' + color);
    const css = ':root{--tone:' + color + '}';
    const [item] = fileVariables('palette.css', css);
    expect(item!.value).toBe(color);
    expect(replaceVariable(css, item!, 'red')).toBe(':root{--tone:red}');
  });

  it('preserves case and distinguishes references from fixed values and expressions', () => {
    expect(boundVariable('var(--Brand, #fff)')).toBe('--Brand');
    expect(boundVariable('var(--brand)')).toBe('--brand');
    expect(boundVariable('#fff')).toBeUndefined();
    expect(boundVariable('calc(var(--brand) + 1px)')).toBeUndefined();
  });

  it('preserves scoped aliases and writes exactly one declaration in CSS or an inline style', () => {
    const styles = ':root { --base: #fff; --primary: var(--base); --brand: var(--primary) !important; } .dark { --brand: #888 }';
    for (const [source, text] of [['theme.css', styles], ['index.html', '<style>' + styles + '</style><b>--brand</b>']] as const) {
      const items = fileVariables(source, text);
      const graph = variableGraph(items);
      expect(graph.tables.size).toBe(2);
      const brand = items[2]!;
      expect(graph.trace(brand)).toMatchObject({ resolved: '#fff', cycle: false });
      expect(graph.trace(brand).path.map(item => item.name)).toEqual(['--brand', '--primary', '--base']);
      expect(graph.invalid(items[0]!, 'var(--brand)')).toBe(true);
      expect(graph.invalid(brand, 'var(--unknown)')).toBe(true);
      expect(graph.invalid(brand, 'var(--base)')).toBe(false);
      expect(replaceVariable(text, brand, 'var(--base)')).toBe(text.replace('var(--primary)', 'var(--base)'));
      expect(replaceVariable(text, brand, 'red; color: blue')).toBeNull();
      expect(replaceVariable(text.replace('var(--primary)', 'red'), brand, '#222')).toBeNull();
    }
  });

  it('offers cross-file CSS references using the same scopes and precedence as the saved chain', () => {
    const local = fileVariables('theme.css', '.card{--ink:var(--accent);--local:blue}');
    const palette = fileVariables('colors.css', ':root{--base:red;--local:black}.card{--accent:var(--base);--loop:var(--ink)}.other{--hidden:red}');
    const inline = fileVariables('index.html', '<style>:root{--page:teal}</style>');
    const graph = variableGraph([...local, ...palette, ...inline, { name: '--live', value: 'green' },
      ...fileVariables('tokens.json', '{"other":"purple"}')]);
    const ink = local[0]!;
    const groups = graph.referenceGroups(ink);
    expect(groups.get('theme.css · .card')).toEqual(['--local']);
    expect(groups.get('colors.css · .card')).toContain('--accent');
    expect(groups.get('colors.css · :root')).toEqual(['--base']);
    expect(groups.get('index.html · :root')).toEqual(['--page']);
    expect(groups.get('')).toEqual(['--live']);
    expect(groups.has('colors.css · .other')).toBe(false);
    expect(groups.has('tokens.json')).toBe(false);
    expect(graph.trace(ink).resolved).toBe('red');
    expect(graph.trace({ ...ink, value: 'var(--local)' }).resolved).toBe('blue');
    expect(graph.invalid(ink, 'var(--page)')).toBe(false);
    expect(graph.invalid(ink, 'var(--loop)')).toBe(true);
  });

  it('resolves unique JSON token paths across files and refuses ambiguous or cyclic aliases', () => {
    const [brand] = fileVariables('theme.json', '{"brand":"{palette.blue}"}');
    const graph = variableGraph([brand!, ...fileVariables('colors.json', '{"palette":{"blue":"{base}"},"shared":"red"}'),
      ...fileVariables('tokens.json', '{"base":"#134","loop":"{brand}","shared":"blue"}'),
      ...fileVariables('global.css', ':root{--css:red}')]);
    const groups = graph.referenceGroups(brand!);
    expect(groups.get('colors.json')).toEqual(['palette.blue']);
    expect(groups.has('global.css · :root')).toBe(false);
    expect(graph.trace(brand!).resolved).toBe('#134');
    expect(graph.invalid(brand!, '{palette.blue}')).toBe(false);
    expect(graph.invalid(brand!, '{loop}')).toBe(true);
    expect(graph.invalid(brand!, '{shared}')).toBe(true);
  });

  it('keeps duplicate source declarations read-only and handles recursive references', () => {
    const text = ':root{--a:red; --a:var(--b); --b:var(--a)}';
    const items = fileVariables('theme.css', text);
    expect(items[0]?.ambiguous).toBe(true);
    expect(replaceVariable(text, items[0]!, 'green')).toBeNull();
    expect(variableGraph(items).trace(items[1]!).cycle).toBe(true);
  });

  it('edits nested JSON references, numeric tokens, and dimensions without reformatting the file', () => {
    const text = '{ "brand": {"$value":"{palette.blue}"}, "palette": {"blue":"#134"}, "weight":400, "gap":{"value": 8, "unit":"px"} }';
    const items = fileVariables('tokens.json', text);
    expect(variableGraph(items).trace(items[0]!).resolved).toBe('#134');
    expect(variableGraph(items).invalid(items[1]!, '{brand}')).toBe(true);
    expect(replaceVariable(text, items[0]!, '#fff')).toBe(text.replace('{palette.blue}', '#fff'));
    expect(replaceVariable(text, items[2]!, '600')).toBe(text.replace('400', '600'));
    expect(replaceVariable(text, items[3]!, '12px')).toBe(text.replace('8,', '12,'));
    expect(replaceVariable(text, items[3]!, '1.5rem')).toBe(text.replace('8,', '1.5,').replace('px', 'rem'));
  });
});
