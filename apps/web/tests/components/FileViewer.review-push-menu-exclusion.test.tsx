// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { CollabProvider, type CollabContextValue } from '../../src/collab/collab-context';
import { FileViewer } from '../../src/components/FileViewer';
import { I18nProvider } from '../../src/i18n';
import { resetSharedCancellableGet } from '../../src/lib/shared-cancellable-get';
import type { ProjectFile } from '../../src/types';
import { workspaceContextFixture } from '../helpers/workspace-context';

const WORKSPACE_CONTEXT = workspaceContextFixture({
  workspaceId: 'ws-review-push-menu',
  workspaceMemberId: 'member-review-push-menu',
});

function collabValue(role: 'member' | 'guest' = 'member'): CollabContextValue {
  return {
    workspaceContext: { ...WORKSPACE_CONTEXT, role },
    workspaceContextLoading: false,
    projectResourceAuthority: 'workspace',
    enabled: false,
    member: null,
    present: [],
    publishedVersion: null,
    syncState: null,
    viewerOnly: false,
    writerAuthority: 'pending',
    isOwner: false,
    isEffectiveOwner: false,
    isSharedNonOwner: false,
    ownerDisplayName: null,
    ownerRole: null,
    downloadPending: false,
    reportChange: () => {},
    requestPublish: () => {},
    refreshPresence: () => {},
    checkStatusNow: () => {},
  };
}

function Wrap({ children, role = 'member' }: { children: ReactNode; role?: 'member' | 'guest' }) {
  return <I18nProvider initial="zh-CN"><CollabProvider value={collabValue(role)}>{children}</CollabProvider></I18nProvider>;
}

function pageFile(): ProjectFile {
  return {
    name: 'page.html',
    path: 'page.html',
    type: 'file',
    size: 1024,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
  };
}

function installFetchMock(projectId: string, pageSource?: string) {
  const projectUrl = `/api/projects/${encodeURIComponent(projectId)}`;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const path = url.split('?')[0];
    if (path === `${projectUrl}/files`) {
      return new Response(
        JSON.stringify({ files: [pageFile()] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (pageSource !== undefined && path === `${projectUrl}/raw/page.html`) {
      return new Response(pageSource, { headers: { 'content-type': 'text/html' } });
    }
    return new Response('', { status: 404 });
  }));
}

beforeEach(() => {
  resetSharedCancellableGet();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HTML viewer review and push menus', () => {
  it('offers only Mark and Screenshot in screen tools while keeping primary comments available', () => {
    installFetchMock('proj-screen-tools');
    render(<Wrap><FileViewer projectId="proj-screen-tools" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);
    expect(screen.getByTestId('chrome-comment-panel-toggle')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '画面工具' }));
    const submenu = screen.getByRole('menu', { name: '画面工具' });
    expect([...submenu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['标记', '截图']);
    expect(screen.queryByTestId('board-mode-toggle')).toBeNull();
  });

  it('selects the comment toolbar button while commenting and restores it on exit', () => {
    installFetchMock('proj-comment-button-state');
    render(<Wrap><FileViewer projectId="proj-comment-button-state" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);
    const button = screen.getByTestId('chrome-comment-panel-toggle');
    expect(button.textContent).toBe('');
    expect(button).toHaveAttribute('aria-label', '评论');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('data-tooltip', '关闭评论');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('data-tooltip', '打开评论');
  });

  it('keeps the agreed action order and exposes device and inline zoom controls through More', () => {
    installFetchMock('proj-toolbar-order');
    const { container } = render(<Wrap><FileViewer projectId="proj-toolbar-order" projectKind="prototype"
      file={pageFile()} liveHtml="<html><body><main>preview</main></body></html>" /></Wrap>);
    const toolbar = container.querySelector('.viewer-toolbar')!;
    const [present, ...buttons] = toolbar.querySelectorAll<HTMLButtonElement>('.viewer-toolbar-actions > button');
    expect(present).toHaveAttribute('data-testid', 'present-in-tab-button');
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['页面就地编辑', '编辑', '评论', '更多']);
    expect(toolbar.querySelector('button[aria-label="分享"]')).not.toBeNull();
    expect(toolbar.querySelector('button[aria-label*="刷新"]')).toBeNull();
    fireEvent.click(toolbar.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!);
    expect(Array.from(document.querySelectorAll('[data-action-menu-id]')).map(item => item.getAttribute('data-action-menu-id')))
      .toEqual(['review', 'pixso', 'export', 'open-with', 'present', 'browser-preview', 'device', 'screen-tools', 'versions']);
    fireEvent.click(document.querySelector('[data-action-menu-id="device"]')!);
    const devices = document.querySelector('[role="menu"][aria-label="设备预览"]')!;
    expect(devices.querySelector('[aria-label="返回"]')).toBeNull();
    fireEvent.click(Array.from(devices.querySelectorAll('button')).find(button => button.textContent === '移动端')!);
    expect(container.querySelector('.preview-viewport-mobile')).not.toBeNull();
    fireEvent.click(toolbar.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!);
    const zoom = document.querySelector<HTMLInputElement>('input[aria-label="缩放"]')!;
    fireEvent.change(zoom, { target: { value: '125%' } });
    fireEvent.blur(zoom);
    expect(zoom.value).toBe('125%');
    fireEvent.click(document.querySelector('button[aria-label="重置缩放"]')!);
    expect(zoom.value).toBe('100%');
  });

  it.each(['other', 'slide_deck'] as const)('opens in-place editing for an HTML page in a %s task without a workspace exit handler', async projectKind => {
    const projectId = `proj-in-place-edit-${projectKind}`;
    installFetchMock(projectId, '<!doctype html><html><body><main>Editable page</main></body></html>');
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    const file: ProjectFile = {
      ...pageFile(),
      artifactManifest: { version: 1, kind: 'html', title: 'Page', entry: 'page.html', renderer: 'html', exports: ['html'] },
    };
    render(<Wrap><FileViewer projectId={projectId} projectKind={projectKind} isDeck={projectKind === 'slide_deck'} file={file} /></Wrap>);
    const entry = screen.getByRole('button', { name: '页面就地编辑' });
    await waitFor(() => expect(entry).toBeEnabled());
    expect(entry.querySelector('svg path')).toBeInTheDocument();
    fireEvent.click(entry);
    expect(await screen.findByRole('region', { name: '页面就地编辑' })).toBeInTheDocument();
    expect(entry).toHaveAttribute('aria-pressed', 'true');
    expect(entry).toHaveAttribute('data-tooltip', '退出就地编辑');
    fireEvent.click(entry);
    expect(screen.queryByRole('region', { name: '页面就地编辑' })).not.toBeInTheDocument();
  });

  it('lets read-only teammates and guests view review history without initiating reviews', () => {
    const projectId = 'proj-review-readonly';
    installFetchMock(projectId);
    render(
      <Wrap>
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          liveHtml="<html><body><main>preview</main></body></html>"
          viewerOnly
        />
      </Wrap>,
    );

    expect(screen.getByTestId('page-pilot-mode-toggle')).toBeDisabled();
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!);
    const review = document.querySelector<HTMLButtonElement>('[data-action-menu-id="review"]')!;
    expect(review).not.toBeDisabled();
    fireEvent.click(review);
    const submenu = document.querySelector('[role="menu"][aria-label="评审"]')!;
    expect(submenu.textContent).toContain('历史评审');
    expect(submenu.textContent).not.toContain('发起评审');
    expect(document.querySelector('[data-action-menu-id="pixso"]')).toBeDisabled();
  });

  it.each([['member', true], ['guest', false]] as const)(
    'allows read-only team %s to open sharing with the correct operations', async (role, mayInitiate) => {
      const projectId = `proj-share-${role}`;
      installFetchMock(projectId);
      render(
        <Wrap role={role}>
          <FileViewer
            projectId={projectId}
            projectKind="prototype"
            file={pageFile()}
            liveHtml="<html><body><main>preview</main></body></html>"
            viewerOnly
          />
        </Wrap>,
      );
      fireEvent.click(await screen.findByRole('button', { hidden: true, name: '更多' }));
      expect(screen.getByRole('menuitem', { hidden: true, name: '推送到 Pixso' })).toBeDisabled();
      const share = screen.getByRole('button', { hidden: true, name: '分享' });
      expect(share).not.toBeDisabled();
      fireEvent.click(share);
      const linkTab = await screen.findByRole('tab', { hidden: true, name: '分享链接' });
      expect(screen.queryByRole('tab', { hidden: true, name: '社区' })).not.toBeInTheDocument();
      expect(Boolean(screen.queryByRole('tab', { hidden: true, name: '分享文件' }))).toBe(mayInitiate);
      fireEvent.click(linkTab);
      if (mayInitiate) {
        expect(screen.getByRole('button', { hidden: true, name: '生成链接' })).toBeInTheDocument();
      } else {
        expect(screen.queryByRole('button', { hidden: true, name: '生成链接' })).not.toBeInTheDocument();
        expect(await screen.findByText('暂无分享链接，请联系项目成员生成')).toBeInTheDocument();
      }
    },
  );

  it('keeps a team guest read-only even with a transient writable viewer snapshot', async () => {
    const projectId = 'proj-guest-stale-writer';
    installFetchMock(projectId);
    render(
      <Wrap role="guest">
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          liveHtml="<html><body><main>preview</main></body></html>"
          viewerOnly={false}
        />
      </Wrap>,
    );
    expect(screen.getByTestId('page-pilot-mode-toggle')).toBeDisabled();
    fireEvent.click(await screen.findByRole('button', { hidden: true, name: '更多' }));
    expect(screen.getByRole('menuitem', { hidden: true, name: '推送到 Pixso' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { hidden: true, name: '导出' })).toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { hidden: true, name: '评审' }));
    expect(await screen.findByRole('menuitem', { hidden: true, name: '历史评审' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { hidden: true, name: '发起评审' })).not.toBeInTheDocument();
    const share = screen.getByRole('button', { hidden: true, name: '分享' });
    fireEvent.click(share);
    expect(await screen.findByRole('tab', { hidden: true, name: '分享链接' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { hidden: true, name: '分享文件' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { hidden: true, name: '生成链接' })).not.toBeInTheDocument();
  });

  it('keeps review and export submenus mutually exclusive', async () => {
    const projectId = 'proj-review-push-menu';
    installFetchMock(projectId);

    render(
      <Wrap>
        <FileViewer
          projectId={projectId}
          projectKind="prototype"
          file={pageFile()}
          liveHtml="<html><body><main>preview</main></body></html>"
        />
      </Wrap>,
    );

    fireEvent.click(await screen.findByRole('button', { hidden: true, name: '更多' }));
    const reviewButton = screen.getByRole('menuitem', { hidden: true, name: '评审' });
    const exportButton = screen.getByRole('menuitem', { hidden: true, name: '导出' });
    fireEvent.click(reviewButton);
    expect(reviewButton).toHaveAttribute('aria-expanded', 'true');
    expect(exportButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(exportButton);
    expect(exportButton).toHaveAttribute('aria-expanded', 'true');
    expect(reviewButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menuitem', { hidden: true, name: '历史评审' })).not.toBeInTheDocument();
    fireEvent.click(reviewButton);
    expect(reviewButton).toHaveAttribute('aria-expanded', 'true');
    expect(exportButton).toHaveAttribute('aria-expanded', 'false');
  });
});
