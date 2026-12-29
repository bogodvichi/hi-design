// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { takeHomePromptHandoff } from '../../src/components/home-hero/plugin-authoring';
import { navigate } from '../../src/router';
import { SquareView } from '../../src/components/SquareView';
import { ToastProvider } from '../../src/components/ToastProvider';
import {
  readRecentlyOpenedProjects,
} from '../../src/lib/recently-opened-projects';
import { getSharedSpaceMemberId } from '../../src/utils/deterministicId';
import type { Project } from '../../src/types';

const AUTH_SESSION_KEY = 'open-design:auth-session';

const REMIXED_PROJECT: Project = {
  id: 'square-remixed-project',
  name: 'Square remixed deck',
  skillId: null,
  designSystemId: null,
  createdAt: 1778244000000,
  updatedAt: 1778244000000,
  metadata: { kind: 'prototype' },
};

vi.mock('../../src/state/projects', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/projects')>(
    '../../src/state/projects',
  );
  return {
    ...actual,
    getProject: vi.fn(async () => ({
      ...REMIXED_PROJECT,
      coverDigest: 'cover-digest',
    })),
  };
});

vi.mock('../../src/router', async () => {
  const actual = await vi.importActual<typeof import('../../src/router')>(
    '../../src/router',
  );
  return {
    ...actual,
    navigate: vi.fn(),
  };
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installDaemonStub(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const pathname = new URL(String(input), 'http://daemon.local').pathname;
    if (pathname === '/api/marketplaces/hdw-community/plugins/square-deck/remix') {
      return jsonResponse({
        ok: true, conversationId: 'square-remixed-conversation',
        project: { ...REMIXED_PROJECT, metadata: { kind: 'prototype', entryFile: 'dist/board.html' } },
        pluginId: null, message: 'Created a project from Square deck.',
      });
    }
    if (pathname === '/api/workspace/directory') {
      return jsonResponse({
        items: [{
          workspaceId: 'shared-space',
          workspaceMemberId: 'directory-member-id',
          workspaceType: 'personal',
          isDefaultTeam: true,
        }],
        activeWorkspaceId: 'shared-space',
      });
    }
    if (pathname === '/api/marketplaces/hdw-community/plugins') {
      return jsonResponse({
        plugins: [{
          name: 'square-deck',
          title: 'Square deck',
          prompt: 'Legacy SKILL.md body',
          version: '1.0.0',
          publisher: {
            id: 'alice',
            displayName: 'Project Author',
            avatarUrl: '/api/hdw/api/community/avatar/alice-avatar',
          },
          previewUserCount: 120,
          actionCount: 7,
        }],
      });
    }
    return jsonResponse({});
  }));
}

describe('SquareView remix recents', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({
      version: 1,
      username: 'square-tester',
      loginAt: Date.now(),
    }));
    vi.clearAllMocks();
    installDaemonStub();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['card', 'preview'])('hands the selected template to Home from the %s without its legacy prompt', async origin => {
    render(<I18nProvider initial="en"><SquareView /></I18nProvider>);
    const title = await screen.findByText('Square deck');
    if (origin === 'preview') {
      fireEvent.click(title.closest('button')!);
      fireEvent.click(await screen.findByLabelText('More ways to Remix'));
      fireEvent.click(await screen.findByRole('menuitem', { name: /Reference/ }));
    } else {
      fireEvent.click(screen.getByLabelText('Reference'));
    }
    expect(navigate).toHaveBeenCalledWith({ kind: 'home', view: 'home' });
    const handoff = takeHomePromptHandoff();
    expect(handoff).toMatchObject({
      source: 'community-reference', reference: { name: 'square-deck', version: '1.0.0', title: 'Square deck' },
    });
    expect(handoff).not.toHaveProperty('prompt');
  });

  it('shows the publisher initial after an avatar fails, even with the shared image display rule', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/home/recent-projects.css', 'utf8');
    document.head.appendChild(style);
    try {
      const { container } = render(<I18nProvider initial="en"><SquareView /></I18nProvider>);
      await screen.findByText('Square deck');
      const image = container.querySelector<HTMLImageElement>('.recent-projects__card-owner-avatar img')!;
      expect(getComputedStyle(image).display).toBe('block');
      fireEvent.error(image);
      expect(getComputedStyle(image).display).toBe('none');
      expect(image.parentElement?.textContent).toBe('P');
      fireEvent.load(image);
      expect(getComputedStyle(image).display).toBe('block');
    } finally {
      style.remove();
    }
  });

  it('waits for workspace resolution before showing community tools in cloud order', async () => {
    let resolveDirectory!: (response: Response) => void;
    const directory = new Promise<Response>((resolve) => { resolveDirectory = resolve; });
    let resolveTools!: (response: Response) => void;
    const tools = new Promise<Response>((resolve) => { resolveTools = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/workspace/directory') return directory;
      if (pathname === '/api/workspace/tool/cloud') return tools;
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(<I18nProvider><SquareView tab="tool" /></I18nProvider>);
    await act(async () => {});
    expect(screen.queryByText('HiMind')).toBeNull();
    expect(screen.queryByText('AI用研工作台')).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();

    await act(async () => {
      resolveDirectory(jsonResponse({
        items: [{ workspaceId: 'shared-space', workspaceMemberId: 'member', workspaceType: 'team',
          isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' }],
        activeWorkspaceId: 'shared-space',
      }));
    });
    expect(screen.queryByText('HiMind')).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/tool/cloud?scope=public', expect.objectContaining({
      headers: {
        'x-od-workspace-id': 'shared-space',
        'x-od-workspace-member-id': 'member',
        'x-od-workspace-type': 'team',
      },
    }));

    await act(async () => {
      resolveTools(jsonResponse({ tools: [{
        resourceId: 'research', ownerMemberId: '', url: 'https://drw.hikvision.com/',
        name: 'AI用研工作台', label: 'AI用研工作台', description: '', createdAt: '', updatedAt: '',
      }] }));
    });
    expect(Array.from(container.querySelectorAll('article strong')).map((node) => node.textContent))
      .toEqual(['AI用研工作台', 'HiMind']);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each(['empty', 'unauthorized', 'offline'])('shows official tools when the workspace directory is %s', async (result) => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (result === 'offline') throw new Error('offline');
      if (result === 'unauthorized') return new Response(null, { status: 401 });
      return jsonResponse({ items: [] });
    }));

    render(<I18nProvider><SquareView tab="tool" /></I18nProvider>);

    expect(await screen.findByText('HiMind')).toBeTruthy();
    expect(screen.getByText('AI用研工作台')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('uses the shared community search box to filter project cards', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'shared-space',
            workspaceMemberId: 'directory-member-id',
            workspaceType: 'personal',
            isDefaultTeam: true,
          }],
          activeWorkspaceId: 'shared-space',
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins') {
        return jsonResponse({
          plugins: [
            {
              name: 'square-deck',
              title: 'Square deck',
              description: 'Presentation',
              version: '1.0.0',
              publisher: {
                id: 'alice',
                displayName: 'Project Author',
                avatarUrl: '/api/hdw/api/community/avatar/alice-avatar',
              },
              previewUserCount: 120,
              actionCount: 7,
            },
            { name: 'data-dashboard', title: 'Data dashboard', description: 'Analytics board', version: '1.0.0' },
          ],
        });
      }
      return jsonResponse({});
    }));

    render(
      <I18nProvider initial="en">
        <SquareView />
      </I18nProvider>,
    );

    expect(await screen.findByText('Square deck')).toBeTruthy();
    expect(screen.getByText('Project Author')).toBeTruthy();
    expect(document.querySelector<HTMLImageElement>(
      '.recent-projects__card-owner-avatar img',
    )?.getAttribute('src')).toBe('/api/hdw/api/community/avatar/alice-avatar');
    expect(document.querySelector('.recent-projects__card')).toBeTruthy();
    const projectMain = document.querySelector('.recent-projects__card-main');
    expect(projectMain).toBeTruthy();
    expect(projectMain?.hasAttribute('title')).toBe(false);
    expect(document.querySelector('.recent-projects__card-thumb')).toBeTruthy();
    expect(document.querySelector('.recent-projects__card-meta')).toBeTruthy();
    expect(screen.queryByText('Presentation')).toBeNull();
    expect(screen.getByLabelText('Preview users 120, Reuses 7')).toBeTruthy();
    expect(screen.getByText('Data dashboard')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'dashboard' } });
    await waitFor(() => expect(screen.queryByText('Square deck')).toBeNull());
    expect(screen.getByText('Data dashboard')).toBeTruthy();
  });

  it('requests a community preview once and shows the error state instead of looping on loading', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'shared-space',
            workspaceMemberId: 'directory-member-id',
            workspaceType: 'personal',
            isDefaultTeam: true,
          }],
          activeWorkspaceId: 'shared-space',
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins') {
        return jsonResponse({
          plugins: [{
            name: 'square-deck',
            title: 'Square deck',
            version: '1.0.0',
            publisher: { displayName: 'Project Author' },
          }],
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins/square-deck/preview') {
        return new Response(JSON.stringify({ error: 'archive extraction failed' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="en">
        <SquareView />
      </I18nProvider>,
    );

    const cardTitle = await screen.findByText('Square deck');
    const cardButton = cardTitle.closest('button');
    expect(cardButton).toBeTruthy();
    fireEvent.click(cardButton!);

    expect(document.querySelector('.ds-modal-backdrop--compact')).not.toBeNull();
    expect(document.querySelector('.ds-modal--compact')).not.toBeNull();
    expect(await screen.findByText("Couldn't load this example.")).toBeTruthy();

    await waitFor(() => {
      const previewCalls = fetchMock.mock.calls.filter(([input]) => (
        new URL(String(input), 'http://daemon.local').pathname
          === '/api/marketplaces/hdw-community/plugins/square-deck/preview'
      ));
      expect(previewCalls).toHaveLength(1);
    });
  });

  it('renders Markdown project content in the community preview', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'shared-space',
            workspaceMemberId: 'directory-member-id',
            workspaceType: 'personal',
            isDefaultTeam: true,
          }],
          activeWorkspaceId: 'shared-space',
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins') {
        return jsonResponse({
          plugins: [{
            name: 'trip-project',
            title: '霞浦国庆行程',
            version: '1.0.0',
            publisher: { displayName: 'Project Author' },
          }],
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins/trip-project/preview') {
        return new Response('# 霞浦国庆行程\n\n第一天：到达霞浦。', {
          status: 200,
          headers: {
            'content-type': 'text/markdown; charset=utf-8',
            'x-open-design-preview-file': encodeURIComponent('霞浦国庆行程.md'),
          },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <SquareView />
      </I18nProvider>,
    );

    const cardTitle = await screen.findByText('霞浦国庆行程');
    fireEvent.click(cardTitle.closest('button')!);

    expect(await screen.findByRole('heading', { name: '霞浦国庆行程' })).toBeTruthy();
    expect(screen.getByText('第一天：到达霞浦。')).toBeTruthy();
    expect(screen.getByText('霞浦国庆行程.md')).toBeTruthy();
  });

  it('renders PDF document-preview content in the community preview', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'shared-space',
            workspaceMemberId: 'directory-member-id',
            workspaceType: 'personal',
            isDefaultTeam: true,
          }],
          activeWorkspaceId: 'shared-space',
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins') {
        return jsonResponse({
          plugins: [{
            name: 'pdf-project',
            title: 'PDF project',
            version: '1.0.0',
            publisher: { displayName: 'Project Author' },
          }],
        });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins/pdf-project/preview') {
        return new Response(JSON.stringify({
          kind: 'pdf',
          title: 'report.pdf',
          sections: [{
            title: 'PDF',
            lines: ['行程 PDF 正文第一行', '行程 PDF 正文第二行'],
          }],
        }), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'x-open-design-preview-file': encodeURIComponent('report.pdf'),
          },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <SquareView />
      </I18nProvider>,
    );

    const cardTitle = await screen.findByText('PDF project');
    fireEvent.click(cardTitle.closest('button')!);

    expect(await screen.findByText('report.pdf')).toBeTruthy();
    expect(screen.getByText('行程 PDF 正文第一行')).toBeTruthy();
    expect(screen.getByText('行程 PDF 正文第二行')).toBeTruthy();
  });

  it.each(['text/plain', 'image/png', 'image/svg+xml'])('renders community file previews as %s', async (contentType) => {
    const image = contentType.startsWith('image/');
    const fileName = image ? 'design.png' : 'notes.txt';
    const content = '<script>literal source text</script>\n项目实际内容';
    const createObjectURL = vi.fn(() => 'blob:http://daemon.local/project-image');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://daemon.local').pathname;
      if (pathname === '/api/marketplaces/hdw-community/plugins') {
        return jsonResponse({ plugins: [{ name: 'file-project', title: 'File project', version: '1.0.0' }] });
      }
      if (pathname === '/api/marketplaces/hdw-community/plugins/file-project/preview') {
        return new Response(content, { headers: {
          'content-type': contentType,
          'x-open-design-preview-file': encodeURIComponent(fileName),
        } });
      }
      return jsonResponse({});
    }));
    const view = render(<I18nProvider initial="en"><SquareView /></I18nProvider>);
    fireEvent.click((await screen.findByText('File project')).closest('button')!);
    if (image) {
      expect((await screen.findByRole('img', { name: fileName })).getAttribute('src'))
        .toBe('blob:http://daemon.local/project-image');
      expect(createObjectURL).toHaveBeenCalledOnce();
      view.unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://daemon.local/project-image');
    } else {
      expect(await screen.findByText((_text, node) => node?.tagName === 'PRE' && node.textContent === content)).toBeTruthy();
      expect(document.querySelector('script')).toBeNull();
    }
  });

  it.each(['card', 'preview'])('opens the editable copy at its entry from the %s with the selected version', async origin => {
    render(<I18nProvider initial="en"><SquareView /></I18nProvider>);
    const title = await screen.findByText('Square deck');
    if (origin === 'preview') {
      fireEvent.click(title.closest('button')!);
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remix' }));
    } else {
      fireEvent.click(screen.getByLabelText('Remix'));
    }
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({
      kind: 'project', projectId: REMIXED_PROJECT.id, conversationId: 'square-remixed-conversation',
      fileName: 'dist/board.html',
    }));
    expect(fetch).toHaveBeenCalledWith('/api/marketplaces/hdw-community/plugins/square-deck/remix',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: '1.0.0' }) }));
  });

  it('keeps a slow remix locked until it settles and shows a stale selection without opening a task', async () => {
    render(<I18nProvider initial="en"><SquareView /></I18nProvider>);
    const button = await screen.findByLabelText('Remix');
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const original = fetch;
    const remix = vi.fn(() => pending);
    vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) =>
      String(url).endsWith('/remix') ? remix() : original(url, init));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(button);
      act(() => { vi.advanceTimersByTime(10_000); });
      fireEvent.click(button);
      expect(remix).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      finish(new Response(null, { status: 409 }));
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(/template.*refresh/i);
    expect(button).not.toBeDisabled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('records a remixed project in recently opened projects and polls its cover', async () => {
    const selfSharedSpaceMemberId = await getSharedSpaceMemberId('square-tester');

    render(
      <I18nProvider initial="en">
        <SquareView />
      </I18nProvider>,
    );

    // SquareView derives the shared-space member id asynchronously via Web Crypto.
    await new Promise((resolve) => window.setTimeout(resolve, 25));
    fireEvent.click(await screen.findByRole('button', { name: 'Remix' }));

    await waitFor(() => {
      const recents = readRecentlyOpenedProjects();
      expect(recents).toHaveLength(1);
      expect(recents[0]?.id).toBe(REMIXED_PROJECT.id);
      expect(recents[0]?.workspaceVisibility).toBe('personal');
      expect(recents[0]?.createdByWorkspaceMemberId).toBe(selfSharedSpaceMemberId);
    });

    await waitFor(() => {
      const recents = readRecentlyOpenedProjects();
      expect(recents[0]?.coverDigest).toBe('cover-digest');
    }, { timeout: 4000 });
  });

  it('creates a separate community card and shows one success toast for every project publish', async () => {
    const publications: Array<{
      name: string;
      title: string;
      version: string;
      publisher: { displayName: string };
    }> = [];
    let resolveAnalysis!: (response: Response) => void;
    const analysis = new Promise<Response>(resolve => { resolveAnalysis = resolve; });
    const analysisIds: string[] = [];
    const publishBodies: Array<Record<string, unknown>> = [];
    let pendingPublicationName: string | null = null;
    let pendingPublicationListCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://daemon.local');
      if (url.pathname === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'shared-space',
            workspaceName: 'Personal',
            workspaceMemberId: 'directory-member-id',
            workspaceType: 'personal',
            isDefaultTeam: true,
            isSharedSpace: false,
            memberStatus: 'active',
            lifecycleState: 'active',
          }],
          activeWorkspaceId: 'shared-space',
        });
      }
      if (url.pathname === '/api/folders') {
        return jsonResponse({ data: { folders: [] } });
      }
      if (url.pathname === '/api/workspaces/shared-space/projects') {
        return jsonResponse({
          projects: [{
            visibility: 'personal',
            createdByWorkspaceMemberId: 'directory-member-id',
            project: {
              id: 'webgl2-project',
              name: '自包含WebGL2主视觉',
              updatedAt: Date.now(),
              metadata: { kind: 'prototype', entryFile: 'index.html' },
            },
          }],
        });
      }
      if (url.pathname === '/api/projects/webgl2-project/files') {
        return jsonResponse({
          files: [{ name: 'index.html', path: 'index.html', kind: 'html', mtime: 1, size: 1 }],
        });
      }
      if (url.pathname === '/api/projects/webgl2-project/community-design') {
        analysisIds.push(JSON.parse(String(init?.body)).analysisId);
        return analysisIds.length === 1 ? analysis : new Promise<Response>(() => {});
      }
      if (url.pathname === '/api/projects/webgl2-project/publish-community' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        publishBodies.push(body);
        const publicationNumber = publications.length + 1;
        const publication = {
          name: `webgl2-community-entry-${publicationNumber}`,
          title: '自包含WebGL2主视觉',
          version: '0.0.0',
          publisher: { displayName: 'Project Author' },
        };
        publications.push(publication);
        pendingPublicationName = publication.name;
        pendingPublicationListCalls = 0;
        return jsonResponse({
          status: 'created',
          publicationId: publication.name,
          pluginId: `plugin-webgl2-${publicationNumber}`,
          versionId: `version-webgl2-${publicationNumber}`,
          name: publication.name,
          version: '0.0.0',
          publishedAt: String(body.publishedAt),
          url: `/api/hdw/api/community/plugins/${publication.name}`,
        });
      }
      if (url.pathname === '/api/marketplaces/hdw-community/plugins') {
        if (pendingPublicationName) pendingPublicationListCalls += 1;
        const visiblePublications = pendingPublicationName && pendingPublicationListCalls < 2
          ? publications.filter((entry) => entry.name !== pendingPublicationName)
          : publications;
        if (pendingPublicationName && pendingPublicationListCalls >= 2) {
          pendingPublicationName = null;
        }
        return jsonResponse({
          plugins: [...visiblePublications].reverse(),
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="en">
        <ToastProvider><SquareView /></ToastProvider>
      </I18nProvider>,
    );

    async function selectTemplate() {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New Publish' })); });
      await act(async () => { fireEvent.click(screen.getByRole('option', { name: /自包含WebGL2主视觉/ })); });
    }
    async function publishAndCheckCard(index: number) {
      const button = screen.getByRole('button', { name: 'Publish' });
      expect(button).not.toBeDisabled();
      vi.useFakeTimers();
      try {
        await act(async () => { fireEvent.click(button); });
        expect(screen.queryByTestId('publish-dialog')).toBeNull();
        // The first marketplace refresh omits the new entry. Drive the retry.
        await act(async () => { await vi.advanceTimersByTimeAsync(400); });
        expect(document.querySelector(`[data-plugin-name="webgl2-community-entry-${index}"]`)).toBeTruthy();
        const toasts = document.querySelectorAll('[data-toast-viewport] .od-toast');
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toHaveTextContent('Published');
      } finally {
        vi.useRealTimers();
      }
    }
    await selectTemplate();
    expect(analysisIds).toHaveLength(1);
    const field = screen.getByLabelText('Design notes');
    fireEvent.change(field, { target: { value: 'Keep the original grid' } });
    await act(async () => resolveAnalysis(jsonResponse({ designNotes: 'Generated grid' })));
    expect(field).toHaveValue('Keep the original grid');
    await publishAndCheckCard(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    await selectTemplate();
    expect(analysisIds).toHaveLength(2);
    await publishAndCheckCard(2);
    expect(document.querySelector('[data-plugin-name="webgl2-community-entry-1"]')).toBeTruthy();
    expect(publishBodies).toHaveLength(2);
    expect(publishBodies[0]?.designNotes).toBe('Keep the original grid');
    expect(publishBodies[0]?.designAnalysisId).toBeUndefined();
    expect(publishBodies[1]?.designAnalysisId).toBe(analysisIds[1]);
    expect(publishBodies[1]?.designNotes).toBeUndefined();
    expect(publishBodies[0]?.publishAttemptId).toEqual(expect.any(String));
    expect(publishBodies[1]?.publishAttemptId).toEqual(expect.any(String));
    expect(publishBodies[1]?.publishAttemptId).not.toBe(publishBodies[0]?.publishAttemptId);
    expect(publishBodies[0]?.publishedAt).toEqual(expect.any(String));
  });
});
