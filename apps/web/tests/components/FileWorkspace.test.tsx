// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { list } from 'postcss';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildWorkspacePermissions,
  buildWorkspaceSeatSummary,
  type WorkspaceCollabContext,
  type WorkspaceDirectoryItem,
  type ProjectWorkspaceScope,
} from '@open-design/contracts';

import {
  DESIGN_FILES_TAB,
  FileWorkspace,
  projectFileDeletePath,
  settleManualEditFiles,
  settleManualEditExit,
} from '../../src/components/FileWorkspace';
import { I18nProvider } from '../../src/i18n';
import { ToastProvider } from '../../src/components/ToastProvider';
import { DesignFilesPanel } from '../../src/components/DesignFilesPanel';
import { ComposerOutsideContextList } from '../../src/components/composer/ComposerContextChips';
import {
  projectFolderNameFromResponse,
  projectRootLocationLabel,
  projectWorkspaceNameFromDirectory,
  projectSplitClassName,
  projectSplitStyle,
  projectWorkspaceFocusIsForced,
  stableWorkspacePanelMinWidthForSplit,
  stableProjectReadOnlyPresentation,
  stickyPersonalProjectPresentation,
  stickySharedProjectNotice,
  projectUsesPersonalWorkspacePresentation,
} from '../../src/components/ProjectView';
import {
  checkOfflinePreviewFileExists,
  fetchProjectFileText,
  uploadProjectFiles,
  writeProjectTextFile,
  fetchProjectFolders,
  fetchProjectHtmlPreviewStatus,
} from '../../src/providers/registry';
import type { ChatMessage, OpenTabsState, PreviewComment, ProjectFile, ProjectFolder } from '../../src/types';
import {
  CollabProvider,
  type CollabContextValue,
} from '../../src/collab/collab-context';
import { IframeKeepAliveProvider } from '../../src/components/IframeKeepAlivePool';
import { TaskPreviewTabContext } from '../../src/components/TaskPreviewTabContext';
import * as publishedReadonlyPreview from '../../src/components/published-readonly-preview';
import { navigate, prepareForHostReload } from '../../src/router';

describe('settleManualEditExit', () => {
  it.each([
    ['asynchronously', () => Promise.reject(new Error('save failed'))],
    ['synchronously', () => { throw new Error('save failed'); }],
  ])('treats an exit handler that rejects %s as an unsafe exit', async (_label, exit) => {
    await expect(settleManualEditExit(exit)).resolves.toBe(false);
  });

  it('settles every protected file instead of trusting only the active tab', async () => {
    const settle = vi.fn(async (fileName: string) => fileName !== 'offscreen.html');

    await expect(settleManualEditFiles(
      ['active.html', 'offscreen.html', 'offscreen.html'],
      settle,
    )).resolves.toBe(false);
    expect(settle.mock.calls.map(([fileName]) => fileName)).toEqual([
      'active.html',
      'offscreen.html',
    ]);
  });
});

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    checkOfflinePreviewFileExists: vi.fn().mockResolvedValue(true),
    fetchProjectFileText: vi.fn(),
    uploadProjectFiles: vi.fn(),
    writeProjectBase64File: vi.fn(),
    writeProjectTextFile: vi.fn(),
    fetchProjectFolders: vi.fn().mockResolvedValue([]),
    fetchProjectHtmlPreviewStatus: vi.fn(),
  };
});

vi.mock('../../src/components/DesignBrowserPanel', () => ({
  DesignBrowserPanel: ({
    initialIconUrl,
    initialTitle,
    initialUrl,
    previewServiceUrl,
    navigateRequest,
    onPageSnapshotToast,
  }: {
    initialIconUrl?: string;
    initialTitle?: string;
    initialUrl?: string;
    previewServiceUrl?: string | null;
    navigateRequest?: { url: string; nonce: number; reload?: boolean };
    onPageSnapshotToast?: (event: {
      actionFileName?: string;
      actionLabel?: string;
      actionTarget?: 'design-files' | 'file';
      elapsedSeconds?: number;
      message: string;
      status: 'loading' | 'success' | 'error' | 'canceled';
      tabId: string;
      ttlMs?: number;
    }) => void;
  }) => (
    <div
      data-testid="design-browser-panel"
      data-initial-icon-url={initialIconUrl ?? ''}
      data-initial-title={initialTitle ?? ''}
      data-initial-url={initialUrl ?? ''}
      data-preview-service-url={previewServiceUrl ?? ''}
      data-navigate-url={navigateRequest?.url ?? ''}
      data-navigate-nonce={navigateRequest?.nonce ?? ''}
      data-navigate-reload={navigateRequest?.reload ? 'true' : 'false'}
    >
      <button
        type="button"
        data-testid="emit-browser-snapshot-success"
        onClick={() => onPageSnapshotToast?.({
          actionFileName: 'browser-archive/example/manifest.json',
          actionLabel: 'View Design Files',
          actionTarget: 'design-files',
          elapsedSeconds: 0,
          message: 'Saved page snapshot (HTML + CSS).',
          status: 'success',
          tabId: '__browser__:1',
          ttlMs: 8000,
        })}
      >
        emit snapshot success
      </button>
    </div>
  ),
  labelFromUrl: (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '') || url;
    } catch {
      return url;
    }
  },
  normalizeBrowserAddress: (rawAddress: string) => {
    const value = rawAddress.trim();
    if (/^https?:\/\//i.test(value)) return value;
    if (/^[\w.-]+\.[a-z]{2,}/i.test(value)) return `https://${value}`;
    return value || 'about:blank';
  },
}));

vi.mock('../../src/components/workspace/TerminalViewer', () => ({
  TerminalViewer: ({ terminalId }: { terminalId: string }) => (
    <div data-testid="terminal-viewer">{terminalId}</div>
  ),
}));

const { excalidrawWorkspaceMock } = vi.hoisted(() => ({
  excalidrawWorkspaceMock: {
    lastProps: null as Record<string, any> | null,
  },
}));

vi.mock('@excalidraw/excalidraw', async () => {
  const React = await import('react');
  const MainMenu = Object.assign(
    (props: Record<string, any>) => React.createElement('div', null, props.children),
    {
      Item: ({ children, disabled, icon, onClick, ...rest }: Record<string, any>) => React.createElement(
        'button',
        {
          ...rest,
          type: 'button',
          disabled,
          onClick,
        },
        icon,
        children,
      ),
      DefaultItems: {
        SearchMenu: () => null,
        Help: () => null,
        ClearCanvas: () => null,
        ChangeCanvasBackground: () => null,
      },
      Separator: () => null,
    },
  );
  return {
    Excalidraw: (props: Record<string, any>) => {
      excalidrawWorkspaceMock.lastProps = props;
      React.useEffect(() => {
        props.excalidrawAPI?.({
          getSceneElementsIncludingDeleted: () => [{ id: 'workspace-element', type: 'freedraw', isDeleted: false }],
          getAppState: () => ({ viewBackgroundColor: '#ffffff' }),
          getFiles: () => ({}),
          updateScene: vi.fn(),
          setOpenDialog: vi.fn(),
        });
      }, [props]);
      return React.createElement(
        'div',
        { 'data-testid': 'excalidraw' },
        React.createElement('canvas'),
        props.renderTopRightUI?.(false, {}),
        props.children,
      );
    },
    MainMenu,
    Footer: ({ children }: { children: React.ReactNode }) => React.createElement('footer', null, children),
    convertToExcalidrawElements: vi.fn((elements: unknown[]) => elements),
    exportToBlob: vi.fn(async () => new Blob(['mock image'], { type: 'image/png' })),
  };
});

// Records the `folders` prop DesignFilesPanel receives on EVERY render (still
// renders the real component). Lets a test observe the first render after a
// project switch — the pre-paint frame RTL's post-rerender DOM assertion can't
// see — to prove no stale folders ever reach the new panel.
const { designFilesPanelRenders } = vi.hoisted(() => ({
  designFilesPanelRenders: [] as { projectId: string; folderCount: number }[],
}));
vi.mock('../../src/components/DesignFilesPanel', async () => {
  const actual = await vi.importActual<typeof import('../../src/components/DesignFilesPanel')>(
    '../../src/components/DesignFilesPanel',
  );
  const Real = actual.DesignFilesPanel;
  return {
    ...actual,
    DesignFilesPanel: (props: Parameters<typeof Real>[0]) => {
      designFilesPanelRenders.push({
        projectId: props.projectId,
        folderCount: props.folders?.length ?? 0,
      });
      return <Real {...props} />;
    },
  };
});

const mockedFetchProjectFileText = vi.mocked(fetchProjectFileText);
const mockedUploadProjectFiles = vi.mocked(uploadProjectFiles);
const mockedWriteProjectTextFile = vi.mocked(writeProjectTextFile);
const mockedFetchProjectHtmlPreviewStatus = vi.mocked(fetchProjectHtmlPreviewStatus);
const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf8');
const routinesCss = readFileSync(join(process.cwd(), 'src/styles/viewer/routines.css'), 'utf8');

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let composerCssStyle: HTMLStyleElement | null = null;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Needed else the ResizeObserver in SketchEditor crashes the test
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});

beforeEach(() => {
  mockedFetchProjectFileText.mockResolvedValue('');
  mockedFetchProjectHtmlPreviewStatus.mockResolvedValue({
    status: {},
    moduleHtml: {},
    multiViewHtml: {},
  });
});

afterEach(() => {
  cleanup();
  excalidrawWorkspaceMock.lastProps = null;
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  document.querySelectorAll('.chat-composer-fixed-layer').forEach((node) => node.remove());
  composerCssStyle?.remove();
  composerCssStyle = null;
  host?.remove();
  host = null;
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function baseFile(overrides: Partial<ProjectFile> = {}): ProjectFile {
  return {
    name: 'mock.png',
    path: 'mock.png',
    type: 'file',
    size: 1024,
    mtime: 1710000000,
    kind: 'image',
    mime: 'image/png',
    ...overrides,
  };
}

function workspaceFile(name: string): ProjectFile {
  return {
    name,
    path: name,
    type: 'file',
    size: 100,
    mtime: 1700000000,
    kind: name.endsWith('.html') ? 'html' : 'text',
    mime: name.endsWith('.html') ? 'text/html' : 'text/plain',
  };
}

function teamContext(
  workspaceId: string,
  workspaceMemberId: string,
): WorkspaceCollabContext {
  return {
    workspaceId,
    workspaceType: 'team',
    workspaceMemberId,
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
    billingState: 'active',
    planId: 'team_plus',
    providerMode: 'platform_credits',
    teamId: `team-${workspaceId}`,
    seatSummary: buildWorkspaceSeatSummary({ seatLimit: 3, usedSeats: 1 }),
    permissions: buildWorkspacePermissions({ role: 'owner', lifecycleState: 'active' }),
  };
}

function collabValue(workspaceContext: WorkspaceCollabContext): CollabContextValue {
  return {
    workspaceContext,
    workspaceContextLoading: false,
    enabled: false,
    member: null,
    present: [],
    publishedVersion: null,
    syncState: null,
    viewerOnly: false,
    writerAuthority: 'allowed',
    isOwner: true,
    isEffectiveOwner: true,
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

function cssDeclarations(css: string, selector: string): string {
  const blocks: string[] = [];
  const rulePattern = /([^{}]+)\{([^}]*)\}/g;
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let match: RegExpExecArray | null;
  while ((match = rulePattern.exec(cssWithoutComments)) !== null) {
    const selectors = list.comma(match[1] ?? '');
    if (selectors.includes(selector)) blocks.push(match[2] ?? '');
  }
  if (blocks.length === 0) throw new Error(`Missing CSS block for ${selector}`);
  return blocks.join('\n');
}

function installComposerIsolationCss() {
  const rules = [
    ['.chat-composer-fixed-layer', chatCss],
    ['.chat-composer-fixed-layer .composer', chatCss],
    ['.composer-input-wrap', chatCss],
    ['.composer-input-wrap:focus-within', chatCss],
    ['.composer-input-editor .composer-editable', chatCss],
    ['.composer-input-placeholder', chatCss],
    [':is(.chat-composer-fixed-layer, .chat-composer-slot) .composer-shell', routinesCss],
    [':is(.chat-composer-fixed-layer, .chat-composer-slot) .composer.drag-active .composer-shell', routinesCss],
    [':is(.chat-composer-fixed-layer, .chat-composer-slot) .composer-input-wrap', routinesCss],
  ] as const;
  composerCssStyle = document.createElement('style');
  composerCssStyle.textContent = rules
    .map(([selector, css]) => `${selector} {${cssDeclarations(css, selector)}}`)
    .join('\n');
  document.head.appendChild(composerCssStyle);
}

function renderWorkspace(element: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(element);
  });
  return host;
}

function getTabByName(container: HTMLElement, name: RegExp): HTMLElement {
  const tabs = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'));
  const tab = tabs.find((node) => name.test(node.getAttribute('aria-label') ?? node.textContent ?? ''));
  if (!tab) throw new Error(`Could not find tab matching ${name}`);
  return tab;
}

function renderedTabLabels(): string[] {
  return screen.getAllByRole('tab').map((tab) => tab.textContent?.trim() ?? '');
}

function createDragDataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'move',
    dropEffect: 'move',
    getData: vi.fn((type: string) => store.get(type) ?? ''),
    setData: vi.fn((type: string, value: string) => {
      store.set(type, value);
    }),
  };
}

function dispatchDragEvent(
  target: HTMLElement,
  type: string,
  dataTransfer = createDragDataTransfer(),
  clientX = 0,
  relatedTarget: EventTarget | null = null,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: clientX },
    dataTransfer: { value: dataTransfer },
    relatedTarget: { value: relatedTarget },
  });
  target.dispatchEvent(event);
  return dataTransfer;
}

function stubTabRect(tab: HTMLElement, left = 0, width = 100) {
  tab.getBoundingClientRect = vi.fn(() => ({
    x: left,
    y: 0,
    left,
    top: 0,
    right: left + width,
    bottom: 20,
    width,
    height: 20,
    toJSON: () => ({}),
  }));
}

function changeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function renderDesignFilesPanel(overrides: Partial<React.ComponentProps<typeof DesignFilesPanel>> = {}) {
  const props: React.ComponentProps<typeof DesignFilesPanel> = {
    projectId: 'project-1',
    files: [],
    liveArtifacts: [],
    onRefreshFiles: vi.fn(),
    onOpenFile: vi.fn(),
    onOpenLiveArtifact: vi.fn(),
    onRenameFile: vi.fn(),
    onDeleteFile: vi.fn(),
    onDeleteFiles: vi.fn(),
    onUpload: vi.fn(),
    onUploadFiles: vi.fn(),
    onPaste: vi.fn(),
    onNewSketch: vi.fn(),
    ...overrides,
  };
  const result = render(<DesignFilesPanel {...props} />);
  // HTML cards wait for the offline-preview answer before rendering.
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
  return result;
}


function unreadableDropDataTransfer(fallbackFiles: File[] = []) {
  return {
    files: fallbackFiles,
    items: [
      {
        webkitGetAsEntry: () => ({
          isFile: true,
          isDirectory: false,
          name: 'stale.png',
          file: (_done: (file: File) => void, fail?: (error: DOMException) => void) => {
            fail?.(new DOMException('missing', 'NotFoundError'));
          },
        }),
      },
    ],
  };
}

describe('FileWorkspace Git connection', () => {
  it.each([
    ['network', '暂时无法连接 Git 仓库，请检查网络连接。', '重新连接'],
    ['authentication', 'Git仓库认证已失效，请重新认证。', '重新认证'],
  ])('bounds connection checks and never refreshes the preview on %s failures', async (status, message, action) => {
    vi.useFakeTimers();
    const check = vi.fn(() => Response.json({ status }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/git/check')
      ? check() : Response.json({ state: 'unavailable', files: [] })));
    const refresh = vi.fn();
    await act(async () => {
      render(
        <StrictMode>
          <I18nProvider initial="zh-CN">
            <FileWorkspace projectId="offline" projectKind="prototype" files={[]} liveArtifacts={[]}
              gitBranch={{ repositoryUrl: 'https://example.invalid/repo.git', branch: 'main', worktreeState: 'unmaterialized' }}
              onRefreshFiles={refresh} isDeck={false} tabsState={{ tabs: [], active: null }}
              onTabsStateChange={vi.fn()} />
          </I18nProvider>
        </StrictMode>,
      );
    });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(within(screen.getByRole('alert')).getByRole('button', { name: action })).toBeEnabled();
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await tick(14_999);
    expect(check).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(check).toHaveBeenCalledTimes(status === 'network' ? 2 : 1);
    await tick(59_999);
    expect(check).toHaveBeenCalledTimes(status === 'network' ? 2 : 1);
    await tick(1);
    await tick(300_000);
    expect(check).toHaveBeenCalledTimes(status === 'network' ? 3 : 1);
    expect(screen.queryByText('连接失败')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: action }));
    await tick(349);
    expect(screen.getByText('连接中…')).toBeInTheDocument();
    await tick(1);
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText('连接失败')).toBeInTheDocument();
    expect(alert.getByText(message)).toBeInTheDocument();
    expect(alert.getByRole('button', { name: action })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps a retry action when a manual check cannot reach the service', async () => {
    const check = vi.fn().mockResolvedValueOnce(Response.json({ status: 'unavailable' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/git/check')
      ? check() : Response.json({ state: 'unavailable', files: [] })));
    render(
      <I18nProvider initial="zh-CN">
        <FileWorkspace projectId="offline" projectKind="prototype" files={[]} liveArtifacts={[]}
          gitBranch={{ repositoryUrl: 'https://example.invalid/repo.git', branch: 'main' }}
          onRefreshFiles={vi.fn()} isDeck={false} tabsState={{ tabs: [], active: null }}
          onTabsStateChange={vi.fn()} />
      </I18nProvider>,
    );
    const retry = await screen.findByRole('button', { name: '重新连接' });
    vi.useFakeTimers();
    fireEvent.click(retry);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(screen.getByText('连接失败')).toBeInTheDocument();
    expect(screen.getByText('暂时无法检查 Git 仓库连接，请稍后重试。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新连接' })).toBeEnabled();
  });

  it('keeps the same preview through a failed remote check, dismissal and reconnect', async () => {
    let finish!: (status: string) => void;
    const check = vi.fn().mockResolvedValueOnce('unavailable')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/git/check')
      ? Response.json({ status: await check() })
      : Response.json({ state: 'unavailable', files: [] })));
    const refresh = vi.fn();
    const file = workspaceFile('index.html');
    const view = (key: number) => (
      <I18nProvider initial="zh-CN">
        <FileWorkspace projectId="git-preview" projectKind="prototype" files={[file]} liveArtifacts={[]}
          gitBranch={{ repositoryUrl: 'https://example.invalid/repo.git', branch: 'main' }}
          filesRefreshKey={key} onRefreshFiles={refresh} isDeck={false} viewerOnly
          tabsState={{ tabs: [file.name], active: file.name }} onTabsStateChange={vi.fn()} />
      </I18nProvider>
    );
    const { rerender } = render(view(1));
    const message = '当前Git仓库无法访问，请联系项目管理员。';
    await screen.findByText(message);
    const frame = await screen.findByTestId('artifact-preview-frame-url-load');
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '关闭' }));
    rerender(view(2));
    expect(screen.queryByText(message)).toBeNull();
    expect(check).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: message }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '重新连接' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText('连接中…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新连接' })).toBeNull();
    expect(screen.queryByText(message)).toBeNull();
    await act(async () => { finish('connected'); });
    const success = screen.getByText('Git 仓库连接成功。');
    await act(async () => { await vi.advanceTimersByTimeAsync(2_499); });
    expect(success).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(success).not.toBeInTheDocument();
    expect(check).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByTestId('artifact-preview-frame-url-load')).toBe(frame);
  });
});

describe('FileWorkspace upload input', () => {
  it('keeps the Design Files picker aligned with drag-and-drop file support', async () => {
    const markup = renderToStaticMarkup(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
    );

    expect(markup).toContain('data-testid="design-files-upload-input"');
    expect(markup).not.toContain('accept=');
  });

  it('auto-saves a newly created sketch into project files', async () => {
    const onRefreshFiles = vi.fn();
    const onTabsStateChange = vi.fn();
    mockedWriteProjectTextFile.mockImplementation(async (_projectId, name) => ({
      name,
      path: name,
      type: 'file',
      size: 128,
      mtime: 1710000000,
      kind: 'sketch',
      mime: 'application/json',
    }));

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={onRefreshFiles}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId('design-files-empty-new-sketch'));

    await waitFor(() => expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(1));
    const [projectId, name, content] = mockedWriteProjectTextFile.mock.calls[0]!;
    expect(projectId).toBe('project-1');
    expect(name).toMatch(/^sketch-.*\.sketch\.json$/);
    expect(JSON.parse(content as string)).toMatchObject({
      type: 'excalidraw',
      version: 2,
    });
    await waitFor(() => expect(onRefreshFiles).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onTabsStateChange).toHaveBeenCalledWith(
        expect.objectContaining({
          tabs: [name],
          active: name,
        }),
      ),
    );
  });

  it('reports an upload failure until dismissed, and opens a file on a single card click', async () => {
    mockedUploadProjectFiles.mockRejectedValueOnce(new Error('storage offline'));
    const onTabsStateChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[baseFile()]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={onTabsStateChange}
      />,
      { wrapper: ToastProvider },
    );

    fireEvent.change(screen.getByTestId('design-files-upload-input'), {
      target: { files: [new File(['mock'], 'mock.png', { type: 'image/png' })] },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Could not upload');
      expect(screen.getByRole('alert').textContent).not.toContain('storage offline');
    });

    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();

    // Images render as masonry cards; a single click on the thumb opens the
    // file in a workspace tab (there is no in-panel preview pane to land in).
    const row = screen.getByTestId('design-file-row-mock.png');
    const thumbButton = row.querySelector<HTMLButtonElement>('.df-card-thumb');
    if (!thumbButton) throw new Error('Could not find file thumb button');
    fireEvent.click(thumbButton);

    await waitFor(() =>
      expect(onTabsStateChange).toHaveBeenCalledWith(
        expect.objectContaining({ active: 'mock.png' }),
      ),
    );
  });

  it('keeps partial upload failures visible after a successful file opens', async () => {
    mockedUploadProjectFiles.mockResolvedValueOnce({
      uploaded: [
        {
          path: 'uploaded.png',
          name: 'uploaded.png',
          kind: 'image',
          size: 1024,
        },
      ],
      failed: [{ name: 'failed.png', error: 'permission denied' }],
      error: 'permission denied',
    });

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[baseFile({ name: 'uploaded.png', path: 'uploaded.png' })]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
      { wrapper: ToastProvider },
    );

    fireEvent.change(screen.getByTestId('design-files-upload-input'), {
      target: {
        files: [
          new File(['uploaded'], 'uploaded.png', { type: 'image/png' }),
          new File(['failed'], 'failed.png', { type: 'image/png' }),
        ],
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Upload complete: 1 succeeded; 1 failed.');
      expect(screen.getByRole('alert').textContent).not.toContain('permission denied');
    });
  });

  it('starts Design Files navigation fresh when switching projects', async () => {
    const baseProps: React.ComponentProps<typeof FileWorkspace> = {
      projectId: 'project-a',
      projectKind: 'prototype',
      files: [
        workspaceFile('assets/logo.png'),
        workspaceFile('top.html'),
      ],
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      isDeck: false,
      tabsState: { tabs: [], active: null },
      onTabsStateChange: vi.fn(),
    };

    const { container, rerender } = render(<FileWorkspace {...baseProps} />);

    // Folder rows live behind the Folders category tab (the default tab is
    // Pages whenever HTML files exist at the current level).
    fireEvent.click(screen.getByTestId('design-files-tab-folders'));
    fireEvent.click(container.querySelector('.df-dir-row .df-row-name-btn')!);
    expect(container.querySelector('.df-breadcrumb-current')?.textContent).toBe('assets');

    await act(async () => {
      rerender(
        <FileWorkspace
          {...baseProps}
          projectId="project-b"
          files={[
            workspaceFile('beta-assets/logo.png'),
            workspaceFile('home.html'),
          ]}
        />,
      );
      // The new project's HTML rows wait for its preview-status answer.
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });

    // #5517: the breadcrumb root falls back to designFiles.crumbs ("Project")
    // instead of the removed workspace.allProjectFiles label.
    expect(container.querySelector('.df-breadcrumb-current')?.textContent).toBe('Task');
    expect(screen.getByTestId('design-file-row-home.html')).toBeTruthy();
  });

  it('drops the previous project folders when switching, before the new fetch resolves', async () => {
    const folder = (path: string): ProjectFolder => ({
      name: path.split('/').pop() ?? path,
      path,
      type: 'dir',
      size: 0,
      mtime: 1700000000,
    });
    const mockedFolders = vi.mocked(fetchProjectFolders);
    // project-a has an empty persisted folder; project-b's fetch stays pending.
    // (One-time values take precedence over the factory default `[]`; no reset,
    // so later tests keep that default.)
    mockedFolders.mockResolvedValueOnce([folder('assets')]);
    mockedFolders.mockReturnValueOnce(new Promise<ProjectFolder[]>(() => {}));

    const baseProps: React.ComponentProps<typeof FileWorkspace> = {
      projectId: 'project-a',
      projectKind: 'prototype',
      files: [],
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      isDeck: false,
      tabsState: { tabs: [], active: null },
      onTabsStateChange: vi.fn(),
    };
    const { container, rerender } = render(<FileWorkspace {...baseProps} />);
    // project-a's empty folder shows once its fetch resolves.
    await waitFor(() => {
      expect(
        [...container.querySelectorAll('.df-dir-row .df-row-name')].some(
          (e) => e.textContent === 'assets',
        ),
      ).toBe(true);
    });

    // Switch to project-b; its folder fetch is still pending. The previous
    // project's 'assets' folder must be gone immediately (reset synchronously),
    // not linger and suppress the new project's empty state.
    designFilesPanelRenders.length = 0;
    rerender(<FileWorkspace {...baseProps} projectId="project-b" files={[]} />);
    expect(
      [...container.querySelectorAll('.df-dir-row .df-row-name')].some(
        (e) => e.textContent === 'assets',
      ),
    ).toBe(false);

    // The reset happens during render, not in an effect — so the new panel's
    // FIRST render (and every render thereafter) already sees zero folders.
    // An effect-based reset would let project-b's first render observe the
    // stale 'assets' folder before the effect cleared it; RTL's post-rerender
    // DOM check above can't catch that frame, this can.
    const projectBRenders = designFilesPanelRenders.filter((r) => r.projectId === 'project-b');
    expect(projectBRenders.length).toBeGreaterThan(0);
    expect(projectBRenders.every((r) => r.folderCount === 0)).toBe(true);
  });

  it('reports successful retry after a failed upload', async () => {
    mockedUploadProjectFiles
      .mockRejectedValueOnce(new Error('storage offline'))
      .mockResolvedValueOnce({
        uploaded: [
          {
            path: 'retry.png',
            name: 'retry.png',
            kind: 'image',
            size: 1024,
          },
        ],
        failed: [],
      });

    const onRefreshFiles = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[baseFile({ name: 'retry.png', path: 'retry.png' })]}
        liveArtifacts={[]}
        onRefreshFiles={onRefreshFiles}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
      { wrapper: ToastProvider },
    );

    const input = screen.getByTestId('design-files-upload-input');
    fireEvent.change(input, {
      target: { files: [new File(['failed'], 'failed.png', { type: 'image/png' })] },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Could not upload');
    });

    fireEvent.change(input, {
      target: { files: [new File(['retry'], 'retry.png', { type: 'image/png' })] },
    });

    await waitFor(() => expect(onRefreshFiles).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Upload complete: 1 succeeded; 0 failed.')).toBeTruthy();
  });

  it('falls back to the browser file list when a dragged entry cannot be read', async () => {
    const fallbackFile = new File(['mock'], 'fallback.png', { type: 'image/png' });
    const onUploadFiles = vi.fn();
    const { container } = await renderDesignFilesPanel({ onUploadFiles });

    fireEvent.drop(container.querySelector('.df-body')!, {
      dataTransfer: unreadableDropDataTransfer([fallbackFile]),
    });

    await waitFor(() => expect(onUploadFiles).toHaveBeenCalledWith([fallbackFile]));
    expect(screen.queryByTestId('upload-error-banner')).toBeNull();
  });

  it('uploads files pasted from the clipboard in Design Files', async () => {
    const pastedFile = new File(['mock'], 'clipboard.png', { type: 'image/png' });
    const onUploadFiles = vi.fn();
    const onClearUploadError = vi.fn();
    await renderDesignFilesPanel({ onUploadFiles, onClearUploadError });

    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: {
        files: [pastedFile],
        items: [],
      },
    });

    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onClearUploadError).toHaveBeenCalledTimes(1);
    expect(onUploadFiles).toHaveBeenCalledWith([pastedFile]);
  });

  it('does not steal clipboard files from text inputs', async () => {
    const pastedFile = new File(['mock'], 'clipboard.png', { type: 'image/png' });
    const onUploadFiles = vi.fn();
    await renderDesignFilesPanel({ onUploadFiles });
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);

    try {
      const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [pastedFile],
          items: [],
        },
      });
      textarea.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(onUploadFiles).not.toHaveBeenCalled();
    } finally {
      textarea.remove();
    }
  });

  it('shows a recoverable read error when a dragged entry disappears before import', async () => {
    const onUploadFiles = vi.fn();
    const { container } = await renderDesignFilesPanel({ onUploadFiles });

    fireEvent.drop(container.querySelector('.df-body')!, {
      dataTransfer: unreadableDropDataTransfer(),
    });

    await waitFor(() => {
      expect(screen.getByTestId('upload-error-banner').textContent).toContain(
        'Could not read one or more dropped files or folders',
      );
    });
    expect(onUploadFiles).not.toHaveBeenCalled();
  });

  it('keeps the design-files control outside the scrolling tabs and preserves the workspace when hidden', async () => {
    const props = {
      projectId: 'collapse-test', projectKind: 'prototype' as const,
      files: [], liveArtifacts: [], onRefreshFiles: vi.fn(), isDeck: false,
      tabsState: { tabs: [], active: null }, onTabsStateChange: vi.fn(),
      designFilesControl: <button>Collapse design files</button>,
    };
    const { rerender } = render(<FileWorkspace {...props} />);
    const workspace = screen.getByTestId('file-workspace');
    const tabs = workspace.querySelector('.ws-tabs-bar');
    const control = screen.getByRole('button', { name: 'Collapse design files' });
    expect(workspace.querySelector('.ws-tabs-actions')?.lastElementChild).toBe(control);
    expect(tabs?.contains(control)).toBe(false);
    rerender(<FileWorkspace {...props} collapsed designFilesControl={null} />);
    expect(screen.getByTestId('file-workspace')).toBe(workspace);
    expect(workspace).toHaveAttribute('aria-hidden', 'true');
    expect(workspace.querySelector('.ws-tabs-bar')).toBe(tabs);
    rerender(<FileWorkspace {...props} />);
    expect(workspace).not.toHaveAttribute('aria-hidden');
    expect(workspace.querySelector('.ws-tabs-bar')).toBe(tabs);
  });

  it('hides the workspace focus control while the chat pane is open', async () => {
    const markup = renderToStaticMarkup(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode={false}
        onFocusModeChange={vi.fn()}
      />,
    );

    // Shared-task focus mode retains its chat restore control only while focused.
    expect(markup).not.toContain('data-testid="workspace-focus-toggle"');
  });

  it('pins the exit control to the RIGHT of the tab bar while focused', async () => {
    const markup = renderToStaticMarkup(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode
        onFocusModeChange={vi.fn()}
      />,
    );

    expect(markup).toContain('class="ws-tabs-shell ');
    expect(markup).toContain('data-testid="workspace-focus-toggle"');
    const document = new DOMParser().parseFromString(markup, 'text/html');
    const expand = document.querySelector('[data-testid="workspace-focus-toggle"]')!;
    const tabBar = document.querySelector('.ws-tabs-bar')!;
    expect(expand.compareDocumentPosition(tabBar) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(document.querySelector('.ws-tabs-actions')?.contains(expand)).toBe(true);
    expect(expand.textContent).toBe('Exit full view');
    expect(expand.querySelector('svg')).not.toBeNull();
    expect(document.querySelector('[data-testid="workspace-back-divider"]')).toBeNull();
  });

  it('keeps the pages switcher before opened file tabs', async () => {
    const markup = renderToStaticMarkup(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('artifact.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['artifact.html'], active: 'artifact.html' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    expect(new DOMParser().parseFromString(markup, 'text/html').querySelector('.ws-tabs-bar')).not.toBeNull();
    expect(markup).toMatch(
      /role="tablist"[\s\S]*data-testid="design-files-tab"[\s\S]*artifact\.html/,
    );
  });

  it('labels the workspace control as exit full view while focused', async () => {
    const markup = renderToStaticMarkup(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode
        onFocusModeChange={vi.fn()}
      />,
    );

    expect(markup).toContain('Exit full view');
  });

  it('omits the back control and divider for a read-only viewer', async () => {
    const onFocusModeChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode
        onFocusModeChange={onFocusModeChange}
        viewerOnly
      />,
    );

    expect(screen.queryByRole('button', { name: 'Back to tasks' })).toBeNull();
    expect(screen.queryByTestId('workspace-focus-toggle')).toBeNull();
    expect(screen.queryByTestId('workspace-back-divider')).toBeNull();
    expect(onFocusModeChange).not.toHaveBeenCalled();
  });

  it('expands the personal-project chat directly without returning to projects', async () => {
    const onFocusModeChange = vi.fn();

    const { rerender } = render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode={false}
        onFocusModeChange={onFocusModeChange}
        personalProject
      />,
    );

    expect(screen.queryByTestId('workspace-focus-toggle')).toBeNull();
    rerender(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        focusMode
        onFocusModeChange={onFocusModeChange}
        personalProject
      />,
    );

    const control = screen.getByTestId('workspace-focus-toggle');
    expect(control.getAttribute('aria-label')).toBe('Exit full view');
    expect(control.getAttribute('title')).toBe('Exit full view');
    expect(control.getAttribute('data-tooltip')).toBe('Exit full view');
    expect(screen.queryByRole('button', { name: 'Back to tasks' })).toBeNull();
    expect(screen.queryByTestId('workspace-back-popover')).toBeNull();
    fireEvent.click(control);
    expect(onFocusModeChange).toHaveBeenCalledTimes(1);
    expect(onFocusModeChange).toHaveBeenCalledWith(false);
  });

});

describe('FileWorkspace launcher tab creation', () => {
  it('deletes a remembered tab when its HTML is a compiled module entry', async () => {
    vi.mocked(fetchProjectHtmlPreviewStatus).mockResolvedValue({
      status: { 'module-entry.html': true, 'ordinary.html': false },
      moduleHtml: { 'module-entry.html': true, 'ordinary.html': false },
      multiViewHtml: {},
    });
    const onTabsStateChange = vi.fn();
    function Harness() {
      const [state, setState] = useState<OpenTabsState>({
        tabs: ['module-entry.html', 'ordinary.html'],
        active: 'module-entry.html',
      });
      return (
        <FileWorkspace
          projectId="module-entry-tabs"
          projectKind="prototype"
          files={['module-entry.html', 'ordinary.html'].map(name => workspaceFile(name))}
          liveArtifacts={[]}
          isDeck={false}
          onRefreshFiles={vi.fn()}
          tabsState={state}
          onTabsStateChange={next => {
            setState(next);
            onTabsStateChange(next);
          }}
        />
      );
    }
    render(<Harness />);

    await waitFor(() => expect(onTabsStateChange).toHaveBeenCalledWith({
      tabs: ['ordinary.html'],
      active: 'ordinary.html',
    }));
    expect(screen.queryByRole('tab', { name: /module-entry\.html/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /ordinary\.html/ }).getAttribute('aria-selected')).toBe('true');
    expect(fetchProjectHtmlPreviewStatus).toHaveBeenCalledWith(
      'module-entry-tabs',
      ['module-entry.html', 'ordinary.html'],
      expect.anything(),
    );
  });

  it('does not reopen a remembered module tab while the routed file is removed', async () => {
    vi.mocked(fetchProjectHtmlPreviewStatus).mockResolvedValue({
      status: { 'module-entry.html': true, 'ordinary.html': false },
      moduleHtml: { 'module-entry.html': true, 'ordinary.html': false },
      multiViewHtml: {},
    });
    const onTabsStateChange = vi.fn();
    function Harness({ openNonce }: { openNonce: number }) {
      const [state, setState] = useState<OpenTabsState>({
        tabs: ['ordinary.html'],
        active: null,
      });
      return (
        <FileWorkspace
          projectId="module-entry-route-tabs"
          projectKind="prototype"
          files={['module-entry.html', 'ordinary.html'].map(name => workspaceFile(name))}
          liveArtifacts={[]}
          isDeck={false}
          onRefreshFiles={vi.fn()}
          openRequest={{ name: 'module-entry.html', nonce: openNonce }}
          tabsState={state}
          onTabsStateChange={next => {
            setState(next);
            onTabsStateChange(next);
          }}
        />
      );
    }
    const { rerender } = render(<Harness openNonce={1} />);

    await waitFor(() => expect(onTabsStateChange).toHaveBeenCalledWith({
      tabs: ['ordinary.html'],
      active: 'ordinary.html',
    }));
    const stateUpdateCountAfterCleanup = onTabsStateChange.mock.calls.length;
    rerender(<Harness openNonce={2} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(onTabsStateChange).toHaveBeenCalledTimes(stateUpdateCountAfterCleanup);
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: ['ordinary.html'],
      active: 'ordinary.html',
    });
    expect(screen.queryByRole('tab', { name: /module-entry\.html/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /ordinary\.html/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('closes missing file URL previews while retaining web and ordinary file tab state', async () => {
    const onTabsStateChange = vi.fn();
    function Harness({ generation }: { generation: number }) {
      const [state, setState] = useState<OpenTabsState>({
        tabs: ['ordinary.html'],
        active: '__browser__:1',
        browserTabs: [
          { id: '__browser__:1', label: 'Offline HTML', url: 'file:///tmp/offline%20missing.html' },
          { id: '__browser__:2', label: 'Web preview', url: 'https://example.test/' },
        ],
      });
      return <FileWorkspace projectId="restored-offline-file-tabs" projectKind="prototype"
        files={generation > 0 ? [workspaceFile('ordinary.html')] : []} liveArtifacts={[]} isDeck={false}
        onRefreshFiles={vi.fn()} tabsState={state} onTabsStateChange={next => {
          setState(next);
          onTabsStateChange(next);
        }} filesGeneration={generation} />;
    }
    vi.mocked(checkOfflinePreviewFileExists).mockResolvedValue(false);
    render(<Harness generation={1} />);
    await waitFor(() => expect(onTabsStateChange).toHaveBeenCalledWith({
      tabs: ['ordinary.html'], active: '__browser__:2',
      browserTabs: [{ id: '__browser__:2', label: 'Web preview', url: 'https://example.test/' }],
    }));
    expect(checkOfflinePreviewFileExists).toHaveBeenCalledExactlyOnceWith(
      'restored-offline-file-tabs', 'file:///tmp/offline%20missing.html', null, expect.any(AbortSignal),
    );
    expect(screen.queryByRole('tab', { name: 'file:///tmp/offline%20missing.html' })).toBeNull();
  });

  it('disambiguates matching file tabs and shows the path and category on hover', async () => {
    const tabs = ['v1/pages/home.html', 'v2/pages/home.html', 'notes/home.md', 'assets/logo.svg'];
    const files = tabs.map(name => name.endsWith('.svg')
      ? { ...workspaceFile(name), kind: 'sketch' as const, mime: 'image/svg+xml' }
      : workspaceFile(name));
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<FileWorkspace projectId="tab-labels" projectKind="prototype" files={files}
      liveArtifacts={[]} isDeck={false} onRefreshFiles={vi.fn()}
      tabsState={{ tabs, active: DESIGN_FILES_TAB }} onTabsStateChange={vi.fn()} />);
    const open = Array.from(container.querySelectorAll('[role="tab"]'))
      .filter(tab => tabs.includes(tab.getAttribute('aria-label') ?? ''));
    expect(open.map(tab => tab.querySelector('.ws-tab-label')?.textContent)).toEqual([
      'v1/pages/home.html', 'v2/pages/home.html', 'home.md', 'logo',
    ]);
    expect(open[3]?.getAttribute('data-tooltip')).toBe('assets/logo.svg · Images');
  });

  function TabInteractionHarness() {
    const [state, setState] = useState<OpenTabsState>({ tabs: ['a.html', 'b.html', 'c.html'], active: 'b.html' });
    return <FileWorkspace projectId="tab-interaction-test" projectKind="prototype"
      files={['a.html', 'b.html', 'c.html'].map(name => workspaceFile(name))}
      liveArtifacts={[]} isDeck={false} onRefreshFiles={vi.fn()}
      tabsState={state} onTabsStateChange={setState} />;
  }

  it('closes toward the right, reopens at the former position, and returns to Design Files after the final close', async () => {
    render(<TabInteractionHarness />);
    const fileTab = screen.getByRole('tab', { name: /b\.html/ });
    expect(fileTab.querySelector('.ws-tab-label')?.textContent).toBe('b');
    expect(fileTab.getAttribute('title')).toBe('b.html');
    fireEvent.click(within(fileTab).getByRole('button', { name: 'Close tab' }));
    expect(screen.getByRole('tab', { name: /c\.html/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });
    expect(within(screen.getByRole('tablist', { name: 'Pages' })).getAllByRole('tab').map(tab => tab.dataset.fileTabId)).toEqual([DESIGN_FILES_TAB, 'a.html', 'b.html', 'c.html']);
    expect(screen.getByRole('tab', { name: /b\.html/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.contextMenu(screen.getByRole('tab', { name: /b\.html/ }), { clientX: 100, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close all tabs' }));
    await waitFor(() => expect(within(screen.getByRole('tablist', { name: 'Pages' })).getAllByRole('tab')).toHaveLength(1));
    expect(screen.getByTestId('design-files-tab').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the active file when closing another tab and never converts a vertical wheel gesture', async () => {
    const { container } = render(<TabInteractionHarness />);
    fireEvent.click(within(screen.getByRole('tab', { name: /a\.html/ })).getByRole('button', { name: 'Close tab' }));
    expect(screen.getByRole('tab', { name: /b\.html/ }).getAttribute('aria-selected')).toBe('true');
    const bar = container.querySelector<HTMLElement>('.ws-tabs-bar')!;
    Object.defineProperties(bar, { clientWidth: { value: 200 }, scrollWidth: { value: 600 } });
    const event = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    bar.dispatchEvent(event);
    expect(bar.scrollLeft).toBe(0);
    expect(event.defaultPrevented).toBe(false);
  });

  it('renders a team HTML preview using the confirmed workspace list without waiting for another file list', async () => {
    const projectId = 'preview-with-confirmed-files';
    const file = workspaceFile('pages/index.html');
    const assetPath = 'images/hero.png';
    const files = [file, { ...workspaceFile(assetPath), kind: 'image' as const, mime: 'image/png' }];
    mockedFetchProjectFileText.mockResolvedValue(
      '<html><body><h1>Workspace preview</h1><img src="/images/hero.png"></body></html>',
    );
    let resolveFileList!: (response: Response) => void;
    const fileListResponse = new Promise<Response>(resolve => { resolveFileList = resolve; });
    const readFiles = vi.fn(() => fileListResponse);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === `/api/projects/${projectId}/files`) return readFiles();
      return Response.json({ deployments: [] });
    }));

    try {
      render(
        <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
          <FileWorkspace
            projectId={projectId}
            projectKind="prototype"
            files={files}
            previewProjectFiles={files}
            liveArtifacts={[]}
            isDeck={false}
            onRefreshFiles={vi.fn()}
            tabsState={{ tabs: [file.name], active: file.name }}
            onTabsStateChange={vi.fn()}
          />
        </CollabProvider>,
      );
      await waitFor(() => {
        const frame = screen.getByTestId('artifact-preview-frame');
        expect(frame.getAttribute('srcdoc')).toContain(`/api/projects/${projectId}/raw/${assetPath}`);
      });
      expect(readFiles).not.toHaveBeenCalled();
    } finally {
      await act(async () => resolveFileList(Response.json({ files })));
    }
  });

  it('keeps the active HTML preview full-sized and prewarms file revisions across Design Files round-trips', async () => {
    const file = workspaceFile('artifact.html');
    mockedFetchProjectFileText
      .mockResolvedValueOnce('<html><body>First revision</body></html>')
      .mockResolvedValue('<html><body>Second revision</body></html>');

    function Harness() {
      const [mtime, setMtime] = useState(file.mtime);
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: [file.name],
        active: file.name,
      });
      return (
        <>
          <button type="button" data-testid="advance-artifact-revision" onClick={() => setMtime(2_000_000_000)}>
            advance revision
          </button>
          <IframeKeepAliveProvider>
            <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
              <FileWorkspace
                projectId="project-1"
                projectKind="prototype"
                files={[{ ...file, mtime }]}
                liveArtifacts={[]}
                onRefreshFiles={vi.fn()}
                isDeck={false}
                tabsState={tabsState}
                onTabsStateChange={setTabsState}
              />
            </CollabProvider>
          </IframeKeepAliveProvider>
        </>
      );
    }

    const { container } = render(<Harness />);
    const firstFrame = await waitFor(() => {
      const frame = screen.getByTestId('artifact-preview-frame');
      expect(frame.getAttribute('srcdoc')).toContain('First revision');
      return frame;
    });
    const retainedViewer = screen.getByTestId('retained-file-viewer');
    expect(retainedViewer.style.display).toBe('flex');

    for (let round = 0; round < 10; round += 1) {
      fireEvent.click(screen.getByTestId('design-files-tab'));
      expect(screen.getByTestId('retained-file-viewer')).toBe(retainedViewer);
      expect(retainedViewer.getAttribute('aria-hidden')).toBe('true');
      expect(retainedViewer.hasAttribute('inert')).toBe(true);
      expect(retainedViewer.hasAttribute('hidden')).toBe(false);
      expect(retainedViewer.style.display).toBe('flex');
      expect(retainedViewer.style.position).toBe('absolute');
      expect(retainedViewer.style.inset).toBe('0px');
      expect(retainedViewer.style.width).toBe('100%');
      expect(retainedViewer.style.height).toBe('100%');
      expect(retainedViewer.style.opacity).toBe('0');
      expect(retainedViewer.style.visibility).toBe('');
      expect(container.querySelector('.iframe-keep-alive-pool iframe')).toBeNull();

      if (round === 0) {
        fireEvent.click(screen.getByTestId('advance-artifact-revision'));
        await waitFor(() => expect(firstFrame.getAttribute('srcdoc')).toContain('Second revision'));
      }

      const prewarmedSrcDoc = firstFrame.getAttribute('srcdoc');

      fireEvent.click(screen.getByRole('tab', { name: /artifact\.html/i }));
      expect(screen.getByTestId('artifact-preview-frame')).toBe(firstFrame);
      expect(screen.getByTestId('retained-file-viewer')).toBe(retainedViewer);
      expect(retainedViewer.style.display).toBe('flex');
      expect(retainedViewer.style.opacity).toBe('');
      expect(retainedViewer.style.visibility).toBe('');
      expect(retainedViewer.hasAttribute('inert')).toBe(false);
      expect(firstFrame.getAttribute('srcdoc')).toBe(prewarmedSrcDoc);
    }

    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2);
  });

  it('keeps warmed HTML preview frames connected while switching between files', async () => {
    const alpha = workspaceFile('alpha.html');
    const beta = workspaceFile('beta.html');
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: [alpha.name, beta.name],
        active: alpha.name,
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={[alpha, beta]}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    const { container } = render(<Harness />);
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(1));
    const alphaFrame = screen.getByTestId('artifact-preview-frame');

    fireEvent.click(screen.getByRole('tab', { name: /beta\.html/i }));
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2));
    const betaFrame = screen.getByTestId('artifact-preview-frame');
    expect(betaFrame).not.toBe(alphaFrame);
    expect(container.querySelector('.iframe-keep-alive-pool iframe')).toBeNull();
    expect(document.body.contains(alphaFrame)).toBe(true);
    const retainedAfterBeta = screen.getAllByTestId('retained-file-viewer');
    expect(retainedAfterBeta.map((viewer) => viewer.getAttribute('data-file-name'))).toEqual([
      alpha.name,
      beta.name,
    ]);

    fireEvent.click(screen.getByRole('tab', { name: /alpha\.html/i }));
    expect(screen.getByTestId('artifact-preview-frame')).toBe(alphaFrame);
    expect(container.querySelector('.iframe-keep-alive-pool iframe')).toBeNull();
    expect(document.body.contains(betaFrame)).toBe(true);
    expect(screen.getAllByTestId('retained-file-viewer')).toEqual(retainedAfterBeta);
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2);
  });

  it('reopens a loaded published preview from the iframe pool without probing raw assets', async () => {
    const file = workspaceFile('index.html');
    const source = '<html><body><script src="./app.js"></script>Published page</body></html>';
    const cacheKey = `project-1\0${file.name}${publishedReadonlyPreview.PUBLISHED_READONLY_PREVIEW_KEY}scope:srcdoc`;
    const preview = {
      taskId: 'project-1',
      url: '/api/projects/project-1/preview/scope/index.html',
      version: 1,
      expiresAt: Date.now() + 60_000,
      entryRevision: file,
      cacheKey,
      document: { source, srcDoc: source },
    };
    vi.spyOn(publishedReadonlyPreview, 'usePublishedReadonlyPreview').mockReturnValue({
      preview,
      pending: false,
    });
    mockedFetchProjectFileText.mockResolvedValue(source);
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const workspaceContext = teamContext('workspace-a', 'member-a');

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: [file.name],
        active: file.name,
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(workspaceContext)}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={[file]}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    // jsdom lacks moveBefore. The live Electron check verifies that Chromium
    // preserves the browsing context when the pooled element moves.
    const moveBefore = vi.fn(function (this: HTMLElement, node: Node, before: Node | null) {
      this.insertBefore(node, before);
    });
    Object.defineProperty(HTMLElement.prototype, 'moveBefore', { configurable: true, value: moveBefore });
    try {
      render(<Harness />);
      const frame = await screen.findByTestId('artifact-preview-frame');
      expect(frame.getAttribute('srcdoc')).toContain('Published page');
      fireEvent.load(frame);
      expect(screen.queryByTestId('artifact-preview-first-load')).toBeNull();
      fireEvent.click(within(screen.getByRole('tab', { name: /index\.html/i })).getByRole('button', { name: /close tab/i }));
      expect(screen.queryByRole('tab', { name: /index\.html/i })).toBeNull();
      expect(frame.closest('.iframe-keep-alive-pool')).not.toBeNull();

      const row = await screen.findByTestId('design-file-row-index.html');
      fireEvent.click(within(row).getAllByRole('button')[0]!);

      expect(await screen.findByTestId('artifact-preview-frame')).toBe(frame);
      expect(screen.queryByTestId('artifact-preview-first-load')).toBeNull();
      expect(fetchMock.mock.calls.some(args => String(args[0]).includes('previewAssetCheck'))).toBe(false);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'moveBefore');
    }
  });

  it('keeps fullscreen and preserves the page sidebar while switching HTML files', async () => {
    const files = ['alpha.html', 'beta.html'].map(workspaceFile);
    let resolveBetaSource!: (source: string) => void;
    const betaSource = new Promise<string>(resolve => { resolveBetaSource = resolve; });
    mockedFetchProjectFileText.mockImplementation(async (_projectId, name) => (
      name === 'beta.html' ? betaSource : '<html><body>alpha.html</body></html>'
    ));

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({ tabs: ['alpha.html'], active: 'alpha.html' });
      return (
        <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
          <FileWorkspace projectId="project-1" projectKind="prototype" files={files}
            liveArtifacts={[]} onRefreshFiles={vi.fn()} isDeck={false}
            tabsState={tabsState} onTabsStateChange={setTabsState} />
        </CollabProvider>
      );
    }

    let fullscreenElement: HTMLElement | null = null;
    const requestFullscreen = vi.fn(function (this: HTMLElement) {
      fullscreenElement = this;
      return Promise.resolve();
    });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: requestFullscreen });
    try {
      render(<Harness />);
      fireEvent.click(await screen.findByRole('button', { name: 'More' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /Fullscreen preview/i }));
      const currentFrame = () => document.querySelector<HTMLIFrameElement>('.present-overlay iframe');
      await waitFor(() => expect(currentFrame()).not.toBeNull());
      const fullscreenHost = fullscreenElement;
      expect(fullscreenHost).toContainElement(currentFrame());
      const alphaFrame = currentFrame();
      fireEvent(window, new MessageEvent('message', {
        source: alphaFrame?.contentWindow,
        data: { type: 'od:preview-open-file', fileName: 'beta.html' },
      }));

      await waitFor(() => expect(screen.getByRole('tab', { name: /beta\.html/i })).toHaveAttribute('aria-selected', 'true'));
      const expand = await screen.findByRole('button', { name: 'Expand menu' });
      expect(fullscreenHost).toContainElement(document.querySelector('.present-stage'));
      expect(currentFrame()).toBeNull();
      expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible();
      resolveBetaSource('<html><body>beta.html</body></html>');
      await waitFor(() => expect(currentFrame()).not.toBeNull());
      expect(screen.queryByRole('complementary', { name: 'Pages' })).toBeNull();
      fireEvent.click(expand);
      const sidebar = () => screen.getByRole('complementary', { name: 'Pages' });
      expect(sidebar()).toHaveAttribute('data-preview-page-sidebar');
      expect(sidebar().nextElementSibling).toHaveClass('present-stage');
      expect(within(sidebar()).getByRole('button', { name: 'beta.html' })).toHaveAttribute('aria-current', 'page');
      fireEvent.click(within(sidebar()).getByRole('button', { name: 'alpha.html' }));
      await waitFor(() => expect(screen.getByRole('tab', { name: /alpha\.html/i })).toHaveAttribute('aria-selected', 'true'));
      await waitFor(() => expect(currentFrame()).not.toBeNull());
      expect(fullscreenElement).toBe(fullscreenHost);
      expect(fullscreenHost).toContainElement(currentFrame());
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
      const selected = within(sidebar()).getByRole('button', { name: 'alpha.html', current: 'page' });
      expect(selected).toHaveFocus();
      fireEvent.keyDown(selected, { key: 'ArrowDown' });
      const nextPage = await screen.findByRole('button', { name: 'beta.html', current: 'page' });
      expect(nextPage).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Collapse menu' }));
      expect(screen.queryByRole('complementary', { name: 'Pages' })).toBeNull();
      expect(fullscreenElement).toBe(fullscreenHost);

      fullscreenElement = null;
      fireEvent(document, new Event('fullscreenchange'));
      expect(currentFrame()).toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement');
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
    }
  });

  it('evicts the fourth HTML tab without reattaching the three surviving preview frames', async () => {
    const files = ['alpha.html', 'beta.html', 'gamma.html', 'delta.html'].map(workspaceFile);
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: files.map((file) => file.name),
        active: 'alpha.html',
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: /beta\.html/i }));
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('tab', { name: /gamma\.html/i }));
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(3));
    const survivingFrames = ['beta.html', 'gamma.html'].map((name) => (
      document.querySelector(`iframe[title="${name}"][data-od-render-mode="url-load"]`)
    ));
    expect(survivingFrames.every(Boolean)).toBe(true);
    const appendSpy = vi.spyOn(Node.prototype, 'appendChild');

    fireEvent.click(screen.getByRole('tab', { name: /delta\.html/i }));
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(document.querySelector('iframe[title="alpha.html"]')).toBeNull());

    for (const [index, name] of ['beta.html', 'gamma.html'].entries()) {
      const frame = survivingFrames[index];
      expect(document.querySelector(
        `iframe[title="${name}"][data-od-render-mode="url-load"]`,
      )).toBe(frame);
      expect(appendSpy.mock.calls.filter(([node]) => node === frame)).toHaveLength(0);
    }
  });

  it('deletes the active HTML viewer without reattaching a surviving warm iframe', async () => {
    const alpha = workspaceFile('alpha.html');
    const beta = workspaceFile('beta.html');
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));

    function Harness({ files, generation }: { files: ProjectFile[]; generation: number }) {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: [alpha.name, beta.name],
        active: alpha.name,
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              filesGeneration={generation}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    const { rerender } = render(<Harness files={[alpha, beta]} generation={1} />);
    await waitFor(() => expect(document.querySelector(
      'iframe[title="alpha.html"][data-od-render-mode="url-load"]',
    )).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /beta\.html/i }));
    await waitFor(() => expect(document.querySelector(
      'iframe[title="alpha.html"][data-od-render-mode="url-load"]',
    )).not.toBeNull());
    const alphaFrame = document.querySelector(
      'iframe[title="alpha.html"][data-od-render-mode="url-load"]',
    );
    expect(alphaFrame).not.toBeNull();
    const readsBeforeDelete = mockedFetchProjectFileText.mock.calls.length;
    const appendSpy = vi.spyOn(Node.prototype, 'appendChild');

    rerender(<Harness files={[alpha]} generation={2} />);

    await waitFor(() => expect(document.querySelector('iframe[title="beta.html"]')).toBeNull());
    expect(document.querySelector(
      'iframe[title="alpha.html"][data-od-render-mode="url-load"]',
    )).toBe(alphaFrame);
    expect(appendSpy.mock.calls.filter(([node]) => node === alphaFrame)).toHaveLength(0);
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(readsBeforeDelete);
  });

  it('keeps warmed HTML preview frames through equivalent context refreshes and transient empty file snapshots', async () => {
    const alphaName = 'alpha.html';
    const betaName = 'beta.html';
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));

    function Harness({
      active,
      files,
      tabs,
      workspaceContext,
      filesRefreshKey = 0,
    }: {
      active: string;
      files: ProjectFile[];
      tabs: string[];
      workspaceContext: WorkspaceCollabContext;
      filesRefreshKey?: number;
    }) {
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(workspaceContext)}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={{ tabs, active }}
              onTabsStateChange={vi.fn()}
              filesRefreshKey={filesRefreshKey}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    const workspaceContext = teamContext('workspace-a', 'member-a');
    const { rerender } = render(
      <Harness
        active={alphaName}
        files={[workspaceFile(alphaName), workspaceFile(betaName)]}
        tabs={[alphaName, betaName]}
        workspaceContext={workspaceContext}
      />,
    );
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(1));
    const alphaFrame = screen.getByTestId('artifact-preview-frame');

    rerender(
      <Harness
        active={betaName}
        files={[workspaceFile(alphaName), workspaceFile(betaName)]}
        tabs={[alphaName, betaName]}
        workspaceContext={{ ...workspaceContext }}
      />,
    );
    await waitFor(() => expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2));
    const betaFrame = screen.getByTestId('artifact-preview-frame');

    // Ambient workspace refreshes can briefly publish an empty file snapshot.
    // Open tabs are the durable witness that these files were not closed or
    // deleted, so both warmed iframe nodes must stay connected through it.
    rerender(
      <Harness
        active={betaName}
        files={[]}
        tabs={[alphaName, betaName]}
        workspaceContext={{ ...workspaceContext }}
      />,
    );
    expect(document.body.contains(alphaFrame)).toBe(true);
    expect(document.body.contains(betaFrame)).toBe(true);
    expect(alphaFrame.closest('[data-testid="retained-file-viewer"]')).not.toBeNull();
    expect(betaFrame.closest('[data-testid="retained-file-viewer"]')).not.toBeNull();
    expect(document.querySelector('.iframe-keep-alive-pool iframe')).toBeNull();

    rerender(
      <Harness
        active={alphaName}
        files={[workspaceFile(alphaName), workspaceFile(betaName)]}
        tabs={[alphaName, betaName]}
        workspaceContext={{ ...workspaceContext }}
      />,
    );
    expect(screen.getByTestId('artifact-preview-frame')).toBe(alphaFrame);
    expect(document.body.contains(betaFrame)).toBe(true);
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(2);

    // Removing a tab is an explicit permanent close/delete witness and must
    // still evict that viewer rather than retaining it forever.
    rerender(
      <Harness
        active={alphaName}
        files={[workspaceFile(alphaName), workspaceFile(betaName)]}
        tabs={[alphaName]}
        workspaceContext={{ ...workspaceContext }}
      />,
    );
    await waitFor(() => expect(document.querySelector('iframe[title="beta.html"]')).toBeNull());
    expect(screen.getByTestId('artifact-preview-frame')).toBe(alphaFrame);
  });

  it('evicts a deleted HTML viewer after a committed file refresh even when its tab persists', async () => {
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));
    const alphaName = 'alpha.html';
    const betaName = 'beta.html';
    const workspaceContext = teamContext('workspace-a', 'member-a');
    const tabs = [alphaName, betaName];

    function Harness({ files, refreshKey }: { files: ProjectFile[]; refreshKey: number }) {
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(workspaceContext)}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              filesRefreshKey={refreshKey}
              filesGeneration={refreshKey}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={{ tabs, active: alphaName }}
              onTabsStateChange={vi.fn()}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    const initialFiles = [workspaceFile(alphaName), workspaceFile(betaName)];
    const { rerender } = render(
      <Harness files={initialFiles} refreshKey={0} />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /beta\.html/i }));
    await waitFor(() => expect(document.querySelector('iframe[title="beta.html"]')).not.toBeNull());
    const betaFrame = document.querySelector('iframe[title="beta.html"]');

    // Authorization-scoped keep-alive keys append metadata after `beta.html:`.
    // A committed refresh that still contains the file must retain that frame.
    rerender(<Harness files={initialFiles} refreshKey={1} />);
    await waitFor(() => expect(document.querySelector('iframe[title="beta.html"]')).toBe(betaFrame));
    fireEvent.click(screen.getByRole('tab', { name: /alpha\.html/i }));

    rerender(<Harness files={[workspaceFile(alphaName)]} refreshKey={2} />);

    await waitFor(() => expect(document.querySelector('iframe[title="beta.html"]')).toBeNull());
    expect(screen.getByTestId('artifact-preview-frame').getAttribute('title')).toBe(alphaName);
  });

  describe('protected viewer deletion revalidation', () => {
    const fileName = 'page.html';
    const initialFiles = [workspaceFile(fileName)];

    function Harness({
      revalidatedFiles,
      onFresh,
      freshFailure = null,
      acceptedGeneration = 3,
      committedGeneration = acceptedGeneration,
    }: {
      revalidatedFiles: ProjectFile[];
      onFresh: (options?: { fresh?: boolean }) => void;
      freshFailure?: 'throw' | 'null' | null;
      acceptedGeneration?: number;
      committedGeneration?: number;
    }) {
      const [snapshot, setSnapshot] = useState({ files: initialFiles, generation: 1 });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <button
              type="button"
              data-testid="commit-r1-missing"
              onClick={() => setSnapshot({ files: [], generation: 2 })}
            >
              delete witness
            </button>
            <button
              type="button"
              data-testid="commit-later-missing"
              onClick={() => setSnapshot({ files: [], generation: 4 })}
            >
              later missing witness
            </button>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={snapshot.files}
              filesRefreshKey={7}
              filesGeneration={snapshot.generation}
              liveArtifacts={[]}
              onRefreshFiles={async (options) => {
                onFresh(options);
                if (options?.fresh) {
                  if (freshFailure === 'throw') throw new Error('fresh read failed');
                  if (freshFailure === 'null') return { acceptedGeneration: null };
                  setSnapshot({ files: revalidatedFiles, generation: committedGeneration });
                  return { acceptedGeneration };
                }
                return { acceptedGeneration: null };
              }}
              isDeck={false}
              tabsState={{ tabs: [fileName], active: fileName }}
              onTabsStateChange={vi.fn()}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    async function enterManualEdit() {
      const toggle = await screen.findByTestId('manual-edit-mode-toggle');
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
      await waitFor(() => {
        expect(screen.getByTestId('artifact-preview-frame').getAttribute('data-od-render-mode')).toBe('srcdoc');
      });
      return toggle;
    }

    it('purges a protected no-op editor only after the fresh R2 still reports it missing', async () => {
      mockedFetchProjectFileText.mockResolvedValue('<html><body>Page</body></html>');
      const onFresh = vi.fn();
      render(<Harness revalidatedFiles={[]} onFresh={onFresh} />);
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame');

      fireEvent.click(screen.getByTestId('commit-r1-missing'));

      await waitFor(() => expect(onFresh).toHaveBeenCalledWith({ fresh: true }));
      await waitFor(() => expect(document.body.contains(frame)).toBe(false));
    });

    it('keeps a successfully saved viewer when fresh R2 recreates it at the same refresh key', async () => {
      const initialSource = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      mockedFetchProjectFileText.mockResolvedValue(initialSource);
      let writes = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/projects/project-1/files') && init?.method === 'POST') {
          writes += 1;
          return new Response(JSON.stringify({ file: workspaceFile(fileName) }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/versions')) {
          return new Response(JSON.stringify({ versions: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/raw/page.html')) return new Response(initialSource, { status: 200 });
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchMock);
      const onFresh = vi.fn();
      render(<Harness revalidatedFiles={initialFiles} onFresh={onFresh} />);
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: frame.contentWindow,
          data: { type: 'od-edit-text-draft', id: 'copy', value: 'Edited copy' },
        }));
      });

      fireEvent.click(screen.getByTestId('commit-r1-missing'));

      await waitFor(() => expect(writes).toBe(1));
      await waitFor(() => expect(onFresh).toHaveBeenCalledWith({ fresh: true }));
      expect(document.body.contains(frame)).toBe(true);
    });

    it('does not let the save-triggered ordinary refresh adjudicate deletion before fresh R2 completes', async () => {
      const initialSource = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      mockedFetchProjectFileText.mockResolvedValue(initialSource);
      let resolveFresh!: () => void;
      const freshGate = new Promise<void>((resolve) => { resolveFresh = resolve; });
      const refreshCalls = vi.fn();

      function RacingHarness() {
        const [snapshot, setSnapshot] = useState({ files: initialFiles, generation: 1 });
        return (
          <IframeKeepAliveProvider>
            <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
              <button
                type="button"
                data-testid="commit-racing-r1-missing"
                onClick={() => setSnapshot({ files: [], generation: 2 })}
              >
                delete witness
              </button>
              <FileWorkspace
                projectId="project-1"
                projectKind="prototype"
                files={snapshot.files}
                filesRefreshKey={7}
                filesGeneration={snapshot.generation}
                liveArtifacts={[]}
                onRefreshFiles={async (options) => {
                  refreshCalls(options);
                  if (!options?.fresh) {
                    // applyManualEdit -> onFileSaved performs this cached
                    // refresh before safeExit resolves.
                    setSnapshot({ files: [], generation: 3 });
                    return { acceptedGeneration: 3 };
                  }
                  await freshGate;
                  setSnapshot({ files: initialFiles, generation: 4 });
                  return { acceptedGeneration: 4 };
                }}
                isDeck={false}
                tabsState={{ tabs: [fileName], active: fileName }}
                onTabsStateChange={vi.fn()}
              />
            </CollabProvider>
          </IframeKeepAliveProvider>
        );
      }

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/projects/project-1/files') && init?.method === 'POST') {
          return new Response(JSON.stringify({ file: workspaceFile(fileName) }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/versions')) {
          return new Response(JSON.stringify({ versions: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/raw/page.html')) return new Response(initialSource, { status: 200 });
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchMock);
      render(<RacingHarness />);
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: frame.contentWindow,
          data: { type: 'od-edit-text-draft', id: 'copy', value: 'Edited copy' },
        }));
      });

      fireEvent.click(screen.getByTestId('commit-racing-r1-missing'));

      await waitFor(() => expect(refreshCalls).toHaveBeenCalledWith(undefined));
      await waitFor(() => expect(refreshCalls).toHaveBeenCalledWith({ fresh: true }));
      expect(document.body.contains(frame)).toBe(true);

      await act(async () => { resolveFresh(); });
      await waitFor(() => expect(document.body.contains(frame)).toBe(true));
    });

    function FailedR2Harness({
      mode,
      ordinaryGate,
      freshGate,
      onRefresh,
    }: {
      mode: 'throw' | 'null';
      ordinaryGate: Promise<void>;
      freshGate: Promise<void>;
      onRefresh: (options?: { fresh?: boolean }) => void;
    }) {
      const [snapshot, setSnapshot] = useState({ files: initialFiles, generation: 1 });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <output data-testid="failed-r2-generation">{snapshot.generation}</output>
            <button
              type="button"
              data-testid="failed-r2-r1-missing"
              onClick={() => setSnapshot({ files: [], generation: 2 })}
            >
              R1 missing
            </button>
            <button
              type="button"
              data-testid="failed-r2-later-missing"
              onClick={() => setSnapshot({ files: [], generation: 4 })}
            >
              later missing
            </button>
            <button
              type="button"
              data-testid="failed-r2-later-present"
              onClick={() => setSnapshot({ files: initialFiles, generation: 4 })}
            >
              later present
            </button>
            <button
              type="button"
              data-testid="failed-r2-after-present-missing"
              onClick={() => setSnapshot({ files: [], generation: 5 })}
            >
              after present missing
            </button>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={snapshot.files}
              filesRefreshKey={7}
              filesGeneration={snapshot.generation}
              liveArtifacts={[]}
              onRefreshFiles={async (options) => {
                onRefresh(options);
                if (!options?.fresh) {
                  setSnapshot({ files: [], generation: 3 });
                  await ordinaryGate;
                  return { acceptedGeneration: 3 };
                }
                await freshGate;
                if (mode === 'throw') throw new Error('fresh read failed');
                return { acceptedGeneration: null };
              }}
              isDeck={false}
              tabsState={{ tabs: [fileName], active: fileName }}
              onTabsStateChange={vi.fn()}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    function stubManualEditSave(source: string) {
      mockedFetchProjectFileText.mockResolvedValue(source);
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/projects/project-1/files') && init?.method === 'POST') {
          return new Response(JSON.stringify({ file: workspaceFile(fileName) }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/versions')) {
          return new Response(JSON.stringify({ versions: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/raw/page.html')) return new Response(source, { status: 200 });
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }));
    }

    async function dirtyActiveViewer(frame: HTMLIFrameElement) {
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: frame.contentWindow,
          data: { type: 'od-edit-text-draft', id: 'copy', value: 'Edited copy' },
        }));
      });
    }

    it('waits beyond the pre-R2 save generation before a failed R2 can purge', async () => {
      const source = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      stubManualEditSave(source);
      let resolveOrdinary!: () => void;
      const ordinaryGate = new Promise<void>((resolve) => { resolveOrdinary = resolve; });
      const onRefresh = vi.fn();
      render(
        <FailedR2Harness
          mode="throw"
          ordinaryGate={ordinaryGate}
          freshGate={Promise.resolve()}
          onRefresh={onRefresh}
        />,
      );
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      await dirtyActiveViewer(frame);
      fireEvent.click(screen.getByTestId('failed-r2-r1-missing'));

      await waitFor(() => expect(screen.getByTestId('failed-r2-generation').textContent).toBe('3'));
      await act(async () => { resolveOrdinary(); });
      await waitFor(() => expect(onRefresh).toHaveBeenCalledWith({ fresh: true }));
      expect(document.body.contains(frame)).toBe(true);

      fireEvent.click(screen.getByTestId('failed-r2-later-missing'));
      await waitFor(() => expect(document.body.contains(frame)).toBe(false));
    });

    it('uses a later missing generation that overtakes an in-flight null R2', async () => {
      const source = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      stubManualEditSave(source);
      let resolveOrdinary!: () => void;
      let resolveFresh!: () => void;
      const ordinaryGate = new Promise<void>((resolve) => { resolveOrdinary = resolve; });
      const freshGate = new Promise<void>((resolve) => { resolveFresh = resolve; });
      const onRefresh = vi.fn();
      render(
        <FailedR2Harness
          mode="null"
          ordinaryGate={ordinaryGate}
          freshGate={freshGate}
          onRefresh={onRefresh}
        />,
      );
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      await dirtyActiveViewer(frame);
      fireEvent.click(screen.getByTestId('failed-r2-r1-missing'));

      await waitFor(() => expect(screen.getByTestId('failed-r2-generation').textContent).toBe('3'));
      await act(async () => { resolveOrdinary(); });
      await waitFor(() => expect(onRefresh).toHaveBeenCalledWith({ fresh: true }));
      fireEvent.click(screen.getByTestId('failed-r2-later-missing'));
      expect(document.body.contains(frame)).toBe(true);

      await act(async () => { resolveFresh(); });
      await waitFor(() => expect(document.body.contains(frame)).toBe(false));
    });

    it('clears a failed R2 decision when a later generation contains the file', async () => {
      const source = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      stubManualEditSave(source);
      let resolveOrdinary!: () => void;
      let resolveFresh!: () => void;
      const ordinaryGate = new Promise<void>((resolve) => { resolveOrdinary = resolve; });
      const freshGate = new Promise<void>((resolve) => { resolveFresh = resolve; });
      const onRefresh = vi.fn();
      render(
        <FailedR2Harness
          mode="null"
          ordinaryGate={ordinaryGate}
          freshGate={freshGate}
          onRefresh={onRefresh}
        />,
      );
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      await dirtyActiveViewer(frame);
      fireEvent.click(screen.getByTestId('failed-r2-r1-missing'));

      await waitFor(() => expect(screen.getByTestId('failed-r2-generation').textContent).toBe('3'));
      await act(async () => { resolveOrdinary(); });
      await waitFor(() => expect(onRefresh).toHaveBeenCalledWith({ fresh: true }));
      fireEvent.click(screen.getByTestId('failed-r2-later-present'));
      await act(async () => { resolveFresh(); });
      await waitFor(() => expect(document.body.contains(frame)).toBe(true));

      fireEvent.click(screen.getByTestId('failed-r2-after-present-missing'));
      await waitFor(() => expect(document.body.contains(frame)).toBe(false));
    });

    it('purges when a later accepted missing snapshot overtakes the accepted fresh R2 generation', async () => {
      mockedFetchProjectFileText.mockResolvedValue('<html><body>Page</body></html>');
      const onFresh = vi.fn();
      render(
        <Harness
          revalidatedFiles={[]}
          onFresh={onFresh}
          acceptedGeneration={3}
          committedGeneration={4}
        />,
      );
      await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame');

      fireEvent.click(screen.getByTestId('commit-r1-missing'));

      await waitFor(() => expect(onFresh).toHaveBeenCalledWith({ fresh: true }));
      await waitFor(() => expect(document.body.contains(frame)).toBe(false));
    });

    it('retains the protected viewer and skips R2 when its dirty flush fails', async () => {
      const initialSource = '<html><body><p data-od-id="copy">Copy</p></body></html>';
      mockedFetchProjectFileText.mockResolvedValue(initialSource);
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/projects/project-1/files') && init?.method === 'POST') {
          return new Response(JSON.stringify({ error: { message: 'conflict' } }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/versions')) {
          return new Response(JSON.stringify({ versions: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/raw/page.html')) return new Response(initialSource, { status: 200 });
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchMock);
      const onFresh = vi.fn();
      render(<Harness revalidatedFiles={[]} onFresh={onFresh} />);
      const toggle = await enterManualEdit();
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: frame.contentWindow,
          data: { type: 'od-edit-text-draft', id: 'copy', value: 'Edited copy' },
        }));
      });

      fireEvent.click(screen.getByTestId('commit-r1-missing'));

      await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
      expect(onFresh).not.toHaveBeenCalledWith({ fresh: true });
      expect(document.body.contains(frame)).toBe(true);
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
    });
  });

  it('keeps manual-edit viewers within the hard cap by flushing before each tab switch', async () => {
    const files = ['alpha.html', 'beta.html', 'gamma.html', 'delta.html'].map(workspaceFile);
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body><p data-od-id="copy">${fileName}</p></body></html>`
    ));

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: files.map((file) => file.name),
        active: files[0]!.name,
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    render(<Harness />);
    for (let index = 0; index < files.length; index += 1) {
      const currentName = files[index]!.name;
      await waitFor(() => {
        expect(screen.getByTestId('artifact-preview-frame').getAttribute('title')).toBe(currentName);
      });
      const activeViewer = document.querySelector<HTMLElement>(
        `[data-testid="retained-file-viewer"][data-file-name="${currentName}"]`,
      );
      expect(activeViewer).not.toBeNull();
      const editToggle = within(activeViewer!).getByTestId('manual-edit-mode-toggle');
      fireEvent.click(editToggle);
      await waitFor(() => {
        expect(editToggle.getAttribute('aria-pressed')).toBe('true');
      });
      if (index < files.length - 1) {
        const nextName = files[index + 1]!.name;
        fireEvent.click(screen.getByRole('tab', { name: new RegExp(nextName.replace('.', '\\.')) }));
        await waitFor(() => {
          expect(screen.getByTestId('artifact-preview-frame').getAttribute('title')).toBe(nextName);
        });
      }
      expect(screen.getAllByTestId('retained-file-viewer').length).toBeLessThanOrEqual(3);
    }

    expect(document.querySelector('iframe[title="alpha.html"]')).toBeNull();
    expect(screen.getAllByTestId('manual-edit-mode-toggle').length).toBeLessThanOrEqual(3);
    expect(screen.getAllByTestId('manual-edit-mode-toggle').filter(
      (toggle) => toggle.getAttribute('aria-pressed') === 'true',
    )).toHaveLength(1);
  });

  it.each(['navigate', 'reload'])('waits for the active inline edit before leaving the project via %s', async (action) => {
    const alpha = workspaceFile('alpha.html');
    mockedFetchProjectFileText.mockResolvedValue(
      '<html><body><p data-od-id="copy">alpha.html</p></body></html>',
    );
    window.history.replaceState(null, '', '/projects/project-1');

    render(
      <IframeKeepAliveProvider>
        <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
          <FileWorkspace
            projectId="project-1"
            projectKind="prototype"
            files={[alpha]}
            liveArtifacts={[]}
            onRefreshFiles={vi.fn()}
            isDeck={false}
            tabsState={{ tabs: [alpha.name], active: alpha.name }}
            onTabsStateChange={vi.fn()}
          />
        </CollabProvider>
      </IframeKeepAliveProvider>,
    );

    const toggle = await screen.findByTestId('manual-edit-mode-toggle');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
    const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od-edit-text-session', id: 'copy', active: true },
      }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const beforeUnload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(beforeUnload)).toBe(false);
    expect(beforeUnload.defaultPrevented).toBe(true);

    const reload = action === 'reload' ? prepareForHostReload() : null;
    if (!reload) navigate({ kind: 'home', view: 'projects' });
    expect(window.location.pathname).toBe('/projects/project-1');
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);

    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: {
          type: 'od-edit-text-session',
          id: 'copy',
          active: false,
          committed: true,
          changed: false,
        },
      }));
    });
    if (reload) {
      await act(async () => {
        expect(await reload).toBe('ready');
        expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
      });
      expect(window.location.pathname).toBe('/projects/project-1');
    } else {
      await waitFor(() => expect(window.location.pathname).toBe('/projects'));
    }
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('evicts the previous project preview pool when the workspace changes', async () => {
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));
    const workspaceContext = teamContext('workspace-a', 'member-a');
    function Harness({ projectId, fileName }: { projectId: string; fileName: string }) {
      const file = workspaceFile(fileName);
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(workspaceContext)}>
            <FileWorkspace
              projectId={projectId}
              projectKind="prototype"
              files={[file]}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={{ tabs: [fileName], active: fileName }}
              onTabsStateChange={vi.fn()}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    const { rerender } = render(<Harness projectId="project-1" fileName="old.html" />);
    await waitFor(() => expect(document.querySelector('iframe[title="old.html"]')).not.toBeNull());
    const oldFrame = document.querySelector('iframe[title="old.html"]');

    rerender(<Harness projectId="project-2" fileName="new.html" />);

    await waitFor(() => expect(document.querySelector('iframe[title="new.html"]')).not.toBeNull());
    expect(document.body.contains(oldFrame)).toBe(false);
    expect(document.querySelector('.iframe-keep-alive-pool iframe[title="old.html"]')).toBeNull();
  });

  it('evicts the least-recently-used HTML viewer after the fourth warm tab', async () => {
    const files = ['alpha.html', 'beta.html', 'gamma.html', 'delta.html'].map(workspaceFile);
    mockedFetchProjectFileText.mockImplementation(async (_projectId, fileName) => (
      `<html><body>${fileName}</body></html>`
    ));

    function Harness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({
        tabs: files.map((file) => file.name),
        active: files[0]!.name,
      });
      return (
        <IframeKeepAliveProvider>
          <CollabProvider value={collabValue(teamContext('workspace-a', 'member-a'))}>
            <FileWorkspace
              projectId="project-1"
              projectKind="prototype"
              files={files}
              liveArtifacts={[]}
              onRefreshFiles={vi.fn()}
              isDeck={false}
              tabsState={tabsState}
              onTabsStateChange={setTabsState}
            />
          </CollabProvider>
        </IframeKeepAliveProvider>
      );
    }

    render(<Harness />);
    for (const name of files.slice(1).map((file) => file.name)) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(name.replace('.', '\\.')) }));
      await waitFor(() => expect(screen.getByTestId('artifact-preview-frame').getAttribute('title')).toBe(name));
    }
    await waitFor(() => {
      expect(screen.getAllByTestId('retained-file-viewer').map((viewer) => viewer.getAttribute('data-file-name')))
        .toEqual(['beta.html', 'gamma.html', 'delta.html']);
    });
    expect(document.querySelector('iframe[title="alpha.html"]')).toBeNull();
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(4);

    fireEvent.click(screen.getByRole('tab', { name: /alpha\.html/i }));
    await waitFor(() => expect(screen.getByTestId('artifact-preview-frame').getAttribute('title')).toBe('alpha.html'));
    // The evicted frame remounts from its exact-version source snapshot. It
    // must not add a fifth raw read before the file revision changes.
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(4);
    await waitFor(() => {
      expect(screen.getAllByTestId('retained-file-viewer').map((viewer) => viewer.getAttribute('data-file-name')))
        .toEqual(['alpha.html', 'gamma.html', 'delta.html']);
    });
  });

  it('does not report a Design Files context for an empty project', async () => {
    // A brand-new project has no files, live artifacts, or folders. The
    // composer must not auto-stage a "Design files" chip that points at
    // nothing, so the active workspace context stays null.
    const onActiveContextChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        resolvedDir="/tmp/open-design/project-1"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        onActiveContextChange={onActiveContextChange}
      />,
    );

    await waitFor(() => {
      expect(onActiveContextChange).toHaveBeenCalled();
    });
    expect(onActiveContextChange).toHaveBeenLastCalledWith(null);
  });

  it('reports manual file tab activation even when that file is already active', async () => {
    const onFileContextActivate = vi.fn();
    render(<FileWorkspace projectId="project-1" projectKind="prototype" files={[workspaceFile('cover.html')]}
      liveArtifacts={[]} onRefreshFiles={vi.fn()} isDeck={false}
      tabsState={{ tabs: ['cover.html'], active: 'cover.html' }} onTabsStateChange={vi.fn()}
      onFileContextActivate={onFileContextActivate} />);
    expect(onFileContextActivate).not.toHaveBeenCalled();
    fireEvent.click(getTabByName(document.body, /cover\.html/));
    expect(onFileContextActivate).toHaveBeenCalledExactlyOnceWith('cover.html');
  });

  it.each(['file list', 'tab launcher', 'reopen shortcut'])('restores file referencing on the first manual reopen through %s', async (entry) => {
    const onFileContextActivate = vi.fn();
    function ReopenHarness() {
      const [tabsState, setTabsState] = useState<OpenTabsState>({ tabs: ['cover.html'], active: 'cover.html' });
      return <FileWorkspace projectId="project-1" projectKind="prototype" files={[workspaceFile('cover.html')]}
        liveArtifacts={[]} onRefreshFiles={vi.fn()} isDeck={false}
        tabsState={tabsState} onTabsStateChange={setTabsState}
        onFileContextActivate={onFileContextActivate} />;
    }
    render(<ReopenHarness />);
    fireEvent.click(within(getTabByName(document.body, /cover\.html/)).getByRole('button', { name: 'Close tab' }));
    const row = await screen.findByTestId('design-file-row-cover.html');
    expect(onFileContextActivate).not.toHaveBeenCalled();
    if (entry === 'file list') {
      fireEvent.click(row.querySelector<HTMLButtonElement>('.df-card-thumb')!);
    } else if (entry === 'tab launcher') {
      fireEvent.click(screen.getByTestId('workspace-add-tab'));
      fireEvent.click(screen.getByTestId('tab-launcher-result'));
    } else {
      fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });
    }
    await waitFor(() => expect(getTabByName(document.body, /cover\.html/).getAttribute('aria-selected')).toBe('true'));
    expect(onFileContextActivate).toHaveBeenCalledExactlyOnceWith('cover.html');
  });

  it('does not restore file referencing for a programmatic open request', async () => {
    const onFileContextActivate = vi.fn();
    const onTabsStateChange = vi.fn();
    render(<FileWorkspace projectId="project-1" projectKind="prototype" files={[workspaceFile('cover.html')]}
      liveArtifacts={[]} onRefreshFiles={vi.fn()} isDeck={false}
      tabsState={{ tabs: [], active: null }} onTabsStateChange={onTabsStateChange}
      openRequest={{ name: 'cover.html', nonce: 1 }}
      onFileContextActivate={onFileContextActivate} />);
    await waitFor(() => expect(onTabsStateChange).toHaveBeenCalledWith(expect.objectContaining({ active: 'cover.html' })));
    expect(onFileContextActivate).not.toHaveBeenCalled();
  });

  it('reports the active Design Files tab as workspace context once files exist', async () => {
    const onActiveContextChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        resolvedDir="/tmp/open-design/project-1"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
        onActiveContextChange={onActiveContextChange}
      />,
    );

    await waitFor(() => {
      expect(onActiveContextChange).toHaveBeenLastCalledWith({
        id: 'workspace:design-files',
        kind: 'design-files',
        label: 'Design Files',
        tabId: '__design_files__',
        absolutePath: '/tmp/open-design/project-1',
      });
    });
  });

  it('shows Design Files when the persisted active file no longer exists', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['missing.png'], active: 'missing.png' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('design-files-tab')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('design-files-empty')).toBeTruthy();
    expect(screen.queryByText(/Open a file from/i)).toBeNull();
    expect(renderedTabLabels()).toEqual(['Design Files']);
  });

  it('hides terminal creation while keeping browser creation available', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('workspace-add-tab'));

    const launcherMenu = within(screen.getByTestId('tab-launcher-menu'));
    expect(launcherMenu.queryByRole('button', { name: /New Terminal/i })).toBeNull();
    expect(launcherMenu.getByRole('button', { name: /New Browser/i })).toBeTruthy();
    expect(launcherMenu.getByRole('button', { name: /New sketch/i })).toBeTruthy();
    expect(screen.getByText('Create new')).toBeTruthy();
  });

  it('renders terminal and side chat tabs after a Design Files-anchored browser tab', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['terminal:term-1', 'chat:conversation-1'],
          active: 'chat:conversation-1',
          browserTabs: [
            {
              id: '__browser__:1',
              insertAfter: '__design_files__',
              label: 'Browser',
            },
          ],
        }}
        conversations={[
          {
            id: 'conversation-1',
            projectId: 'project-1',
            title: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ]}
        onTabsStateChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('design-files-tab').textContent).toContain('Design Files');
    // Design Files is a plain tab in the strip (role="tab"), so it is part of
    // the rendered tab list rather than a dropdown trigger sitting outside it.
    expect(renderedTabLabels()).toEqual([
      'Design Files',
      'Browser',
      'New Terminal',
      'Side chat',
    ]);
  });

  it('shows project sync progress on the Design Files root tab without hiding materialized files', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('notes.txt')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        viewerOnly
        fileSyncBadge="downloading"
        tabsState={{ tabs: [], active: DESIGN_FILES_TAB }}
        onTabsStateChange={vi.fn()}
      />,
    );

    const rootTab = screen.getByTestId('design-files-tab');
    expect(rootTab.title).toContain('Downloading from the project');
    expect(rootTab.getAttribute('aria-label')).toContain('Downloading from the project');
    expect(rootTab.querySelector('svg')).toBeTruthy();
    expect(screen.getByText('notes')).toBeTruthy();
    expect(screen.queryByTestId('design-files-syncing')).toBeNull();
  });

  it('opens Design Files from the browser snapshot toast action instead of the manifest file', async () => {
    const onTabsStateChange = vi.fn();
    const browserTab = {
      id: '__browser__:1',
      insertAfter: '__design_files__',
      label: 'Browser',
      title: 'Example',
      url: 'https://example.com',
    };

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: [],
          active: '__browser__:1',
          browserTabs: [browserTab],
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId('emit-browser-snapshot-success'));
    await screen.findByRole('button', { name: 'View Design Files' });
    const toastAnchor = document.querySelector('.workspace-toast-anchor');
    expect(toastAnchor).toBeTruthy();
    expect(toastAnchor?.querySelector('.od-toast-browser-snapshot')).toBeTruthy();
    const toastAction = document.querySelector<HTMLButtonElement>('.od-toast-action');
    if (!toastAction) throw new Error('Could not find browser snapshot toast action');
    await act(async () => {
      fireEvent.click(toastAction);
    });

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: [],
        active: DESIGN_FILES_TAB,
        browserTabs: [browserTab],
      });
    });
    expect(onTabsStateChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ active: 'browser-archive/example/manifest.json' }),
    );
  });

  it('anchors the browser snapshot toast inside the workspace pane', async () => {
    // The Download Page progress/result toast is workspace-owned UI. Rendered
    // as a bare fixed .od-toast it centers on the whole viewport, drifting
    // over the chat pane and covering the composer send area in split view;
    // the anchor scopes it to the workspace pane instead.
    const browserTab = {
      id: '__browser__:1',
      insertAfter: '__design_files__',
      label: 'Browser',
      title: 'Example',
      url: 'https://example.com',
    };

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: [],
          active: '__browser__:1',
          browserTabs: [browserTab],
        }}
        onTabsStateChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('emit-browser-snapshot-success'));

    const toast = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.od-toast');
      expect(node?.textContent).toContain('Saved page snapshot');
      return node as HTMLElement;
    });
    expect(toast.closest('.workspace-toast-anchor')).toBeTruthy();
    expect(toast.closest('[data-testid="file-workspace"]')).toBeTruthy();
  });

  it('anchors a new browser after the visible tab tail', async () => {
    const onTabsStateChange = vi.fn();
    const rootBrowserTab = {
      id: '__browser__:1',
      insertAfter: '__design_files__',
      label: 'Browser',
    };

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['terminal:term-1'],
          active: 'terminal:term-1',
          browserTabs: [rootBrowserTab],
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId('workspace-add-tab'));
    fireEvent.click(await screen.findByRole('button', { name: /New Browser/i }));

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['terminal:term-1'],
        active: '__browser__:2',
        browserTabs: [
          rootBrowserTab,
          {
            id: '__browser__:2',
            insertAfter: 'terminal:term-1',
            label: 'Browser 2',
          },
        ],
      });
    });
  });

  it('reanchors stale browser tabs before appending a file from the launcher', async () => {
    const onTabsStateChange = vi.fn();
    const staleBrowserTab = {
      id: '__browser__:1',
      insertAfter: 'deleted.html',
      label: 'Browser',
    };

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html'), workspaceFile('notes.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['cover.html'],
          active: 'cover.html',
          browserTabs: [staleBrowserTab],
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId('workspace-add-tab'));
    fireEvent.click(await screen.findByRole('button', { name: /notes\.html/i }));

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html', 'notes.html'],
        active: 'notes.html',
        browserTabs: [
          {
            ...staleBrowserTab,
            insertAfter: 'cover.html',
          },
        ],
      });
    });
  });

  it('opens the Design Files tab launcher with the browser new-tab shortcut', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
    );

    const allowedDefault = fireEvent.keyDown(window, {
      key: 't',
      metaKey: true,
    });

    expect(allowedDefault).toBe(false);
    expect(screen.getByTestId('workspace-add-tab').getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(await screen.findByRole('dialog', { name: /New tab/i })).toBeTruthy();
    expect(screen.getByTestId('tab-launcher-search')).toBe(document.activeElement);
  });

  it('closes the active Design Files workspace tab with the browser close-tab shortcut', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('analysis.html'), workspaceFile('notes.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['analysis.html', 'notes.html'], active: 'notes.html' }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const allowedDefault = fireEvent.keyDown(window, {
      key: 'w',
      ctrlKey: true,
    });

    expect(allowedDefault).toBe(false);
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: ['analysis.html'],
      active: 'analysis.html',
    });
  });

  it('switches Design Files workspace tabs with browser-style next and previous shortcuts', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('analysis.html'), workspaceFile('notes.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['analysis.html', 'notes.html'], active: 'analysis.html' }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const nextAllowedDefault = fireEvent.keyDown(window, {
      key: 'Tab',
      ctrlKey: true,
    });

    expect(nextAllowedDefault).toBe(false);
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /notes\.html/ }).getAttribute('aria-selected')).toBe(
        'true',
      );
    });
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: ['analysis.html', 'notes.html'],
      active: 'notes.html',
    });

    const previousAllowedDefault = fireEvent.keyDown(window, {
      key: 'Tab',
      ctrlKey: true,
      shiftKey: true,
    });

    expect(previousAllowedDefault).toBe(false);
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /analysis\.html/ }).getAttribute('aria-selected')).toBe(
        'true',
      );
    });
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: ['analysis.html', 'notes.html'],
      active: 'analysis.html',
    });
  });

  it('focuses a browser open request without adding it to file tabs', async () => {
    const onTabsStateChange = vi.fn();
    const browserTabs = [
      {
        id: '__browser__:1',
        label: 'Browser 1',
        title: 'Dribbble',
        url: 'https://dribbble.com/',
      },
    ];

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html', browserTabs }}
        openRequest={{ name: '__browser__:1', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html'],
        active: '__browser__:1',
        browserTabs,
      });
    });
  });

  it.each(['review.html', '__browser__:dev-preview'])('activates an already-open result (%s) without reopening it', async name => {
    const onTabsStateChange = vi.fn();
    const tabs = ['cover.html', 'review.html'];
    const previewServiceUrl = 'http://127.0.0.1:5173/';
    const browserTabs = [{ id: '__browser__:dev-preview', label: 'Browser', url: previewServiceUrl }];
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={tabs.map(workspaceFile)}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        previewServiceUrl={previewServiceUrl}
        isDeck={false}
        tabsState={{ tabs, active: 'cover.html', browserTabs }}
        openRequest={{ name, nonce: 1, focusOnly: true }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => expect(onTabsStateChange).toHaveBeenCalledWith({ tabs, active: name, browserTabs }));
    if (name === '__browser__:dev-preview') {
      const panel = await screen.findByTestId('design-browser-panel');
      expect(panel).toHaveAttribute('data-navigate-url', '');
      expect(panel).toHaveAttribute('data-preview-service-url', previewServiceUrl);
    }
  });

  it('creates and navigates a browser tab from a browser open request', async () => {
    const onTabsStateChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        previewServiceUrl="http://127.0.0.1:5173/"
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html' }}
        browserOpenRequest={{ tabId: '__browser__:1', url: 'https://economist.com/', nonce: 7 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html'],
        active: '__browser__:1',
        browserTabs: [
          {
            id: '__browser__:1',
            insertAfter: 'cover.html',
            label: 'Browser',
            title: 'economist.com',
            url: 'https://economist.com/',
          },
        ],
      });
    });
    await waitFor(() => {
      const panel = screen.getByTestId('design-browser-panel');
      expect(panel).toHaveAttribute('data-navigate-url', 'https://economist.com/');
      expect(panel).toHaveAttribute('data-preview-service-url', '');
    });
  });

  // Linked-branch refresh fallback: files behind a running preview changed, so
  // the tab must show the latest source without the user having to click.
  it('reloads and foregrounds an open preview tab for a refresh request', async () => {
    const onTabsStateChange = vi.fn();
    const previewServiceUrl = 'http://127.0.0.1:5173/';
    const browserTabs = [{ id: '__browser__:dev-preview', label: 'Browser', url: previewServiceUrl }];

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        previewServiceUrl={previewServiceUrl}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html', browserTabs }}
        browserOpenRequest={{ tabId: '__browser__:dev-preview', url: previewServiceUrl, nonce: 9, refreshIfOpen: true }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html'],
        active: '__browser__:dev-preview',
        browserTabs,
      });
    });
    const panel = await screen.findByTestId('design-browser-panel');
    expect(panel).toHaveAttribute('data-navigate-reload', 'true');
    expect(panel).toHaveAttribute('data-navigate-url', previewServiceUrl);
  });

  it('leaves an open tab on another origin untouched for a refresh request', async () => {
    const onTabsStateChange = vi.fn();
    const browserTabs = [{ id: '__browser__:dev-preview', label: 'Browser', url: 'https://dribbble.com/' }];

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: '__browser__:dev-preview', browserTabs }}
        browserOpenRequest={{ tabId: '__browser__:dev-preview', url: 'http://127.0.0.1:5173/', nonce: 9, refreshIfOpen: true }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const panel = await screen.findByTestId('design-browser-panel');
    expect(panel).toHaveAttribute('data-navigate-reload', 'false');
    expect(panel).toHaveAttribute('data-navigate-url', '');
    expect(onTabsStateChange).not.toHaveBeenCalled();
  });

  it('opens a closed preview tab for a refresh request', async () => {
    const onTabsStateChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        previewServiceUrl="http://127.0.0.1:5173/"
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html' }}
        browserOpenRequest={{ tabId: '__browser__:dev-preview', url: 'http://127.0.0.1:5173/', nonce: 9, refreshIfOpen: true }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html'],
        active: '__browser__:dev-preview',
        browserTabs: [
          {
            id: '__browser__:dev-preview',
            insertAfter: 'cover.html',
            label: 'Browser',
            title: '127.0.0.1',
            url: 'http://127.0.0.1:5173/',
          },
        ],
      });
    });
    const panel = await screen.findByTestId('design-browser-panel');
    expect(panel).toHaveAttribute('data-navigate-reload', 'false');
    expect(panel).toHaveAttribute('data-navigate-url', 'http://127.0.0.1:5173/');
  });

  it('opens a share request without dropping existing browser tabs', async () => {
    const onTabsStateChange = vi.fn();
    const browserTabs = [
      {
        id: '__browser__:1',
        label: 'Browser 1',
        title: 'Dribbble',
        url: 'https://dribbble.com/',
      },
    ];

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html'), workspaceFile('landing.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: '__browser__:1', browserTabs }}
        shareRequest={{ name: 'landing.html', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html', 'landing.html'],
        active: 'landing.html',
        browserTabs,
      });
    });
  });

  it('opens and activates the target file for a download request', async () => {
    const onTabsStateChange = vi.fn();
    const browserTabs = [
      { id: '__browser__:1', label: 'Browser 1', title: 'Dribbble', url: 'https://dribbble.com/' },
    ];

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html'), workspaceFile('landing.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: '__browser__:1', browserTabs }}
        downloadRequest={{ name: 'landing.html', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html', 'landing.html'],
        active: 'landing.html',
        browserTabs,
      });
    });
  });

  it('focuses the design-system workspace tab without adding it to file tabs', async () => {
    const onTabsStateChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html' }}
        openRequest={{ name: '__design_system__', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
        designSystemProject={{
          id: 'neutral-modern',
          title: 'Neutral Modern',
          category: 'Starter',
          source: 'bundled',
          updatedAt: 1,
        } as never}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['cover.html'],
        active: '__design_system__',
      });
    });
  });

  it('reloads design-system source files under the complete pinned Workspace identity', async () => {
    const workspaceA = teamContext('workspace-a', 'member-a');
    const workspaceB = teamContext('workspace-b', 'member-b');
    const props = {
      projectId: 'project-1',
      projectKind: 'prototype' as const,
      files: [workspaceFile('DESIGN.md'), workspaceFile('brand.json')],
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      isDeck: false,
      tabsState: { tabs: [], active: '__design_system__' },
      onTabsStateChange: vi.fn(),
      designSystemProject: {
        id: 'neutral-modern',
        title: 'Neutral Modern',
        category: 'Starter',
        source: 'bundled',
        updatedAt: 1,
      } as never,
    };

    const { rerender } = render(
      <CollabProvider value={collabValue(workspaceA)}>
        <FileWorkspace {...props} />
      </CollabProvider>,
    );
    await waitFor(() => {
      expect(mockedFetchProjectFileText).toHaveBeenCalledWith(
        'project-1',
        'DESIGN.md',
        { cache: 'no-store', workspaceContext: workspaceA },
      );
    });

    mockedFetchProjectFileText.mockClear();
    rerender(
      <CollabProvider value={collabValue(workspaceB)}>
        <FileWorkspace {...props} />
      </CollabProvider>,
    );

    await waitFor(() => {
      expect(mockedFetchProjectFileText).toHaveBeenCalledWith(
        'project-1',
        'DESIGN.md',
        { cache: 'no-store', workspaceContext: workspaceB },
      );
      expect(mockedFetchProjectFileText).toHaveBeenCalledWith(
        'project-1',
        'brand.json',
        { cache: 'no-store', workspaceContext: workspaceB },
      );
    });
  });

  it('focuses an already-open file tab without adding a duplicate tab', async () => {
    const onTabsStateChange = vi.fn();

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('Web Prototype mutuals-v2.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['Web Prototype mutuals-v2.html'],
          active: 'notes.html',
        }}
        openRequest={{ name: 'Web Prototype mutuals-v2.html', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenCalledWith({
        tabs: ['Web Prototype mutuals-v2.html'],
        active: 'Web Prototype mutuals-v2.html',
      });
    });
  });
});

describe('DesignFilesPanel plugin folders', () => {
  it('surfaces generated plugin folders with agent-routed CLI actions', async () => {
    const onPluginFolderAgentAction = vi.fn();
    const container = renderWorkspace(
      <DesignFilesPanel
        projectId="project-1"
        files={[
          workspaceFile('generated-plugin/open-design.json'),
          workspaceFile('generated-plugin/SKILL.md'),
          workspaceFile('generated-plugin/examples/demo.md'),
        ]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenLiveArtifact={vi.fn()}
        onDeleteFile={vi.fn()}
        onDeleteFiles={vi.fn()}
        onRenameFile={vi.fn()}
        onUpload={vi.fn()}
        onUploadFiles={vi.fn()}
        onPaste={vi.fn()}
        onNewSketch={vi.fn()}
        onPluginFolderAgentAction={onPluginFolderAgentAction}
      />,
    );

    expect(container.querySelector('[data-testid="design-plugin-folder-generated-plugin"]')).toBeTruthy();
    const install = container.querySelector<HTMLButtonElement>(
      '[data-testid="design-plugin-folder-install-generated-plugin"]',
    );
    expect(install).toBeTruthy();
    await act(async () => {
      install?.click();
    });
    expect(onPluginFolderAgentAction).toHaveBeenCalledWith('generated-plugin', 'install');

    const publish = container.querySelector<HTMLButtonElement>(
      '[data-testid="design-plugin-folder-publish-generated-plugin"]',
    );
    const contribute = container.querySelector<HTMLButtonElement>(
      '[data-testid="design-plugin-folder-contribute-generated-plugin"]',
    );
    expect(publish).toBeTruthy();
    expect(contribute).toBeTruthy();
    await act(async () => {
      publish?.click();
    });
    expect(onPluginFolderAgentAction).toHaveBeenCalledWith('generated-plugin', 'publish');
    await act(async () => {
      contribute?.click();
    });
    expect(onPluginFolderAgentAction).toHaveBeenCalledWith('generated-plugin', 'contribute');
    expect(container.textContent).not.toContain(
      'Sent to the agent. The CLI run will continue in chat.',
    );
  });
});

describe('FileWorkspace tab reordering', () => {
  it('persists a dragged file tab before the tab it is dropped on', async () => {
    const onTabsStateChange = vi.fn();

    const container = renderWorkspace(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[
          workspaceFile('analysis.html'),
          workspaceFile('notes.md'),
          workspaceFile('summary.html'),
        ]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['analysis.html', 'notes.md', 'summary.html'],
          active: null,
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const source = getTabByName(container, /summary\.html/i);
    const target = getTabByName(container, /analysis\.html/i);
    stubTabRect(target);

    let dataTransfer = createDragDataTransfer();
    act(() => {
      dataTransfer = dispatchDragEvent(source, 'dragstart', dataTransfer);
    });
    act(() => dispatchDragEvent(target, 'dragover', dataTransfer));
    act(() => dispatchDragEvent(target, 'drop', dataTransfer));

    expect(onTabsStateChange).toHaveBeenCalledWith({
      tabs: ['summary.html', 'analysis.html', 'notes.md'],
      active: null,
    });
  });

  it('persists a dragged file tab after the tab when dropped on its right side', async () => {
    const onTabsStateChange = vi.fn();

    const container = renderWorkspace(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[
          workspaceFile('analysis.html'),
          workspaceFile('notes.md'),
          workspaceFile('summary.html'),
        ]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['analysis.html', 'notes.md', 'summary.html'],
          active: null,
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const source = getTabByName(container, /analysis\.html/i);
    const target = getTabByName(container, /summary\.html/i);
    stubTabRect(target);

    let dataTransfer = createDragDataTransfer();
    act(() => {
      dataTransfer = dispatchDragEvent(source, 'dragstart', dataTransfer);
    });
    act(() => dispatchDragEvent(target, 'drop', dataTransfer, 75));

    expect(onTabsStateChange).toHaveBeenCalledWith({
      tabs: ['notes.md', 'summary.html', 'analysis.html'],
      active: null,
    });
  });

  it('does not persist when a tab is dropped on itself', async () => {
    const onTabsStateChange = vi.fn();

    const container = renderWorkspace(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('analysis.html'), workspaceFile('notes.md')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['analysis.html', 'notes.md'],
          active: null,
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const tab = getTabByName(container, /analysis\.html/i);
    stubTabRect(tab);

    let dataTransfer = createDragDataTransfer();
    act(() => {
      dataTransfer = dispatchDragEvent(tab, 'dragstart', dataTransfer);
    });
    act(() => dispatchDragEvent(tab, 'drop', dataTransfer));

    expect(onTabsStateChange).not.toHaveBeenCalled();
  });

  it('clears the drop indicator when the drag leaves the tab bar', async () => {
    const container = renderWorkspace(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('analysis.html'), workspaceFile('notes.md')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['analysis.html', 'notes.md'],
          active: null,
        }}
        onTabsStateChange={vi.fn()}
      />,
    );

    const source = getTabByName(container, /analysis\.html/i);
    const target = getTabByName(container, /notes\.md/i);
    const tabBar = container.querySelector<HTMLElement>('.ws-tabs-bar');
    if (!tabBar) throw new Error('Could not find tabs bar');
    stubTabRect(target);

    let dataTransfer = createDragDataTransfer();
    act(() => {
      dataTransfer = dispatchDragEvent(source, 'dragstart', dataTransfer);
    });
    act(() => dispatchDragEvent(target, 'dragover', dataTransfer));

    expect(target.className).toContain('drag-over-before');

    act(() => dispatchDragEvent(tabBar, 'dragleave', dataTransfer, 0, document.body));

    expect(target.className).not.toContain('drag-over-before');
    expect(target.className).not.toContain('drag-over-after');
  });
});

describe('projectSplitClassName', () => {
  it('uses the semantic workspace name for a root-level project', async () => {
    expect(projectRootLocationLabel(null, '个人项目', '团队项目')).toBe('个人项目');
    expect(projectRootLocationLabel({
      workspaceType: 'personal',
      workspaceName: '张三的工作区',
    } as WorkspaceCollabContext, '个人项目', '团队项目')).toBe('个人项目');
    expect(projectRootLocationLabel({
      workspaceType: 'team',
      workspaceName: '体验设计团队',
      teamName: '旧团队名',
    } as WorkspaceCollabContext, '个人项目', '团队项目')).toBe('体验设计团队');
    expect(projectRootLocationLabel({
      workspaceType: 'team',
      teamName: '设计平台组',
    } as WorkspaceCollabContext, '个人项目', '团队项目')).toBe('设计平台组');
    expect(projectRootLocationLabel({
      workspaceId: 'workspace-internal-id',
      workspaceType: 'team',
      workspaceName: 'workspace-internal-id',
      teamId: 'workspace-internal-id',
      teamName: 'workspace-internal-id',
    } as WorkspaceCollabContext, '个人项目', '团队项目')).toBe('团队项目');
    expect(projectRootLocationLabel({
      workspaceId: 'shared-space-id',
      workspaceType: 'team',
      workspaceName: '共享空间',
    } as WorkspaceCollabContext, '个人项目', '团队项目', {
      workspaceId: 'shared-space-id',
      workspaceName: '共享空间',
      isDefaultTeam: true,
    } as WorkspaceDirectoryItem)).toBe('个人项目');
  });

  it('maps a project workspace id to the authoritative team directory name', async () => {
    expect(projectWorkspaceNameFromDirectory([{
      workspaceId: 'workspace-internal-id',
      workspaceName: '体验设计团队',
    } as WorkspaceDirectoryItem], 'workspace-internal-id')).toBe('体验设计团队');
    expect(projectWorkspaceNameFromDirectory([{
      workspaceId: 'workspace-internal-id',
      workspaceName: 'workspace-internal-id',
    } as WorkspaceDirectoryItem], 'workspace-internal-id')).toBeNull();
    expect(projectWorkspaceNameFromDirectory([{
      workspaceId: 'shared-space-id',
      workspaceName: '共享空间',
      isDefaultTeam: true,
    } as WorkspaceDirectoryItem], 'shared-space-id')).toBeNull();
  });

  it('reads the immediate folder name without exposing storage paths', async () => {
    expect(projectFolderNameFromResponse({
      data: { folder_id: 'folder-1', folder_name: '品牌规范' },
    })).toBe('品牌规范');
    expect(projectFolderNameFromResponse({ data: { folder_name: '  ' } })).toBeNull();
    expect(projectFolderNameFromResponse(null)).toBeNull();
  });

  it('treats a private project in a team workspace as a personal-project presentation', async () => {
    const privateTeamProject = {
      kind: 'team',
      projectId: 'project-1',
      workspaceId: 'workspace-1',
      visibility: 'personal',
      context: {},
    } as ProjectWorkspaceScope;
    const sharedTeamProject = {
      ...privateTeamProject,
      visibility: 'team',
    } as ProjectWorkspaceScope;

    expect(projectUsesPersonalWorkspacePresentation(privateTeamProject)).toBe(true);
    expect(projectUsesPersonalWorkspacePresentation(sharedTeamProject)).toBe(false);
    expect(projectUsesPersonalWorkspacePresentation(sharedTeamProject, true)).toBe(true);
    expect(projectUsesPersonalWorkspacePresentation({
      kind: 'unbound',
      projectId: 'project-2',
      workspaceId: null,
      context: null,
    })).toBe(true);
  });

  it('keeps personal project presentation stable across transient owner revalidation', async () => {
    let state = stickyPersonalProjectPresentation(null, 'project-1', false);
    expect(state.personal).toBe(false);

    state = stickyPersonalProjectPresentation(state, 'project-1', true);
    expect(state.personal).toBe(true);

    // Background owner/status refresh may temporarily lose the positive owner
    // witness. The mounted project must not reintroduce the 40px team dock row.
    state = stickyPersonalProjectPresentation(state, 'project-1', false);
    expect(state.personal).toBe(true);

    // A different project gets a fresh presentation decision.
    state = stickyPersonalProjectPresentation(state, 'project-2', false);
    expect(state).toEqual({ projectId: 'project-2', personal: false });
  });

  it('deletes a project file by its canonical path instead of its display name', async () => {
    const files: ProjectFile[] = [
      {
        name: '用户上传的报告.pdf',
        path: 'uploads/9f2c-report.pdf',
        kind: 'pdf',
        mime: 'application/pdf',
        size: 12,
        mtime: 1,
      },
    ];

    expect(projectFileDeletePath(files, '用户上传的报告.pdf')).toBe('uploads/9f2c-report.pdf');
    expect(projectFileDeletePath(files, 'missing.txt')).toBe('missing.txt');
  });

  it('disables the toolbar until initial writer authority is confirmed', async () => {
    let state = stableProjectReadOnlyPresentation(null, 'shared-project', 'pending');
    expect(state.readOnly).toBe(true);
    state = stableProjectReadOnlyPresentation(state, 'shared-project', 'pending');
    expect(state.readOnly).toBe(true);
    state = stableProjectReadOnlyPresentation(state, 'shared-project', 'allowed');
    expect(state.readOnly).toBe(false);
    state = stableProjectReadOnlyPresentation(state, 'another-project', 'pending');
    expect(state.readOnly).toBe(true);
  });

  it('keeps a resolved writable local project usable without a collab status poll', async () => {
    const loading = stableProjectReadOnlyPresentation(null, 'local-project', 'pending');
    expect(loading.readOnly).toBe(true);
    expect(stableProjectReadOnlyPresentation(loading, 'local-project', 'pending', true).readOnly)
      .toBe(false);
    expect(stableProjectReadOnlyPresentation(null, 'local-project', 'denied', true).readOnly)
      .toBe(true);
  });

  it('keeps project read-only presentation stable while writer authority is pending', async () => {
    let state = stableProjectReadOnlyPresentation(null, 'project-1', 'allowed');
    expect(state.readOnly).toBe(false);

    state = stableProjectReadOnlyPresentation(state, 'project-1', 'pending');
    expect(state.readOnly).toBe(false);

    state = stableProjectReadOnlyPresentation(state, 'project-1', 'denied');
    expect(state.readOnly).toBe(true);

    state = stableProjectReadOnlyPresentation(state, 'project-1', 'pending');
    expect(state.readOnly).toBe(true);

    state = stableProjectReadOnlyPresentation(state, 'project-1', 'allowed');
    expect(state.readOnly).toBe(false);
  });

  it('keeps a confirmed shared-project notice stable across transient collab revalidation', async () => {
    let state = stickySharedProjectNotice(null, 'project-1', false, null);
    expect(state).toEqual({
      projectId: 'project-1',
      sharedNonOwner: false,
      ownerDisplayName: null,
    });

    state = stickySharedProjectNotice(state, 'project-1', true, null);
    expect(state.sharedNonOwner).toBe(true);

    // A later status refresh can temporarily lose its owner/non-owner witness.
    // The visible shared-project relationship must not disappear.
    state = stickySharedProjectNotice(state, 'project-1', false, null);
    expect(state.sharedNonOwner).toBe(true);

    // Owner display name may arrive later; allow one-way enrichment without
    // letting a later empty refresh erase it.
    state = stickySharedProjectNotice(state, 'project-1', false, '麻薯');
    expect(state.ownerDisplayName).toBe('麻薯');
    state = stickySharedProjectNotice(state, 'project-1', false, null);
    expect(state.ownerDisplayName).toBe('麻薯');

    // A different project starts from its own relationship evidence.
    expect(stickySharedProjectNotice(state, 'project-2', false, null)).toEqual({
      projectId: 'project-2',
      sharedNonOwner: false,
      ownerDisplayName: null,
    });
  });

  it('shows a retry action for a failed shared-project download', async () => {
    const retry = vi.fn();
    await act(async () => renderWorkspace(<FileWorkspace
      projectId="project-1"
      projectKind="prototype"
      files={[]}
      liveArtifacts={[]}
      onRefreshFiles={vi.fn()}
      isDeck={false}
      tabsState={{ tabs: [], active: null }}
      onTabsStateChange={vi.fn()}
      viewerOnly
      downloadFailed
      onRetryDownload={retry}
    />));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Shared task download failed.');
    fireEvent.click(within(alert).getByRole('button'));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('does not render the shared-project banner from a fail-closed viewerOnly state alone', async () => {
    const baseProps: React.ComponentProps<typeof FileWorkspace> = {
      projectId: 'project-1',
      projectKind: 'prototype',
      files: [],
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      isDeck: false,
      tabsState: { tabs: [], active: null },
      onTabsStateChange: vi.fn(),
      viewerOnly: true,
    };

    const withoutRelationship = renderToStaticMarkup(<FileWorkspace {...baseProps} />);
    expect(withoutRelationship).not.toContain('workspace-readonly-notice');

    const confirmedShared = renderToStaticMarkup(
      <FileWorkspace {...baseProps} readonlyNotice="这是共享项目，当前为只读。" />,
    );
    expect(confirmedShared).toContain('workspace-readonly-notice');
    expect(confirmedShared).toContain('这是共享项目，当前为只读。');
  });

  it('marks the project split as focused so the chat pane can collapse globally', async () => {
    expect(projectSplitClassName(false)).toBe('split');
    expect(projectSplitClassName(true)).toBe('split split-focus');
  });

  it('keeps a confirmed read-only project collapsed across transient pending refreshes', async () => {
    expect(projectWorkspaceFocusIsForced('project-1', 'denied', null)).toBe(true);
    expect(projectWorkspaceFocusIsForced('project-1', 'pending', 'project-1')).toBe(true);
    expect(projectWorkspaceFocusIsForced('project-2', 'pending', 'project-1')).toBe(false);
    expect(projectWorkspaceFocusIsForced('project-1', 'allowed', null)).toBe(false);
  });

  it('keeps split-layout mode stable around the chat/workspace width threshold', async () => {
    // 746px is the raw switch point (345 chat + 1 divider + 400 workspace).
    // Measurements near it can bounce by a pixel or two while Chromium settles.
    // Hysteresis keeps the previous layout mode until we move decisively away.
    expect(stableWorkspacePanelMinWidthForSplit(745, 400)).toBe(400);
    expect(stableWorkspacePanelMinWidthForSplit(745, 0)).toBe(0);
    expect(stableWorkspacePanelMinWidthForSplit(730, 400)).toBe(0);
    expect(stableWorkspacePanelMinWidthForSplit(762, 0)).toBe(400);
  });

  it('uses CSS variables for split widths so pointer resize can update layout without rerendering workspace content', async () => {
    // `.split`'s grid-template-columns is always
    // `var(--project-chat-panel-width) var(--project-chat-handle-width) var(--project-workspace-panel-track)`
    // (see shell.css), so the style object only needs to carry the three
    // custom properties — no more concatenated `gridTemplateColumns` string.
    expect(projectSplitStyle(false, 512, 'minmax(420px, 1fr)')).toEqual({
      '--project-chat-content-width': '512px',
      '--project-chat-panel-width': '512px',
      '--project-chat-handle-width': '1px',
      '--project-workspace-panel-track': 'minmax(420px, 1fr)',
    });
    expect(projectSplitStyle(true, 512, 'minmax(420px, 1fr)')).toEqual({
      '--project-chat-content-width': '512px',
    });
  });
});

describe('FileWorkspace sketch save', () => {
  it('opens a persisted sketch through the editor path without rendering the static preview first', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'box', type: 'rectangle', isDeleted: false }],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    );

    const { container } = render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    expect(screen.getByText('Loading sketch…')).toBeTruthy();
    expect(container.querySelector('[data-testid="sketch-preview-svg"]')).toBeNull();

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(1);
    expect(mockedFetchProjectFileText).toHaveBeenCalledWith('project-1', 'test.sketch.json');
    expect(container.querySelector('[data-testid="sketch-preview-svg"]')).toBeNull();
  });

  it('preloads persisted sketches before the tab is opened', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'box', type: 'rectangle', isDeleted: false }],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    );

    const baseProps: React.ComponentProps<typeof FileWorkspace> = {
      projectId: 'project-1',
      projectKind: 'prototype',
      files: [file],
      liveArtifacts: [],
      onRefreshFiles: vi.fn(),
      isDeck: false,
      tabsState: { tabs: [], active: null },
      onTabsStateChange: vi.fn(),
    };
    const { rerender } = render(
      <FileWorkspace {...baseProps} />,
    );

    await waitFor(() => {
      expect(mockedFetchProjectFileText).toHaveBeenCalledWith('project-1', 'test.sketch.json');
    });

    rerender(
      <FileWorkspace
        {...baseProps}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
      />,
    );

    expect(screen.queryByText('Loading sketch…')).toBeNull();
    expect(screen.getByTestId('excalidraw')).toBeTruthy();
    expect(mockedFetchProjectFileText).toHaveBeenCalledTimes(1);
  });

  it('keeps saving state visible for at least 500ms', async () => {
    // Simulate user doing some edits in the workspace
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        version: 1,
        items: [
          { kind: 'pen', points: [{ x: 10, y: 20 }], color: '#000', size: 2 },
        ],
      }),
    );
    mockedWriteProjectTextFile.mockResolvedValue(file);

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector('canvas')).not.toBeNull();
    });

    vi.useFakeTimers();

    const btn = screen.getByText('Save') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(btn);
    });

    expect(btn.textContent).toBe('Saving…');
    expect(btn.disabled).toBe(true);

    // Before the 500ms floor is reached, still saving
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(btn.textContent).toBe('Saving…');
    expect(btn.disabled).toBe(true);

    // After 500ms total, saving should end and the checkmark should appear
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(btn.textContent).not.toBe('Saving…');
    expect(btn.querySelector('svg')).not.toBeNull();
  });

  it('autosaves an empty sketch when clear happens before a pending sketch autosave', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    );
    mockedWriteProjectTextFile.mockResolvedValue(file);

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    vi.useFakeTimers();
    const props = excalidrawWorkspaceMock.lastProps;
    if (!props?.onChange) throw new Error('expected Excalidraw onChange');

    act(() => {
      props.onChange(
        [{ id: 'baseline', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
      props.onChange(
        [{ id: 'drawn-before-clear', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
    });

    const clearButton = screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement;
    expect(clearButton.disabled).toBe(false);
    act(() => {
      fireEvent.click(clearButton);
    });

    await act(async () => {
      vi.advanceTimersByTime(800);
      await Promise.resolve();
    });

    expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(1);
    const savedText = mockedWriteProjectTextFile.mock.calls[0]?.[2];
    if (typeof savedText !== 'string') throw new Error('expected saved sketch JSON');
    const saved = JSON.parse(savedText) as { elements?: unknown[] };
    expect(saved.elements).toEqual([]);
  });

  it('serializes overlapping sketch autosaves so the latest scene wins', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };
    let resolveFirstSave!: (file: ProjectFile) => void;
    const firstSave = new Promise<ProjectFile>((resolve) => {
      resolveFirstSave = resolve;
    });
    const savedTexts: string[] = [];

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    );
    mockedWriteProjectTextFile.mockImplementation(async (_projectId, _name, text) => {
      savedTexts.push(text);
      return savedTexts.length === 1 ? firstSave : file;
    });

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    vi.useFakeTimers();
    const props = excalidrawWorkspaceMock.lastProps;
    if (!props?.onChange) throw new Error('expected Excalidraw onChange');

    act(() => {
      props.onChange(
        [{ id: 'baseline', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
      props.onChange(
        [{ id: 'autosave-a', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(800);
      await Promise.resolve();
    });

    expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(1);

    act(() => {
      props.onChange(
        [{ id: 'autosave-b', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(800);
      await Promise.resolve();
    });

    expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstSave(file);
      await firstSave;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(2);
    const firstSaved = JSON.parse(savedTexts[0]!) as { elements?: Array<{ id?: string }> };
    const secondSaved = JSON.parse(savedTexts[1]!) as { elements?: Array<{ id?: string }> };
    expect(firstSaved.elements?.[0]?.id).toBe('autosave-a');
    expect(secondSaved.elements?.[0]?.id).toBe('autosave-b');
  });

  it('does not wire Excalidraw library item changes into sketch autosave', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
        libraryItems: [],
      }),
    );
    mockedWriteProjectTextFile.mockResolvedValue(file);

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    const props = excalidrawWorkspaceMock.lastProps;
    expect(props?.onLibraryChange).toBeUndefined();
    expect(props?.initialData?.libraryItems).toBeUndefined();
    expect(mockedWriteProjectTextFile).not.toHaveBeenCalled();
  });

  it('flushes pending sketch autosaves when the workspace unmounts before debounce', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
        libraryItems: [],
      }),
    );
    mockedWriteProjectTextFile.mockResolvedValue(file);

    const { unmount } = render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    const props = excalidrawWorkspaceMock.lastProps;
    if (!props?.onChange) throw new Error('expected Excalidraw onChange');

    act(() => {
      props.onChange([], { viewBackgroundColor: '#ffffff' }, {});
      props.onChange(
        [{ id: 'scene-before-unmount', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
      unmount();
    });

    await waitFor(() => {
      expect(mockedWriteProjectTextFile).toHaveBeenCalledTimes(1);
    });
    const savedText = mockedWriteProjectTextFile.mock.calls[0]?.[2];
    if (typeof savedText !== 'string') throw new Error('expected saved sketch JSON');
    const saved = JSON.parse(savedText) as { elements?: Array<{ id?: string }>; libraryItems?: unknown[] };
    expect(saved.elements?.map((item) => item.id)).toEqual(['scene-before-unmount']);
    expect(saved.libraryItems).toBeUndefined();
  });

  it('preserves a newer sketch scene while its autosave is still debouncing', async () => {
    const file: ProjectFile = {
      name: 'test.sketch.json',
      path: 'test.sketch.json',
      type: 'file',
      size: 100,
      mtime: 1700000000,
      kind: 'sketch',
      mime: 'application/json',
    };
    const writes: Array<{
      text: string;
      resolve: (file: ProjectFile | null) => void;
    }> = [];

    mockedFetchProjectFileText.mockResolvedValue(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    );
    mockedWriteProjectTextFile.mockImplementation((_projectId, _name, text) => new Promise((resolve) => {
      if (typeof text !== 'string') throw new Error('expected saved sketch JSON');
      writes.push({ text, resolve });
    }));

    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['test.sketch.json'], active: 'test.sketch.json' }}
        onTabsStateChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('excalidraw')).toBeTruthy();
    });

    vi.useFakeTimers();
    const props = excalidrawWorkspaceMock.lastProps;
    if (!props?.onChange) throw new Error('expected Excalidraw onChange');

    act(() => {
      props.onChange(
        [{ id: 'baseline', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
      props.onChange(
        [{ id: 'older-scene', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(800);
      await Promise.resolve();
    });
    expect(writes).toHaveLength(1);

    act(() => {
      props.onChange(
        [{ id: 'latest-scene', type: 'rectangle', isDeleted: false }],
        { viewBackgroundColor: '#ffffff' },
        {},
      );
    });

    await act(async () => {
      writes[0]?.resolve(file);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(writes).toHaveLength(2);

    await act(async () => {
      writes[1]?.resolve(file);
      await Promise.resolve();
      await Promise.resolve();
    });

    const firstSaved = JSON.parse(writes[0]?.text ?? '{}') as { elements?: Array<{ id?: string }> };
    const latestSaved = JSON.parse(writes[1]?.text ?? '{}') as { elements?: Array<{ id?: string }> };
    expect(firstSaved.elements?.map((element) => element.id)).toEqual(['older-scene']);
    expect(latestSaved.elements?.map((element) => element.id)).toEqual(['latest-scene']);
  });
});

describe('FileWorkspace add-module menu', () => {
  it('opens the add-module menu with Browser available and Terminal hidden', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={vi.fn()}
      />,
    );

    const addButton = screen.getByTestId('workspace-add-tab');
    expect(addButton.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      fireEvent.click(addButton);
    });

    expect(addButton.getAttribute('aria-expanded')).toBe('true');
    const browserItem = screen.getByRole('button', { name: /New Browser/ });
    const menu = browserItem.closest('[data-testid="tab-launcher-menu"]');
    expect(menu).not.toBeNull();
    expect(screen.queryByRole('button', { name: /New Terminal/ })).toBeNull();

    // The tab strip is a horizontal scroll container that also clips
    // vertically, so the "+" button lives outside it in `.ws-add-tab`
    // and the launcher menu is portaled to <body> -- neither can be clipped
    // by the scrolling bar.
    const tabsBar = document.querySelector('.ws-tabs-bar');
    expect(tabsBar).not.toBeNull();
    expect(tabsBar!.contains(addButton)).toBe(false);
    expect(tabsBar!.contains(menu)).toBe(false);
    expect(addButton.closest('.ws-add-tab')).not.toBeNull();
  });

  it('shows create new then files without a tab-switching section', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['cover.html'],
          active: 'cover.html',
          browserTabs: [
            {
              id: '__browser__:1',
              label: 'Reference Browser',
              title: 'Behance',
              url: 'https://www.behance.net/',
            },
          ],
        }}
        onTabsStateChange={vi.fn()}
      />,
    );

    act(() => {
      fireEvent.click(screen.getByTestId('workspace-add-tab'));
    });

    const scrollBody = screen.getByTestId('tab-launcher-scroll-body');
    const launcher = within(screen.getByTestId('tab-launcher-menu'));
    const createHeader = launcher.getByText('Create new');
    const fileHeader = launcher.getByText('Design Files');

    expect(scrollBody.contains(createHeader)).toBe(true);
    expect(scrollBody.contains(fileHeader)).toBe(true);
    expect(createHeader.compareDocumentPosition(fileHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(launcher.queryByText('Open tabs')).toBeNull();
    expect(launcher.queryByTestId('tab-launcher-tab-result')).toBeNull();
    expect(launcher.queryByText('Behance')).toBeNull();
    expect(launcher.getAllByTestId('tab-launcher-result')).toHaveLength(1);
  });

  it('adds a new browser tab every time the Browser module is selected', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: null }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const addButton = screen.getByTestId('workspace-add-tab');
    for (let i = 0; i < 3; i += 1) {
      act(() => {
        fireEvent.click(addButton);
      });
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: /New Browser/ }));
      });
    }

    const browserTabs = screen
      .getAllByRole('tab')
      .filter((tab) => /Browser(?: \d+)?/.test(tab.textContent ?? ''));
    expect(browserTabs).toHaveLength(3);
    expect(browserTabs.map((tab) => tab.textContent?.trim())).toEqual([
      'Browser',
      'Browser 2',
      'Browser 3',
    ]);
    expect(browserTabs[2]!.getAttribute('aria-selected')).toBe('true');

    const browserPanels = screen
      .getAllByTestId('design-browser-panel')
      .map((panel) => panel.closest('.ws-browser-panel'));
    expect(browserPanels).toHaveLength(3);
    expect(browserPanels[0]!.className).not.toContain('active');
    expect(browserPanels[1]!.className).not.toContain('active');
    expect(browserPanels[2]!.className).toContain('active');
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: [],
      active: '__browser__:3',
      browserTabs: [
        { id: '__browser__:1', insertAfter: '__design_files__', label: 'Browser' },
        { id: '__browser__:2', insertAfter: '__browser__:1', label: 'Browser 2' },
        { id: '__browser__:3', insertAfter: '__browser__:2', label: 'Browser 3' },
      ],
    });
  });

  it('restores persisted browser tabs with their active URL state', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: [],
          active: '__browser__:2',
          browserTabs: [
            {
              id: '__browser__:2',
              insertAfter: '__design_files__',
              label: 'Browser 2',
              title: 'SVG Repo',
              url: 'https://www.svgrepo.com/',
              iconUrl: 'https://www.svgrepo.com/favicon.ico',
            },
          ],
        }}
        onTabsStateChange={vi.fn()}
      />,
    );

    const restoredTab = screen.getByRole('tab', { name: /SVG Repo/ });
    expect(restoredTab.getAttribute('aria-selected')).toBe('true');
    const browserPanel = screen.getByTestId('design-browser-panel');
    expect(browserPanel.dataset.initialUrl).toBe('https://www.svgrepo.com/');
    expect(browserPanel.dataset.initialTitle).toBe('SVG Repo');
    expect(browserPanel.dataset.initialIconUrl).toBe('https://www.svgrepo.com/favicon.ico');
  });

  it('persists browser-tab removal when a browser tab is closed', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: [],
          active: '__browser__:1',
          browserTabs: [
            { id: '__browser__:1', insertAfter: '__design_files__', label: 'Browser' },
          ],
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const restoredTab = screen.getByRole('tab', { name: /Browser/ });
    const closeButton = within(restoredTab).getByRole('button', { name: 'Close tab' });
    act(() => {
      fireEvent.click(closeButton);
    });

    expect(screen.queryByRole('tab', { name: /Browser/ })).toBeNull();
    expect(screen.queryByTestId('design-browser-panel')).toBeNull();
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: [],
      active: '__design_files__',
    });
  });

  it('closes the local-preview tab for a close request and keeps it out of the reopen stack', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['cover.html'],
          active: '__browser__:dev-preview',
          browserTabs: [
            {
              id: '__browser__:dev-preview',
              insertAfter: 'cover.html',
              label: 'Browser',
              url: 'http://127.0.0.1:5173/',
            },
          ],
        }}
        browserCloseRequest={{ tabId: '__browser__:dev-preview', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => {
      expect(onTabsStateChange).toHaveBeenLastCalledWith({
        tabs: ['cover.html'],
        active: 'cover.html',
      });
    });
    expect(screen.queryByTestId('design-browser-panel')).toBeNull();

    // The preview behind the auto-closed tab is gone, so the reopen shortcut
    // must not resurrect a dead address.
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });
    expect(screen.queryByTestId('design-browser-panel')).toBeNull();
    expect(onTabsStateChange).toHaveBeenCalledTimes(1);
  });

  it('keeps a manually closed browser tab available for reopen', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['cover.html'],
          active: '__browser__:dev-preview',
          browserTabs: [
            {
              id: '__browser__:dev-preview',
              insertAfter: 'cover.html',
              label: 'Browser',
              url: 'http://127.0.0.1:5173/',
            },
          ],
        }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    const previewTab = document.querySelector<HTMLElement>(
      '[data-file-tab-id="__browser__:dev-preview"]',
    )!;
    act(() => {
      fireEvent.click(within(previewTab).getByRole('button', { name: 'Close tab' }));
    });
    expect(screen.queryByTestId('design-browser-panel')).toBeNull();

    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByTestId('design-browser-panel')).toBeTruthy());
    expect(onTabsStateChange).toHaveBeenLastCalledWith({
      tabs: ['cover.html'],
      active: '__browser__:dev-preview',
      browserTabs: [
        {
          id: '__browser__:dev-preview',
          insertAfter: 'cover.html',
          label: 'Browser',
          url: 'http://127.0.0.1:5173/',
        },
      ],
    });
  });

  it('ignores a browser close request for a tab that is not open', async () => {
    const onTabsStateChange = vi.fn();
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('cover.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['cover.html'], active: 'cover.html' }}
        browserCloseRequest={{ tabId: '__browser__:dev-preview', nonce: 1 }}
        onTabsStateChange={onTabsStateChange}
      />,
    );

    await waitFor(() => expect(screen.getByRole('tab', { name: /cover\.html/ })).toBeTruthy());
    expect(onTabsStateChange).not.toHaveBeenCalled();
  });

  it('opens the new-tab page list and switches between previewable HTML files', async () => {
    const projectId = 'project-new-tab-page-list';
    const files = [
      workspaceFile('home.html'),
      workspaceFile('detail.html'),
      { ...workspaceFile('folder.html'), type: 'dir' as const },
    ];
    const preview = { taskId: projectId, initialFile: 'home.html', initialSlide: null, close: vi.fn() };
    mockedFetchProjectFileText.mockResolvedValue('<html><body>Preview</body></html>');
    function PreviewWorkspace() {
      const [tabs, setTabs] = useState<OpenTabsState>({ tabs: ['home.html'], active: 'home.html' });
      return <FileWorkspace projectId={projectId} projectKind="prototype" files={files} liveArtifacts={[]}
        onRefreshFiles={vi.fn()} isDeck={false} tabsState={tabs} onTabsStateChange={setTabs} />;
    }
    render(
      <I18nProvider initial="zh-CN">
        <TaskPreviewTabContext.Provider value={preview}>
          <PreviewWorkspace />
        </TaskPreviewTabContext.Provider>
      </I18nProvider>,
    );

    const overlay = (await screen.findByTestId('present-exit')).closest<HTMLElement>('[role="dialog"]')!;
    const presentation = within(overlay);
    fireEvent.click(await presentation.findByRole('button', { name: '展开菜单' }));
    const pages = presentation.getByRole('complementary', { name: '页面列表' });
    expect(within(pages).queryByRole('button', { name: 'folder.html' })).toBeNull();
    expect(within(pages).getByRole('button', { name: 'home.html' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(pages).getByRole('button', { name: 'detail.html' }));
    await waitFor(() => {
      const currentOverlay = screen.getByTestId('present-exit').closest<HTMLElement>('[role="dialog"]')!;
      const activePages = within(currentOverlay).getByRole('complementary', { name: '页面列表' });
      expect(within(activePages).getByRole('button', { name: 'detail.html' })).toHaveAttribute('aria-current', 'page');
    });
  });

  it('remembers the comment page scope and counts only switchable HTML files', async () => {
    const storageKey = 'od-comment-page-scope';
    window.localStorage.removeItem(storageKey);
    const comment = (id: string, filePath: string, overrides: Partial<PreviewComment> = {}): PreviewComment => ({
      id,
      projectId: 'project-1',
      conversationId: 'conversation-1',
      filePath,
      elementId: id,
      selector: `#${id}`,
      label: id,
      text: '',
      htmlHint: '',
      position: { x: 24, y: 32, width: 16, height: 16 },
      note: id,
      status: 'open',
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    });
    const files = [
      ...['home.html', 'settings.html', 'nested/detail.html', 'notes.md'].map(workspaceFile),
      { ...workspaceFile('folder.html'), type: 'dir' as const },
    ];
    const previewComments = [
      comment('home-comment', 'home.html'),
      comment('detail-comment', 'nested/detail.html'),
      comment('resolved-comment', 'settings.html', { status: 'resolved' }),
      comment('detail-reply', 'nested/detail.html', { parentId: 'detail-comment' }),
      comment('notes-comment', 'notes.md'),
      comment('folder-comment', 'folder.html'),
      comment('deleted-file-comment', 'deleted.html'),
    ];
    mockedFetchProjectFileText.mockResolvedValue('<html><body>Preview</body></html>');
    const workspace = (active: string, visibleFiles = files) => (
      <I18nProvider initial="zh-CN">
        <FileWorkspace projectId="project-1" projectKind="prototype" files={visibleFiles} liveArtifacts={[]}
          onRefreshFiles={vi.fn()} isDeck={false} tabsState={{ tabs: [active], active }} onTabsStateChange={vi.fn()}
          previewComments={previewComments} />
      </I18nProvider>
    );
    const openPanel = async () => {
      fireEvent.click(await screen.findByTestId('chrome-comment-panel-toggle'));
      return within(screen.getByTestId('comment-side-panel'));
    };

    try {
      const initial = render(workspace('home.html'));
      const panel = await openPanel();
      expect(panel.getByText('当前页面 · 1 条未解决')).toBeVisible();
      expect(panel.queryByText('点击左侧页面区域，添加一条评论')).toBeNull();
      expect(panel.queryByText('detail-comment')).toBeNull();

      fireEvent.click(panel.getByRole('button', { name: '排序与筛选' }));
      const pageFilter = panel.getByRole('menuitemcheckbox', { name: '显示当前页面的' });
      expect(pageFilter).toBeChecked();
      fireEvent.click(pageFilter);
      expect(panel.getByText('多页面 · 2 条未解决')).toBeVisible();
      expect(panel.getByText('detail-comment')).toBeVisible();
      expect(panel.queryByText('notes-comment')).toBeNull();

      fireEvent.click(panel.getByRole('button', { name: '关闭评论' }));
      expect(screen.queryByTestId('comment-side-panel')).toBeNull();
      expect((await openPanel()).getByText('多页面 · 2 条未解决')).toBeVisible();
      initial.unmount();

      const settings = render(workspace('settings.html'));
      const reopened = await openPanel();
      expect(reopened.getByText('多页面 · 2 条未解决')).toBeVisible();

      settings.rerender(workspace('settings.html', [files[1]!]));
      expect(reopened.getByText('当前页面 · 0 条未解决')).toBeVisible();
      fireEvent.click(reopened.getByRole('button', { name: '排序与筛选' }));
      const singlePageFilter = reopened.getByRole('menuitemcheckbox', { name: '显示当前页面的' });
      expect(singlePageFilter).toBeChecked();
      expect(singlePageFilter).toBeDisabled();

      settings.rerender(workspace('settings.html'));
      expect(reopened.getByText('多页面 · 2 条未解决')).toBeVisible();
      const restoredPageFilter = reopened.getByRole('menuitemcheckbox', { name: '显示当前页面的' });
      expect(restoredPageFilter).not.toBeChecked();
      fireEvent.click(restoredPageFilter);
      expect(reopened.getByText('当前页面 · 0 条未解决')).toBeVisible();
    } finally {
      window.localStorage.removeItem(storageKey);
    }
  });

  it('keeps the pinned brand browser tab mounted while another tab is active', async () => {
    const browserTabs = [
      {
        id: '__browser__:1',
        label: 'Browser',
        title: 'The Economist',
        url: 'https://www.economist.com/',
      },
    ];

    // Without the pin, a browser tab that was never activated this session is
    // not mounted while a file tab is active, so its live (post-wall) DOM can't
    // be read — this is the failure the pin fixes.
    const { unmount } = render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('brand.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['brand.html'], active: 'brand.html', browserTabs }}
        onTabsStateChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('design-browser-panel')).toBeNull();
    unmount();

    // With the pin, the same inactive browser tab stays mounted so the chat
    // "Continue extraction" handler can read its post-wall DOM.
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('brand.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['brand.html'], active: 'brand.html', browserTabs }}
        pinnedBrowserTabId="__browser__:1"
        onTabsStateChange={vi.fn()}
      />,
    );
    const panel = screen.getByTestId('design-browser-panel');
    expect(panel.dataset.initialTitle).toBe('The Economist');
  });

});

describe('FileWorkspace empty-project generation contract', () => {
  it('shows the first-materialization syncing surface instead of mounting a cached workspace tab', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('stale.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['terminal:stale'], active: 'terminal:stale' }}
        onTabsStateChange={vi.fn()}
        materializationPending
      />,
    );

    expect(screen.getByTestId('design-files-syncing')).toBeTruthy();
    expect(screen.queryByTestId('design-files-empty')).toBeNull();
  });

  it('keeps an already-materialized viewer and header actions mounted during route revalidation', async () => {
    const file = workspaceFile('artifact.html');
    const tabsState = { tabs: [file.name], active: file.name };
    const onTabsStateChange = vi.fn();
    const renderWorkspace = (materializationPending: boolean) => (
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[file]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={tabsState}
        onTabsStateChange={onTabsStateChange}
        materializationPending={materializationPending}
        fileActionsBefore={<button type="button">Reveal artifact</button>}
        headerActions={<button type="button">Project action</button>}
      />
    );
    const { rerender } = render(renderWorkspace(false));
    const retainedViewer = screen.getByTestId('retained-file-viewer');

    rerender(renderWorkspace(true));

    expect(screen.getByTestId('retained-file-viewer')).toBe(retainedViewer);
    expect(screen.queryByTestId('design-files-syncing')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reveal artifact' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Project action' })).toBeTruthy();
  });

  function assistantMessage(runStatus: 'running' | 'failed'): ChatMessage {
    return {
      id: `msg-${runStatus}`,
      role: 'assistant',
      content: '',
      createdAt: 1700000000,
      startedAt: 1700000000,
      runId: `run-${runStatus}`,
      runStatus,
      agentId: 'claude',
      preTurnFileNames: [],
      events: [{ kind: 'status', label: runStatus === 'failed' ? 'error' : 'thinking' }],
    };
  }

  // The generation-preview card / transient `generating-tab` were removed: an
  // empty project keeps the plain `design-files-empty` placeholder for running
  // AND failed turns, with no card hijacking the surface.
  it.each(['running', 'failed'] as const)(
    'keeps the design-files empty placeholder and shows no generation card for a %s turn',
    (runStatus) => {
      render(
        <FileWorkspace
          projectId="project-1"
          projectKind="prototype"
          files={[]}
          liveArtifacts={[]}
          onRefreshFiles={vi.fn()}
          isDeck={false}
          streaming={runStatus === 'running'}
          tabsState={{ tabs: [], active: DESIGN_FILES_TAB }}
          onTabsStateChange={vi.fn()}
          messages={[assistantMessage(runStatus)]}
        />,
      );

      expect(screen.queryByTestId('generating-tab')).toBeNull();
      expect(screen.queryByTestId('generation-preview-stage')).toBeNull();
      expect(screen.queryByTestId('preview-run-status')).toBeNull();
      expect(screen.getByTestId('design-files-empty')).toBeTruthy();
    },
  );

  it('keeps delivery recovery in Chat without mounting status over existing preview files', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('previous-design.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: [], active: DESIGN_FILES_TAB }}
        onTabsStateChange={vi.fn()}
        messages={[
          {
            ...assistantMessage('failed'),
            id: 'delivery-failure',
            runStatus: 'succeeded',
            resultDeliveryState: 'no_result',
            sessionMode: 'design',
            endedAt: 1_700_000_012_000,
          },
        ]}
      />,
    );

    expect(screen.queryByTestId('preview-run-status')).toBeNull();
    expect(screen.queryByTestId('preview-run-status-retry')).toBeNull();
    expect(screen.queryByTestId('preview-run-status-view-details')).toBeNull();
  });

  it('does not mount main-preview delivery feedback over a browser tab', async () => {
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('previous-design.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{
          tabs: ['previous-design.html'],
          active: '__browser__:1',
          browserTabs: [{ id: '__browser__:1', label: 'Browser', url: 'https://example.com' }],
        }}
        onTabsStateChange={vi.fn()}
        messages={[
          {
            ...assistantMessage('failed'),
            id: 'browser-delivery-failure',
            runStatus: 'succeeded',
            resultDeliveryState: 'delivery_failed',
            sessionMode: 'design',
            endedAt: 1_700_000_012_000,
          },
        ]}
      />,
    );

    expect(screen.getByTestId('design-browser-panel')).toBeTruthy();
    expect(screen.queryByTestId('preview-run-status')).toBeNull();
  });

  it('does not mount a delivered confirmation over the preview canvas', async () => {
    const now = 1_700_000_012_500;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    render(
      <FileWorkspace
        projectId="project-1"
        projectKind="prototype"
        files={[workspaceFile('delivered-design.html')]}
        liveArtifacts={[]}
        onRefreshFiles={vi.fn()}
        isDeck={false}
        tabsState={{ tabs: ['delivered-design.html'], active: 'delivered-design.html' }}
        onTabsStateChange={vi.fn()}
        messages={[
          {
            ...assistantMessage('failed'),
            id: 'delivery-succeeded',
            runStatus: 'succeeded',
            resultDeliveryState: 'delivered',
            sessionMode: 'design',
            startedAt: now - 4_000,
            endedAt: now - 1_000,
          },
        ]}
      />,
    );

    expect(screen.queryByTestId('preview-run-status')).toBeNull();
  });
});
