// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatComposer } from '../../src/components/ChatComposer';
import { I18nProvider } from '../../src/i18n';
import type { Locale } from '../../src/i18n/types';
import type { ProjectMetadata } from '@open-design/contracts';

const PICKED_DIR = '/Users/me/outside';
// What the daemon resolves the picked folder to (a symlinked `/tmp`, a case
// difference on Windows, …). Grants are stored against this spelling.
const CANONICAL_PICKED_DIR = '/private/Users/me/outside';
const RECENT_DIR = '/Users/me/recent-dir';

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
let pickedDir: string | null;
let storedMetadata: ProjectMetadata;
let recentDirs: string[];
let canonicalizeDir: (dir: string) => string;

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function projectResponse(metadata: ProjectMetadata) {
  return json({
    project: {
      id: 'project-1',
      name: 'Project',
      skillId: null,
      designSystemId: null,
      createdAt: 1,
      updatedAt: 2,
      metadata,
    },
  });
}

// Mirrors the daemon: a PATCH replaces (and canonicalizes) `linkedDirs` but
// never touches the whitelist, which is per directory and outlives the link.
function applyPatch(body: { metadata?: ProjectMetadata }): ProjectMetadata {
  const next: ProjectMetadata = body.metadata ?? { kind: 'prototype' };
  const grants = storedMetadata.linkedWritableDirs ?? [];
  storedMetadata = {
    ...next,
    linkedDirs: Array.from(new Set((next.linkedDirs ?? []).map(canonicalizeDir))),
    ...(grants.length > 0 ? { linkedWritableDirs: grants } : {}),
  };
  return storedMetadata;
}

function renderComposer(overrides: Partial<ComponentProps<typeof ChatComposer>> = {}) {
  const onProjectMetadataChange = vi.fn();
  render(
    <I18nProvider initial={'en' as Locale}>
      <ChatComposer
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        projectMetadata={{ kind: 'prototype', linkedDirs: [] }}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        onOpenMcpSettings={vi.fn()}
        onProjectMetadataChange={onProjectMetadataChange}
        {...overrides}
      />
    </I18nProvider>,
  );
  return { onProjectMetadataChange };
}

function openPanel() {
  fireEvent.click(screen.getByTestId('working-dir-trigger'));
}

function patchCalls() {
  return fetchMock.mock.calls.filter(
    ([url, init]) => url === '/api/projects/project-1' && init?.method === 'PATCH',
  );
}

function accessCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/projects/project-1/linked-dir-access');
}

beforeEach(() => {
  pickedDir = PICKED_DIR;
  recentDirs = [];
  storedMetadata = { kind: 'prototype', linkedDirs: [] };
  canonicalizeDir = (dir) => dir;
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url === '/api/mcp/servers') return json({ servers: [], templates: [] });
    if (url === '/api/plugins') return json({ plugins: [] });
    if (url === '/api/skills') return json({ skills: [] });
    if (url === '/api/projects') return json({ projects: [] });
    if (url === '/api/recent-dirs') return json({ dirs: recentDirs });
    if (url === '/api/dir-exists') return json({ exists: true });
    if (url === '/api/app-config') return json({});
    if (url === '/api/dialog/open-folder') {
      return json({ path: pickedDir });
    }
    if (url === '/api/projects/project-1' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { metadata?: ProjectMetadata };
      return projectResponse(applyPatch(body));
    }
    return json([]);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cleanup();
});

describe('ChatComposer linked folders', () => {
  it.each(['MacIntel', 'Win32', 'Linux x86_64'])('links picked and recent folders without prompting for writes on %s', async (platform) => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
    recentDirs = [RECENT_DIR];
    const { onProjectMetadataChange } = renderComposer();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));
    await waitFor(() => expect(onProjectMetadataChange).toHaveBeenCalledTimes(1));
    expect(storedMetadata.linkedDirs).toEqual([PICKED_DIR]);
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-recent'));
    fireEvent.click(within(screen.getByTestId('working-dir-recent-list')).getByTitle(RECENT_DIR));
    await waitFor(() => expect(onProjectMetadataChange).toHaveBeenCalledTimes(2));
    expect(storedMetadata.linkedDirs).toEqual([RECENT_DIR]);
    expect(storedMetadata.linkedWritableDirs).toBeUndefined();
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(accessCalls()).toHaveLength(0);
  });

  it('does nothing when the folder dialog is cancelled', async () => {
    pickedDir = null;
    renderComposer();

    openPanel();
    await act(async () => {
      fireEvent.click(screen.getByTestId('working-dir-pick'));
    });

    expect(fetchMock.mock.calls.some(([url]) => url === '/api/dialog/open-folder')).toBe(true);
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(patchCalls()).toHaveLength(0);
    expect(accessCalls()).toHaveLength(0);
  });

  it('never echoes write grants back in a metadata patch', async () => {
    storedMetadata = { kind: 'prototype', linkedDirs: [PICKED_DIR], linkedWritableDirs: [PICKED_DIR] };
    pickedDir = RECENT_DIR;
    const { onProjectMetadataChange } = renderComposer({ projectMetadata: storedMetadata });

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(onProjectMetadataChange).toHaveBeenCalledTimes(1));
    expect(patchCalls()).toHaveLength(1);
    const body = JSON.parse(String(patchCalls()[0]![1]?.body ?? '{}')) as { metadata?: ProjectMetadata };
    // Grants are daemon-owned; echoing them would be rejected, and dropping
    // them from the patch is what keeps a stored grant alive.
    expect(body.metadata?.linkedWritableDirs).toBeUndefined();
    expect(body.metadata?.linkedDirs).toEqual([RECENT_DIR]);
    expect(storedMetadata.linkedWritableDirs).toEqual([PICKED_DIR]);
  });

  it('keeps the existing grant when linking an alias of a writable folder', async () => {
    canonicalizeDir = (dir) => (dir === PICKED_DIR ? CANONICAL_PICKED_DIR : dir);
    storedMetadata = {
      kind: 'prototype',
      linkedDirs: [],
      linkedWritableDirs: [CANONICAL_PICKED_DIR],
    };
    const { onProjectMetadataChange } = renderComposer({ projectMetadata: storedMetadata });

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(onProjectMetadataChange).toHaveBeenCalledTimes(1));
    expect(storedMetadata.linkedDirs).toEqual([CANONICAL_PICKED_DIR]);
    expect(storedMetadata.linkedWritableDirs).toEqual([CANONICAL_PICKED_DIR]);
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(accessCalls()).toHaveLength(0);
  });
});
