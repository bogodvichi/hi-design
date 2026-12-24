// @vitest-environment jsdom

/**
 * End-to-end coverage for chat file-link routing (issue #1239).
 *
 * Before this fix, every `<a>` rendered from chat markdown carried
 * `target="_blank"` with no `onClick`. In Electron that hits the desktop
 * `setWindowOpenHandler` and creates a new `od://` BrowserWindow; relative
 * hrefs like `template.html` have no base so the new window can't resolve
 * them and the user lands on the home screen. The fix detects in-project
 * file paths in chat markdown and routes them through the existing
 * `requestOpenFile` workspace tab opener.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as host from '@open-design/host';
import { AssistantMessage } from '../../src/components/AssistantMessage';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import { WorkspaceTabsBar } from '../../src/components/WorkspaceTabsBar';
import { OPEN_WORKSPACE_TAB_EVENT } from '../../src/components/workspaceTabEvents';
import * as registry from '../../src/providers/registry';
import type { ChatMessage } from '../../src/types';

afterEach(() => {
  cleanup();
  // Cross-project link clicks navigate via history.pushState; reset the
  // jsdom URL so expectations don't leak between tests.
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function messageWithText(text: string): ChatMessage {
  return {
    id: 'assistant-1',
    role: 'assistant',
    content: text,
    events: [{ kind: 'text', text }],
    startedAt: 1_000,
    endedAt: 3_000,
    runStatus: 'succeeded',
  };
}

describe('AssistantMessage — chat file-link routing (#1239)', () => {
  it('shows only the video name, reveals its full path on hover and opens the matching file', () => {
    const onRequestOpenFile = vi.fn();
    const root = '/Users/me/Library/Application Support/Design Studio/projects/task-1';
    const path = `${root}/成片/平安夜.mp4`;
    render(<>
      <AssistantMessage
        message={messageWithText(`已生成：\`${path}\`。`)}
        streaming={false}
        projectId="task-1"
        projectResolvedDir={root}
        projectFileNames={new Set(['成片/平安夜.mp4'])}
        onRequestOpenFile={onRequestOpenFile}
      />
      <TooltipLayer />
    </>);

    const link = screen.getByRole('link', { name: '平安夜.mp4' });
    expect(link.closest('p')?.textContent).toBe('已生成：平安夜.mp4。');
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerOver(link);
    expect(screen.getByRole('tooltip').textContent).toBe(path);
    fireEvent.pointerOut(link);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(fireEvent.click(link)).toBe(false);
    expect(onRequestOpenFile).toHaveBeenCalledExactlyOnceWith('成片/平安夜.mp4');
  });

  it('links plain Windows and relative paths without including surrounding punctuation', () => {
    const onRequestOpenFile = vi.fn();
    const root = 'C:\\Design Studio\\task-1';
    const path = `${root}\\成片\\final_cut_1.mp4`;
    const { container } = render(
      <AssistantMessage
        message={messageWithText(`成片：${path}，封面见（./images/封面.png）。`)}
        streaming={false}
        projectId="task-1"
        projectResolvedDir={root}
        projectFileNames={new Set(['成片/final_cut_1.mp4', 'images/封面.png'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const video = screen.getByRole('link', { name: 'final_cut_1.mp4' });
    const cover = screen.getByRole('link', { name: '封面.png' });
    expect(video.title).toBe(path);
    expect(cover.title).toBe('C:\\Design Studio\\task-1\\images\\封面.png');
    fireEvent.click(video);
    fireEvent.click(cover);
    expect(onRequestOpenFile.mock.calls).toEqual([['成片/final_cut_1.mp4'], ['images/封面.png']]);
    expect(container.querySelector('.md-p')?.textContent).toBe('成片：final_cut_1.mp4，封面见（封面.png）。');
  });

  it('treats filenames literally and leaves missing, unrelated and fenced paths alone', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <AssistantMessage
        message={messageWithText([
          '查看 `/work/100% #1.png`，另有 `/work/missing.png`。',
          '不要打开 /other/other.png 或 `../other.png`。',
          '```sh',
          '/work/other.png',
          '```',
        ].join('\n'))}
        streaming={false}
        projectId="task-1"
        projectResolvedDir="/work"
        projectFileNames={new Set(['100% #1.png', 'other.png'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    expect(screen.getAllByRole('link')).toHaveLength(1);
    fireEvent.click(screen.getByRole('link', { name: '100% #1.png' }));
    expect(onRequestOpenFile).toHaveBeenCalledExactlyOnceWith('100% #1.png');
  });

  it.each([
    ['/projects/linked-task', null, null],
    ['http://127.0.0.1:56321/projects/linked-task/conversations/linked-thread', 'linked-thread', null],
    ['http://localhost:56321/projects/linked-task/conversations/linked-thread/files/drafts/Mock%20Page.html', 'linked-thread', 'drafts/Mock Page.html'],
  ])('opens the linked task in a workspace tab for %s', (href, conversationId, fileName) => {
    const onOpenTab = vi.fn();
    window.addEventListener(OPEN_WORKSPACE_TAB_EVENT, onOpenTab);
    try {
      render(
        <AssistantMessage
          message={messageWithText(`[打开「任务」](${href})`)}
          streaming={false}
          projectId="current-task"
        />,
      );

      expect(fireEvent.click(screen.getByRole('link', { name: '打开「任务」' }))).toBe(false);
      expect(onOpenTab).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        detail: { route: { kind: 'project', projectId: 'linked-task', conversationId, fileName } },
      }));
    } finally {
      window.removeEventListener(OPEN_WORKSPACE_TAB_EVENT, onOpenTab);
    }
  });

  it('retains the source task tab and reuses the linked task tab', () => {
    window.history.replaceState(null, '', '/projects/current-task/conversations/source-thread');
    const { container } = render(
      <>
        <WorkspaceTabsBar
          route={{ kind: 'project', projectId: 'current-task', conversationId: 'source-thread', fileName: null }}
          projects={[]}
        />
        <AssistantMessage
          message={messageWithText('[打开「任务」](http://localhost:56321/projects/linked-task/conversations/linked-thread)')}
          streaming={false}
          projectId="current-task"
        />
      </>,
    );
    const sourceTab = container.querySelector('[data-workspace-tab-id^="project:current-task:"]');
    expect(sourceTab).toHaveAttribute('aria-selected', 'true');

    const link = screen.getByRole('link', { name: '打开「任务」' });
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link)).toBe(false);

    const destinationTabs = container.querySelectorAll('[data-workspace-tab-id^="project:linked-task:"]');
    expect(destinationTabs).toHaveLength(1);
    expect(destinationTabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(sourceTab).toHaveAttribute('aria-selected', 'false');
    expect(sourceTab).toBeInTheDocument();
    expect(window.location.pathname).toBe('/projects/linked-task/conversations/linked-thread');
  });

  it('refreshes a saved loopback preview in the system browser and keeps the file link in the workspace', async () => {
    const oldPreview = 'http://127.0.0.1:56683/api/projects/project-1/preview/expired-scope/drafts/Mock%20Page.html#details';
    const freshPaths = [
      '/api/projects/project-1/preview/fresh-scope-1/drafts/Mock%20Page.html',
      '/api/projects/project-1/preview/fresh-scope-2/drafts/Mock%20Page.html',
    ];
    const fetch = vi.fn();
    for (const url of freshPaths) fetch.mockResolvedValueOnce(Response.json({ url }));
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(host, 'isOpenDesignHostAvailable').mockReturnValue(true);
    const openExternal = vi.spyOn(host, 'openHostExternalUrl').mockResolvedValue({ ok: true });
    const onRequestOpenFile = vi.fn();
    render(
      <AssistantMessage
        message={messageWithText(`[打开交互预览](${oldPreview}) · [离线入口 index.html](index.html)`)}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    for (const [index, freshPath] of freshPaths.entries()) {
      expect(fireEvent.click(screen.getByRole('link', { name: '打开交互预览' }))).toBe(false);
      await waitFor(() => expect(openExternal).toHaveBeenNthCalledWith(
        index + 1,
        new URL(`${freshPath}#details`, window.location.href).href,
      ));
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/projects/project-1/preview-url?file=drafts%2FMock+Page.html',
      '/api/projects/project-1/preview-url?file=drafts%2FMock+Page.html',
    ]);
    expect(onRequestOpenFile).not.toHaveBeenCalled();

    expect(fireEvent.click(screen.getByRole('link', { name: '离线入口 index.html' }))).toBe(false);
    expect(onRequestOpenFile).toHaveBeenCalledExactlyOnceWith('index.html');
    expect(openExternal).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('resolves an od:// preview document against the current daemon for the system browser', async () => {
    const freshPath = '/api/projects/project-1/preview/fresh-scope/index.html';
    const preview = vi.spyOn(registry, 'fetchProjectPreviewDocument').mockResolvedValue({
      documentUrl: `od://app${freshPath}`,
      href: `od://app${freshPath.replace(/index\.html$/, '')}`,
      expiresAt: Date.now() + 60_000,
    });
    const fetch = vi.fn().mockResolvedValue(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:58448' }));
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(host, 'isOpenDesignHostAvailable').mockReturnValue(true);
    const openExternal = vi.spyOn(host, 'openHostExternalUrl').mockResolvedValue({ ok: true });
    render(
      <AssistantMessage
        message={messageWithText('[Preview](/api/projects/project-1/preview/expired-scope/index.html)')}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(fireEvent.click(screen.getByRole('link', { name: 'Preview' }))).toBe(false);
    await waitFor(() => expect(openExternal).toHaveBeenCalledExactlyOnceWith(`http://127.0.0.1:58448${freshPath}`));
    expect(preview).toHaveBeenCalledExactlyOnceWith('project-1', 'index.html', undefined, null);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/preview/isolation', { cache: 'no-store' });
  });

  it('leaves preview-shaped links to another web host for the browser', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(
      <AssistantMessage
        message={messageWithText('[Preview](https://example.com/api/projects/project-1/preview/other-scope/index.html)')}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(fireEvent.click(screen.getByRole('link', { name: 'Preview' }))).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('routes a relative file-link click through onRequestOpenFile and suppresses the default new-window behavior', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Open [template.html](template.html) to preview.')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('href')).toBe('template.html');

    // Dispatch a real DOM MouseEvent so defaultPrevented reflects what
    // Electron's setWindowOpenHandler actually reads.
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('template.html');
    expect(clickEvent.defaultPrevented).toBe(true);
  });

  it('normalizes ./ and nested subdirectory paths before opening', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Inspect [hero](./subdir/hero.html) section.')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    fireEvent.click(anchor!);
    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('subdir/hero.html');
  });

  it('routes project raw file URLs through onRequestOpenFile instead of opening a new window', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Open [mutuals-v2.html](/api/projects/project-1/raw/mutuals-v2.html).')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('href')).toBe('/api/projects/project-1/raw/mutuals-v2.html');

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('mutuals-v2.html');
    expect(clickEvent.defaultPrevented).toBe(true);
  });

  it('navigates in-place to app file URLs for a different project instead of opening a new window', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Open [index.html](/projects/other-project/files/index.html).')}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['index.html'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    // Not the current workspace's file — but it IS an HiDesign file, so
    // the click must route to the owning project in the SAME window rather
    // than falling through to Electron's window-open handler (which lands a
    // chrome-less child window on the home screen).
    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/projects/other-project/files/index.html');
  });

  it('navigates to the owning project for absolute managed-projects disk paths (0.14.1 acceptance scenario)', () => {
    // @-mentioned reference projects are handed to the agent as absolute
    // disk paths, so the assistant links their files as
    // `<data-root>/projects/<projectId>/<file>`. With the current project's
    // resolvedDir proving the shared managed root, clicking one must open
    // that project's file, not a new window on home.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          '只有一个文件：[deck-outline.md](/Users/mac/.open-design/data/projects/other-project/deck-outline.md)。',
        )}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['unrelated.html'])}
        projectResolvedDir="/Users/mac/.open-design/data/projects/project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/projects/other-project/files/deck-outline.md');
  });

  it('keeps just-written files under an imported baseDir with a projects/ segment in the current workspace', () => {
    // Reviewer scenario (#5611 round 3): the imported workspace lives under
    // `…/projects/acme/` and the agent just wrote `new-file.md` (not in the
    // stale file list). The resolvedDir prefix proves it is OURS — the click
    // must open the workspace tab, never navigate to a phantom `acme`
    // project.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          '新文件在 [new-file.md](/Users/mac/workspace/projects/acme/new-file.md)。',
        )}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['other.html'])}
        projectResolvedDir="/Users/mac/workspace/projects/acme"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('new-file.md');
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('suppresses unresolvable path-like links instead of opening a detached home window', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('参考实现：[bar.ts](/Users/mac/code/foo/bar.ts)。')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    // Nothing in the app can preview a path outside the managed projects
    // root; the ONLY wrong outcome is the default target="_blank" fallback,
    // which opens a new app window that renders home.
    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('does not crash on app-route links with malformed percent-encoding — the click stays inert', () => {
    // parseRoute throws on decodeURIComponent('%E0'); the handler must treat
    // the href as an inert path-like link, not raise an uncaught error.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('损坏的链接：[bad](/projects/%E0)。')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    expect(() => anchor!.dispatchEvent(clickEvent)).not.toThrow();
    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('suppresses unresolvable Windows drive-letter file links instead of treating them as URLs', () => {
    // `C:` matches the single-letter URI scheme grammar, so without the
    // drive-letter special case these links skipped the swallow entirely
    // and reopened the detached home window on Windows (#5611 round 7).
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('构建配置见 [Dockerfile](C:/Users/me/code/Dockerfile)。')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('suppresses extensionless unresolvable file links too (Dockerfile-style names)', () => {
    // #5611 review round 5: extensionless file names (Dockerfile, Makefile,
    // README) must get the same inert treatment — the SPA router has no
    // route for them, so their default open is the detached home window.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('构建配置见 [Dockerfile](/Users/mac/code/foo/Dockerfile)。')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('routes same-origin absolute project raw URLs through onRequestOpenFile', () => {
    const onRequestOpenFile = vi.fn();
    const href = `${window.location.origin}/api/projects/project-1/raw/Web%20Prototype%20mutuals-v2.html`;
    const { container } = render(
      <AssistantMessage
        message={messageWithText(`Open [Web Prototype mutuals-v2.html](${href}).`)}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('Web Prototype mutuals-v2.html');
    expect(clickEvent.defaultPrevented).toBe(true);
  });

  it('routes local absolute paths without a projects boundary through onRequestOpenFile', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          '已完成单文件原型：[index.html](/Users/mac/sites/web-prototype/index.html)。',
        )}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['index.html'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('index.html');
    expect(clickEvent.defaultPrevented).toBe(true);
  });

  it('routes legacy name-keyed disk paths that match project files through onRequestOpenFile', () => {
    // Legacy 0.10.x preview data dirs are keyed by project NAME
    // (`projects/Web Prototype/`). The client cannot tell that apart from
    // another project's directory, so a current-project file match wins and
    // reopens the workspace tab — the maintained contract in
    // e2e/ui/project-file-link-routing.test.ts.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          '已完成单文件原型：[index.html](/Users/mac/open-design/open-design-preview-0.10.0/projects/Web%20Prototype/index.html)。',
        )}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['index.html'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);

    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('index.html');
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('keeps SPA-route links on their default behavior instead of swallowing them', () => {
    // Extensionless same-origin routes like /automations are legitimate app
    // pages: the default open still renders real content, so the handler
    // must not preventDefault them into dead links.
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('自动化配置见 [Automations](/automations)。')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(false);
  });

  it.each([
    'https://example.com/docs',
    'https://example.com/projects/linked-task/conversations/linked-thread',
  ])('leaves the external URL %s for the browser', (href) => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(`See [docs](${href}) for context.`)}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('href')).toBe(href);
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(onRequestOpenFile).not.toHaveBeenCalled();
    expect(clickEvent.defaultPrevented).toBe(false);
  });

  it('does not intercept #anchor fragments', () => {
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Jump to [intro](#intro) of this page.')}
        streaming={false}
        projectId="project-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    fireEvent.click(anchor!);
    expect(onRequestOpenFile).not.toHaveBeenCalled();
  });

  it('swallows current-project file links when the host did not pass onRequestOpenFile', () => {
    // Some surfaces (e.g. the design-system chat in DesignSystemFlow)
    // intentionally do not pass `onRequestOpenFile`. There is no workspace
    // pane to open the file in, and the default target="_blank" fallback
    // would only produce the detached home-page window — so the click must
    // be swallowed, not left to the default behavior.
    const { container } = render(
      <AssistantMessage
        message={messageWithText('Open [template.html](template.html) to preview.')}
        streaming={false}
        projectId="project-1"
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('still navigates cross-project file routes when the host did not pass onRequestOpenFile', () => {
    // The cross-project navigation path must not be gated on the workspace
    // opener: a surface without one (design-system chat) can still show the
    // other project's file by navigating in the same window.
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          'See [index.html](/projects/other-project/files/index.html) in the reference project.',
        )}
        streaming={false}
        projectId="project-1"
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/projects/other-project/files/index.html');
  });

  it('still suppresses unresolvable path-like links when the host did not pass onRequestOpenFile', () => {
    const { container } = render(
      <AssistantMessage
        message={messageWithText('参考实现：[bar.ts](/Users/mac/code/foo/bar.ts)。')}
        streaming={false}
        projectId="project-1"
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });

  it('keeps default behavior for external URLs when the host did not pass onRequestOpenFile', () => {
    const { container } = render(
      <AssistantMessage
        message={messageWithText('See [docs](https://example.com/docs) for context.')}
        streaming={false}
        projectId="project-1"
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(false);
  });

  it('prefers the current-project file over a same-named managed-looking disk path', () => {
    // `index.html` exists in the current project and the disk path carries a
    // `/projects/<seg>/` boundary. Ownership cannot be proven client-side
    // (legacy name-keyed and imported-folder dirs share this shape), so the
    // current-project match wins; navigation to the owning project happens
    // only when no current-project file matches (the 0.14.1 scenario).
    const onRequestOpenFile = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={messageWithText(
          '成稿在 [index.html](/Users/mac/.open-design/data/projects/other-project/index.html)。',
        )}
        streaming={false}
        projectId="project-1"
        projectFileNames={new Set(['index.html'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const anchor = container.querySelector('a.md-link');
    expect(anchor).not.toBeNull();
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor!.dispatchEvent(clickEvent);
    expect(onRequestOpenFile).toHaveBeenCalledTimes(1);
    expect(onRequestOpenFile).toHaveBeenCalledWith('index.html');
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/');
  });
});
