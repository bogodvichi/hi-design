// @vitest-environment jsdom

// Selecting a folder only links it read-only. Write access is the user's
// explicit decision, so the composer must name the exact directory in a
// confirmation dialog before it spends the grant, and a declined prompt must
// leave the folder linked read-only.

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

type GrantCall = { dir: string; writable: boolean; token: string | null };

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
let grantCalls: GrantCall[];
let dialogCalls: number;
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

function applyGrant(dir: string, writable: boolean): ProjectMetadata {
  const canonical = canonicalizeDir(dir);
  const current = storedMetadata.linkedWritableDirs ?? [];
  storedMetadata = {
    ...storedMetadata,
    linkedWritableDirs: writable
      ? [...new Set([...current, canonical])]
      : current.filter((entry) => entry !== canonical),
  };
  return storedMetadata;
}

async function flushMounts() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function renderComposer(overrides: Partial<ComponentProps<typeof ChatComposer>> = {}) {
  const onShowToast = vi.fn();
  const onProjectMetadataChange = vi.fn();
  const view = render(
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
        onShowToast={onShowToast}
        {...overrides}
      />
    </I18nProvider>,
  );
  return { ...view, onShowToast, onProjectMetadataChange };
}

function openPanel() {
  fireEvent.click(screen.getByTestId('working-dir-trigger'));
}

function patchCalls() {
  return fetchMock.mock.calls.filter(
    ([url, init]) => url === '/api/projects/project-1' && init?.method === 'PATCH',
  );
}

beforeEach(() => {
  grantCalls = [];
  dialogCalls = 0;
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
      dialogCalls += 1;
      return json({ path: pickedDir });
    }
    if (url === '/api/projects/project-1' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { metadata?: ProjectMetadata };
      return projectResponse(applyPatch(body));
    }
    if (url === '/api/projects/project-1/linked-dir-access' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { dir: string; writable: boolean };
      const headers = new Headers(init?.headers);
      grantCalls.push({
        dir: body.dir,
        writable: body.writable,
        token: headers.get('x-od-desktop-import-token'),
      });
      return projectResponse(applyGrant(body.dir, body.writable));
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

describe('ChatComposer working-dir write confirmation', () => {
  it('links a picked or recent folder read-only on macOS without opening a write prompt', async () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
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
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(grantCalls).toEqual([]);
  });

  it('links the picked folder read-only and grants writes only after the Windows user confirms', async () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    renderComposer();
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    const dialog = await screen.findByTestId('working-dir-write-confirm');
    expect(dialog).toHaveTextContent(PICKED_DIR);
    // The folder is already linked (read-only) and nothing is granted yet.
    expect(patchCalls()).toHaveLength(1);
    expect(grantCalls).toEqual([]);

    fireEvent.click(screen.getByTestId('working-dir-write-confirm-allow'));

    await waitFor(() => {
      expect(grantCalls).toEqual([{ dir: PICKED_DIR, writable: true, token: null }]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    });
  });

  it('leaves the folder read-only when the user declines', async () => {
    const { onShowToast } = renderComposer();
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));
    await screen.findByTestId('working-dir-write-confirm');
    fireEvent.click(screen.getByTestId('working-dir-write-confirm-cancel'));

    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    });
    expect(grantCalls).toEqual([]);
    expect(onShowToast).not.toHaveBeenCalled();
    expect(storedMetadata.linkedDirs).toEqual([PICKED_DIR]);
    expect(storedMetadata.linkedWritableDirs).toBeUndefined();
  });

  it('confirms the linked folder behind the Windows write menu item without re-picking', async () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    storedMetadata = { kind: 'prototype', linkedDirs: [PICKED_DIR] };
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-write-allow'));

    const dialog = await screen.findByTestId('working-dir-write-confirm');
    expect(dialog).toHaveTextContent(PICKED_DIR);
    // The directory is already chosen: authorizing writes only asks.
    expect(dialogCalls).toBe(0);
    expect(patchCalls()).toHaveLength(0);
    expect(grantCalls).toEqual([]);

    fireEvent.click(screen.getByTestId('working-dir-write-confirm-allow'));
    await waitFor(() => {
      expect(grantCalls).toEqual([{ dir: PICKED_DIR, writable: true, token: null }]);
    });
  });

  it('confirms a recent folder and grants it', async () => {
    recentDirs = [RECENT_DIR];
    renderComposer();
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-recent'));
    fireEvent.click(within(screen.getByTestId('working-dir-recent-list')).getByTitle(RECENT_DIR));

    const dialog = await screen.findByTestId('working-dir-write-confirm');
    expect(dialog).toHaveTextContent(RECENT_DIR);
    expect(grantCalls).toEqual([]);

    fireEvent.click(screen.getByTestId('working-dir-write-confirm-allow'));
    await waitFor(() => {
      expect(grantCalls).toEqual([{ dir: RECENT_DIR, writable: true, token: null }]);
    });
  });

  it('does nothing when the folder dialog is cancelled', async () => {
    pickedDir = null;
    renderComposer();
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await flushMounts();
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(patchCalls()).toHaveLength(0);
    expect(grantCalls).toEqual([]);
  });

  it('does not ask again when the folder is already writable', async () => {
    storedMetadata = { kind: 'prototype', linkedDirs: [PICKED_DIR], linkedWritableDirs: [PICKED_DIR] };
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    await flushMounts();
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(grantCalls).toEqual([]);
  });

  it('never echoes write grants back in a metadata patch', async () => {
    storedMetadata = { kind: 'prototype', linkedDirs: [PICKED_DIR], linkedWritableDirs: [PICKED_DIR] };
    pickedDir = RECENT_DIR;
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    const body = JSON.parse(String(patchCalls()[0]![1]?.body ?? '{}')) as { metadata?: ProjectMetadata };
    // Grants are daemon-owned; echoing them would be rejected, and dropping
    // them from the patch is what keeps a stored grant alive.
    expect(body.metadata?.linkedWritableDirs).toBeUndefined();
    expect(body.metadata?.linkedDirs).toEqual([RECENT_DIR]);
  });

  it('does not ask again for a whitelisted folder that is not linked right now', async () => {
    // The whitelist is per directory and outlives the link, so switching away
    // from a folder and back must not re-open the confirmation.
    storedMetadata = { kind: 'prototype', linkedDirs: [], linkedWritableDirs: [PICKED_DIR] };
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    await flushMounts();
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(grantCalls).toEqual([]);
    expect(storedMetadata.linkedWritableDirs).toEqual([PICKED_DIR]);
  });

  it('does not ask again when the daemon spells the whitelisted path differently', async () => {
    // Grants are stored against the path the daemon resolved, which can differ
    // from what the picker returned; that must not read as unauthorized.
    canonicalizeDir = (dir) => (dir === PICKED_DIR ? CANONICAL_PICKED_DIR : dir);
    storedMetadata = {
      kind: 'prototype',
      linkedDirs: [],
      linkedWritableDirs: [CANONICAL_PICKED_DIR],
    };
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    await flushMounts();
    expect(storedMetadata.linkedDirs).toEqual([CANONICAL_PICKED_DIR]);
    expect(screen.queryByTestId('working-dir-write-confirm')).toBeNull();
    expect(grantCalls).toEqual([]);
  });

  it('still asks when a different directory is whitelisted', async () => {
    canonicalizeDir = (dir) => (dir === PICKED_DIR ? CANONICAL_PICKED_DIR : dir);
    storedMetadata = { kind: 'prototype', linkedDirs: [], linkedWritableDirs: [RECENT_DIR] };
    renderComposer({ projectMetadata: storedMetadata });
    await flushMounts();

    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    const dialog = await screen.findByTestId('working-dir-write-confirm');
    expect(dialog).toHaveTextContent(PICKED_DIR);
    expect(grantCalls).toEqual([]);
  });
});
