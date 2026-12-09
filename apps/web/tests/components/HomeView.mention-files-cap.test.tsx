// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { McpServerConfig, SkillSummary } from '@open-design/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/components/home-hero/PlaceholderCarousel', () => ({
  PlaceholderCarousel: () => null,
}));
vi.mock('../../src/components/AppWashKineticGrid', () => ({
  AppWashKineticGrid: () => null,
}));

import { HomeView } from '../../src/components/HomeView';
import { setHomeHeroPrompt } from '../helpers/home-hero-lexical';

const designSkill: SkillSummary = {
  id: 'design-review',
  name: 'Design Review',
  description: 'Review design files.',
  triggers: ['design'],
  mode: 'prototype',
  previewType: 'html',
  designSystemRequired: false,
  defaultFor: [],
  upstream: null,
  hasBody: false,
  examplePrompt: 'Review this design.',
  aggregatesExamples: false,
};

const designServer: McpServerConfig = {
  id: 'design-library',
  label: 'Design Library',
  transport: 'stdio',
  enabled: true,
  command: 'design-library',
};

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

function stubContextFetch() {
  const fetchMock = vi.fn<typeof fetch>(async (url) => {
    if (typeof url === 'string' && url === '/api/plugins') {
      return new Response(JSON.stringify({ plugins: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (typeof url === 'string' && url === '/api/mcp/servers') {
      return new Response(JSON.stringify({ servers: [designServer], templates: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function renderHomeWithPastedDesignFiles() {
  stubContextFetch();
  const files = Array.from(
    { length: 7 },
    (_, index) => new File(['x'], `design-${index + 1}.png`, { type: 'image/png' }),
  );
  const onSubmit = vi.fn();
  render(
    <HomeView
      projects={[]}
      skills={[designSkill]}
      onSubmit={onSubmit}
      onOpenProject={() => undefined}
      onViewAllProjects={() => undefined}
    />,
  );

  fireEvent.paste(await screen.findByTestId('home-hero-input'), {
    clipboardData: {
      files,
      items: files.map((file) => ({ kind: 'file', getAsFile: () => file })),
    },
  });

  const attachments = within(await screen.findByTestId('home-hero-outside-contexts'));
  return { files, onSubmit, attachments };
}

describe('HomeView staged design files and mentions', () => {
  it('keeps and submits every attachment when more than six design files are pasted', async () => {
    const { files, onSubmit, attachments } = await renderHomeWithPastedDesignFiles();

    expect(attachments.getAllByRole('button', { name: /^Remove design-.*\.png$/ })).toHaveLength(files.length);
    for (const file of files) {
      expect(attachments.getByRole('button', { name: `Remove ${file.name}` })).toBeInTheDocument();
    }

    setHomeHeroPrompt('Review these design files');
    await settle();
    fireEvent.click(screen.getByTestId('home-hero-submit'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Review these design files',
      attachments: files,
    }));
  });

  it('counts and shows only Skills and MCP in All when staged filenames also match', async () => {
    await renderHomeWithPastedDesignFiles();

    setHomeHeroPrompt('@design');
    await settle();
    const picker = within(await screen.findByRole('listbox', { name: 'Context search results' }));
    expect(await picker.findByRole('tab', { name: /^All\s*2$/, selected: true })).toBeInTheDocument();

    expect(picker.getAllByRole('option')).toHaveLength(2);
    expect(picker.getByRole('option', { name: /Design Review/ })).toBeInTheDocument();
    expect(picker.getByRole('option', { name: /Design Library/ })).toBeInTheDocument();
    expect(picker.queryByRole('tab', { name: /design files/i })).not.toBeInTheDocument();
  });
});
