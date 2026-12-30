// @vitest-environment jsdom

import { pickHomeTemplate } from '../helpers/home-intent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../../src/components/home-hero/PlaceholderCarousel', () => ({
  PlaceholderCarousel: () => null,
}));

import { HomeView } from '../../src/components/HomeView';
import { I18nProvider } from '../../src/i18n';

const SAMPLE_PROJECT = {
  id: 'p1',
  name: 'existing project',
  createdAt: 0,
  updatedAt: 0,
};

function stubPluginsFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
    if (typeof url === 'string' && url === '/api/plugins') {
      return new Response(JSON.stringify({ plugins: [{
        id: 'example-web-prototype', title: 'Web Prototype', version: '1.0.0',
        sourceKind: 'bundled', trust: 'bundled', source: '/tmp/web-prototype',
        fsPath: '/tmp/web-prototype', installedAt: 0, updatedAt: 0,
        manifest: { name: 'example-web-prototype', title: 'Web Prototype', version: '1.0.0',
          od: { kind: 'scenario', taskKind: 'new-generation' } },
      }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }));
}

function renderHome(projects: unknown[] = []) {
  return render(
    <I18nProvider initial="en">
      <HomeView
        projects={projects as never}
        onSubmit={() => undefined}
        onOpenProject={() => undefined}
        onViewAllProjects={() => undefined}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  window.localStorage.clear();
});

describe('Home startup after removing the prototype guide', () => {
  it.each([{ projects: [] }, { projects: [SAMPLE_PROJECT] }])(
    'only binds a template after an explicit handoff with $projects',
    async ({ projects }) => {
      stubPluginsFetch();
      renderHome(projects);

      await screen.findByTestId('home-hero-input');
      expect(window.localStorage.getItem('open-design:home-composer:chip')).toBeNull();
      await pickHomeTemplate('prototype');
      expect(window.localStorage.getItem('open-design:home-first-run-guide')).toBeNull();
    },
  );
});
