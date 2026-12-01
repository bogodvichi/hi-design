import { expect, it } from 'vitest';
import { instrumentPagePilotVue } from '../src/routes/project/page-pilot-vue.js';

it('maps PascalCase HUI controls to their original Vue tags and text offsets', () => {
  const source = '<template><main><HButton type="primary">Add</HButton><HInput placeholder="Search" /></main></template>';
  const result = instrumentPagePilotVue('source/src/Station.vue', source)!;
  const [main, button, input] = result.component.nodes;
  expect(result.component.nodes.map(node => node.tag)).toEqual(['main', 'h-button', 'h-input']);
  expect(button?.parentId).toBe(main?.id);
  expect(input?.parentId).toBe(main?.id);
  const text = button!.texts[0]!;
  expect(source.slice(text.range.startOffset, text.range.endOffset)).toBe('Add');
  expect(result.instrumented).toContain(`<HButton data-od-page-pilot="${button!.id}" type="primary">`);
  expect(result.instrumented).toContain(`<HInput data-od-page-pilot="${input!.id}" placeholder="Search" />`);
});
