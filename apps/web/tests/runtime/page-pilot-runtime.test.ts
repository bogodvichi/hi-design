import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import type { PilotRuntimeCommand } from '../../src/page-edit-pilot/protocol';
import { buildPagePilotRuntimeBridge } from '../../src/runtime/page-pilot-runtime';

it('reports live layers when the canvas receives no animation frames', async () => {
  const revision = 'test-preview';
  const dom = new JSDOM(
    `<!doctype html>${buildPagePilotRuntimeBridge(revision)}<main data-od-page-pilot="main">Preview</main>`,
    {
      runScripts: 'dangerously',
      beforeParse(window) {
        window.requestAnimationFrame = () => 1;
        window.cancelAnimationFrame = vi.fn();
        window.postMessage = vi.fn();
      },
    },
  );
  const { window } = dom;
  const init: PilotRuntimeCommand = {
    type: 'init',
    config: {
      accent: '',
      tokens: {},
      nodes: {
        main: {
          tag: 'main', label: 'Preview', style: '', texts: [], attributes: {},
          repeated: false, protected: false, sortable: false,
          boundStyle: false, variant: false, size: false, parentId: null,
        },
      },
    },
  };
  try {
    window.dispatchEvent(new window.MessageEvent('message', {
      source: window.parent,
      data: { ...init, channel: 'od:page-pilot', revision },
    }));
    await vi.waitFor(() => {
      expect(window.postMessage).toHaveBeenCalledWith({
        channel: 'od:page-pilot',
        revision,
        type: 'layers',
        initialId: 'main',
        items: [{ id: 'main', parentId: null, label: 'Preview' }],
      }, '*');
    });
  } finally {
    window.close();
  }
});
