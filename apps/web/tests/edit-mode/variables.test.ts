import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '@open-design/contracts';
import { fileVariables, replaceVariable } from '../../src/edit-mode/variable-source';
import { boundVariable, variableFiles, variableGraph } from '../../src/edit-mode/variables';

describe('manual edit variable tables', () => {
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
