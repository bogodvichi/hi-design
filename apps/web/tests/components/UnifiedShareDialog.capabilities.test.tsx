// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommunityModelContext } from '../../src/state/community-model';
import * as toastContext from '../../src/components/toast-context';
import { UnifiedShareDialog } from '../../src/components/UnifiedShareDialog';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFixture } from '../helpers/workspace-context';

const RUNTIME_PUBLIC_BASE = 'https://hdw.example.test/hik-plugin/hidesign-web';

beforeEach(() => {
  stubHdwFetch();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderDialog(props: Partial<ComponentProps<typeof UnifiedShareDialog>> = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <UnifiedShareDialog
        projectId="project-1"
        workspaceId="workspace-1"
        projectName="项目一"
        workspaceContext={null}
        onClose={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

function stubHdwFetch(options: {
  existingData?: unknown;
  generatedData?: unknown;
  syncIntentStatus?: number;
  syncIntentData?: unknown;
  revokeResponse?: { code: number; data?: { deleted: boolean } };
} = {}) {
  let { existingData = null } = options;
  const {
    generatedData = { token: 'generated-token' },
    syncIntentStatus = 200,
    syncIntentData = { ok: true, syncState: 'synced', publishedVersion: 1 },
    revokeResponse = { code: 0, data: { deleted: true } },
  } = options;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/hdw/runtime-config') {
      return Response.json({ sharePublicBase: `${RUNTIME_PUBLIC_BASE}/` });
    }
    if (
      url === '/api/projects/project-1/collab/sync-intent'
      && init?.method === 'POST'
    ) {
      return Response.json(syncIntentData, { status: syncIntentStatus });
    }
    if (url.startsWith('/api/hdw/api/share-link?')) {
      if (init?.method === 'DELETE') {
        if (revokeResponse.data?.deleted) existingData = null;
        return Response.json(revokeResponse);
      }
      return Response.json({ code: 0, data: existingData });
    }
    if (url === '/api/hdw/api/share-link/generate' && init?.method === 'POST') {
      existingData = generatedData;
      return Response.json({ code: 0, data: generatedData });
    }
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function getEnabledGenerateButton(): Promise<HTMLButtonElement> {
  const button = screen.getByRole('button', { name: '生成链接' }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

describe('UnifiedShareDialog capabilities', () => {
  it('uses the active conversation choice and ignores the previous model response', async () => {
    let finish!: (response: Response) => void;
    const http = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ designNotes: 'Current' }));
    vi.stubGlobal('fetch', http);
    const dialog = (model: string) => (
      <I18nProvider initial="zh-CN">
        <CommunityModelContext.Provider value={{ conversationId: 'active', executionSelection: { kind: 'cli', agentId: 'codex', model } }}>
          <UnifiedShareDialog projectId="project-1" workspaceId="workspace-1" projectName="Grid"
            workspaceContext={null} onClose={vi.fn()} />
        </CommunityModelContext.Provider>
      </I18nProvider>
    );
    const view = render(dialog('first'));
    view.rerender(dialog('second'));
    await screen.findByDisplayValue('Current');
    expect(JSON.parse(http.mock.calls[1]![1].body)).toMatchObject({
      conversationId: 'active', executionSelection: { kind: 'cli', agentId: 'codex', model: 'second' },
    });
    finish(Response.json({ designNotes: 'Outdated' }));
    await waitFor(() => expect(screen.getByDisplayValue('Current')).toBeTruthy());
  });

  it('offers the five headings for manual entry without publishing a blank outline', async () => {
    const http = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ name: 'test' }));
    vi.stubGlobal('fetch', http);
    renderDialog();
    await screen.findByText('生成失败');
    const field = screen.getByLabelText('设计说明') as HTMLTextAreaElement;
    const headings = ['## 视觉风格', '## 布局结构', '## 设计规范', '## 组件构成', '## 交互方式'];
    expect(field.placeholder).toBe(headings.join('\n'));
    expect(field.value).toBe('');
    fireEvent.focus(field);
    expect(field.value.trim().split(/\n+/)).toEqual(headings);
    expect(screen.queryByRole('button', { name: '插入模板' })).toBeNull();
    fireEvent.blur(field);
    expect(field.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '发布' }));
    await waitFor(() => expect(http).toHaveBeenCalledTimes(2));
    expect(JSON.parse(http.mock.calls[1]![1].body).designNotes).toBeFalsy();
  });

  it('cancels generation, immediately unlocks notes and ignores late results', async () => {
    let finish!: (response: Response) => void;
    const http = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ cancelled: true }))
      .mockResolvedValueOnce(Response.json({ designNotes: '新说明' }));
    vi.stubGlobal('fetch', http);
    renderDialog();
    const field = await screen.findByLabelText('设计说明') as HTMLTextAreaElement;
    const request = http.mock.calls[0]![1];
    fireEvent.click(screen.getByRole('button', { name: '取消生成' }));
    expect(field.readOnly).toBe(false);
    expect(request.signal.aborted).toBe(true);
    expect(http.mock.calls[1]![0]).toBe('/api/community/design-analysis/cancel');
    expect(JSON.parse(http.mock.calls[1]![1].body)).toEqual({ analysisId: JSON.parse(request.body).analysisId });
    expect(screen.queryByText('AI 生成中')).toBeNull();
    fireEvent.focus(field);
    expect(field.value).toContain('## 视觉风格');
    fireEvent.change(field, { target: { value: '我来填写' } });
    await act(async () => { finish(Response.json({ designNotes: '迟到的说明' })); });
    expect(field.value).toBe('我来填写');
    expect(screen.queryByText('生成失败')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '重新生成' }));
    await screen.findByDisplayValue('新说明');
  });

  it('restores the original text when regeneration is cancelled', async () => {
    const http = vi.fn().mockResolvedValueOnce(Response.json({ designNotes: '原说明' }))
      .mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(Response.json({ cancelled: true }));
    vi.stubGlobal('fetch', http);
    renderDialog();
    const field = await screen.findByDisplayValue('原说明') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: '保留我的修改' } });
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '重新生成' }));
    fireEvent.click(screen.getByRole('button', { name: '取消生成' }));
    expect(field.readOnly).toBe(false);
    expect(field.value).toBe('保留我的修改');
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('locks notes during generation but allows publishing and restores editing on success', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>(resolve => { finish = resolve; })));
    renderDialog();
    const field = await screen.findByLabelText('设计说明') as HTMLTextAreaElement;
    expect(field.readOnly).toBe(true);
    expect(field.disabled).toBe(false);
    expect(screen.getByRole('button', { name: '发布' })).toBeEnabled();
    expect(screen.getByText('AI 生成中')).toHaveAttribute('data-tooltip', expect.stringContaining('可直接发布'));
    fireEvent.focus(field);
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: 'blocked' } });
    expect(field.value).toBe('');
    await act(async () => { finish(Response.json({ designNotes: 'AI 结果' })); });
    expect(field.value).toBe('AI 结果');
    expect(field.readOnly).toBe(false);
    expect(screen.queryByText('AI 生成中')).toBeNull();
    fireEvent.change(field, { target: { value: '编辑结果' } });
    expect(field.value).toBe('编辑结果');
  });

  it.each([
    ['Design model unavailable', '模型不可用'],
    ['Design output truncated', '截断'],
  ])('unlocks manual entry and explains %s in the failure tooltip', async (message, reason) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { message } }, { status: 502 })));
    renderDialog();
    expect(await screen.findByText('生成失败')).toHaveAttribute('data-tooltip', expect.stringContaining(reason));
    const field = screen.getByLabelText('设计说明') as HTMLTextAreaElement;
    expect(field.readOnly).toBe(false);
    fireEvent.change(field, { target: { value: '手动说明' } });
    expect(field.value).toBe('手动说明');
    expect(screen.queryByText('生成失败')).toBeNull();
  });

  it('keeps edited notes until the user confirms regeneration and a replacement is available', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ designNotes: '左右分栏' }))
      .mockResolvedValueOnce(Response.json({}, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ designNotes: '两列布局' }));
    vi.stubGlobal('fetch', fetchMock);
    renderDialog();
    const field = await screen.findByDisplayValue('左右分栏');
    fireEvent.change(field, { target: { value: '保留左侧导航' } });
    const regenerate = () => fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    regenerate();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取消' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    regenerate();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '重新生成' }));
    await screen.findByText('生成失败');
    expect(field).toHaveValue('保留左侧导航');
    regenerate();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '重新生成' }));
    await screen.findByDisplayValue('两列布局');
  });

  it('publishes using the task membership instead of the current navigation workspace', async () => {
    const http = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ designNotes: 'Grid' }));
    vi.stubGlobal('fetch', http);
    renderDialog({
      workspaceContext: workspaceContextFixture({ workspaceId: 'ambient', workspaceMemberId: 'other' }),
      publishIdentity: { workspaceId: 'task-space', workspaceMemberId: 'editor' },
    });
    await screen.findByDisplayValue('Grid');
    fireEvent.click(screen.getByRole('button', { name: '发布' }));
    await waitFor(() => expect(http).toHaveBeenCalledWith('/api/projects/project-1/publish-community',
      expect.objectContaining({ headers: expect.objectContaining({
        'x-od-workspace-id': 'task-space', 'x-od-workspace-member-id': 'editor',
      }) })));
  });

  it('shows community, file and link sharing for a project creator', () => {
    renderDialog({ canPublishToCommunity: true, canShareFile: true });

    expect(screen.getByRole('tab', { name: '社区' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '分享文件' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '分享链接' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '社区' }).getAttribute('aria-selected')).toBe('true');
  });

  it('shows only share link for an allowed non-creator role', () => {
    renderDialog({ canPublishToCommunity: false, canShareFile: false });

    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '分享文件' })).toBeNull();
    expect(screen.getByRole('tab', { name: '分享链接' }).getAttribute('aria-selected')).toBe('true');
  });

  it('uploads the personal project before generating a team link', async () => {
    const workspaceContext = workspaceContextFixture({
      workspaceId: 'kt7pwus8k23k0sy2x52avt7xv',
      workspaceMemberId: 'member-1',
      role: 'member',
    });
    const fetchMock = stubHdwFetch({ generatedData: { token: 'team-token' } });
    renderDialog({ workspaceContext, canPublishToCommunity: false, canShareFile: false });
    fireEvent.click(await getEnabledGenerateButton());
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(
        ([url]) => String(url) === '/api/hdw/api/share-link/generate',
      )).toBe(true);
    });

    const syncIndex = fetchMock.mock.calls.findIndex(
      ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
    );
    const generateIndex = fetchMock.mock.calls.findIndex(
      ([url]) => String(url) === '/api/hdw/api/share-link/generate',
    );
    expect(syncIndex).toBeGreaterThan(-1);
    expect(generateIndex).toBeGreaterThan(syncIndex);

    const syncCall = fetchMock.mock.calls[syncIndex];
    const syncInit = syncCall?.[1] as RequestInit;
    const syncHeaders = new Headers(syncInit.headers);
    expect(syncHeaders.get('x-od-workspace-id')).toBe('kt7pwus8k23k0sy2x52avt7xv');
    expect(syncHeaders.get('x-od-workspace-member-id')).toBe('member-1');
    expect(JSON.parse(String(syncInit.body))).toEqual({
      event: 'project_team_share_requested',
    });

    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/move'))).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/workspace-scope'))).toBe(false);

    expect(await screen.findByDisplayValue(
      `${RUNTIME_PUBLIC_BASE}/hdw/share/team-token`,
    )).toBeTruthy();
  });

  it('generates a member link from the published team project without uploading read-only content', async () => {
    const fetchMock = stubHdwFetch({ syncIntentStatus: 403 });
    renderDialog({
      workspaceContext: workspaceContextFixture({ workspaceId: 'workspace-1', workspaceMemberId: 'viewer', role: 'member' }),
      canPublishToCommunity: false, canShareFile: false, publishBeforeGenerate: false,
    });
    fireEvent.click(await getEnabledGenerateButton());
    expect(await screen.findByDisplayValue(`${RUNTIME_PUBLIC_BASE}/hdw/share/generated-token`)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/sync-intent'))).toBe(false);
  });

  it('reports a generation error instead of claiming there is no share link', async () => {
    const notify = vi.spyOn(toastContext, 'notifyToast').mockImplementation(() => {});
    stubHdwFetch({ generatedData: null });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/hdw/runtime-config') return Response.json({ sharePublicBase: RUNTIME_PUBLIC_BASE });
      if (init?.method === 'POST') return Response.json({ code: -1, error: 'No HTML files found in the project manifest' });
      return Response.json({ code: 0, data: null });
    });
    renderDialog({ canPublishToCommunity: false, canShareFile: false });
    fireEvent.click(await getEnabledGenerateButton());
    await waitFor(() => expect(screen.getByRole('button', { name: '生成链接' })).not.toBeDisabled());
    expect(screen.queryByText('暂无分享链接')).toBeNull();
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error', message: expect.not.stringContaining('暂无分享链接') }));
  });

  it('uses the runtime workspace and member identity for every owner request', async () => {
    const runtimeWorkspaceId = 'kt7pwus8k23k0sy2x52avt7xv';
    const workspaceContext = workspaceContextFixture({
      workspaceId: runtimeWorkspaceId,
      workspaceMemberId: 'member-shared-team',
      role: 'member',
    });
    const fetchMock = stubHdwFetch({ generatedData: { token: 'owner-token' } });
    renderDialog({
      workspaceId: 'stale-workspace-prop',
      workspaceContext,
      canPublishToCommunity: false,
      canShareFile: false,
    });

    const existingLinkCall = await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url]) => String(url).startsWith('/api/hdw/api/share-link?'),
      );
      expect(call).toBeTruthy();
      return call!;
    });
    const existingLinkUrl = new URL(
      String(existingLinkCall[0]),
      'https://daemon.example.test',
    );
    const existingLinkHeaders = new Headers(
      (existingLinkCall[1] as RequestInit | undefined)?.headers,
    );
    expect(existingLinkUrl.searchParams.get('workspace_id')).toBe(runtimeWorkspaceId);
    expect(existingLinkHeaders.get('x-od-workspace-id')).toBe(runtimeWorkspaceId);
    expect(existingLinkHeaders.get('x-od-workspace-member-id')).toBe('member-shared-team');

    fireEvent.click(await getEnabledGenerateButton());
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(
        ([url]) => String(url) === '/api/hdw/api/share-link/generate',
      )).toBe(true);
    });

    const syncCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
    );
    const syncHeaders = new Headers((syncCall?.[1] as RequestInit | undefined)?.headers);
    expect(syncHeaders.get('x-od-workspace-id')).toBe(runtimeWorkspaceId);
    expect(syncHeaders.get('x-od-workspace-member-id')).toBe('member-shared-team');

    const generateCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === '/api/hdw/api/share-link/generate',
    );
    const generateHeaders = new Headers(
      (generateCall?.[1] as RequestInit | undefined)?.headers,
    );
    expect(generateHeaders.get('x-od-workspace-id')).toBe(runtimeWorkspaceId);
    expect(generateHeaders.get('x-od-workspace-member-id')).toBe('member-shared-team');
    expect(JSON.parse(String((generateCall?.[1] as RequestInit | undefined)?.body))).toEqual({
      project_id: 'project-1',
      workspace_id: runtimeWorkspaceId,
      public_base: RUNTIME_PUBLIC_BASE,
    });
  });

  it('short-circuits link generation when the team upload fails', async () => {
    const workspaceContext = workspaceContextFixture({
      workspaceId: 'kt7pwus8k23k0sy2x52avt7xv',
      workspaceMemberId: 'member-1',
      role: 'member',
    });
    const fetchMock = stubHdwFetch({
      syncIntentStatus: 502,
      syncIntentData: { error: 'TEAM_PROJECT_PUBLISH_UNAVAILABLE' },
    });
    renderDialog({ workspaceContext, canPublishToCommunity: false, canShareFile: false });

    fireEvent.click(await getEnabledGenerateButton());

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(
        ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
      )).toBe(true);
      expect(screen.getByRole('button', { name: '生成链接' })).not.toBeDisabled();
    });
    expect(fetchMock.mock.calls.some(
      ([url]) => String(url) === '/api/hdw/api/share-link/generate',
    )).toBe(false);
  });

  it('requires confirmed sync state before generating the link', async () => {
    const workspaceContext = workspaceContextFixture({
      workspaceId: 'kt7pwus8k23k0sy2x52avt7xv',
      workspaceMemberId: 'member-1',
      role: 'member',
    });
    const fetchMock = stubHdwFetch({
      syncIntentData: { ok: true, syncState: 'pending_upload' },
    });
    renderDialog({ workspaceContext, canPublishToCommunity: false, canShareFile: false });

    fireEvent.click(await getEnabledGenerateButton());

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(
        ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
      )).toBe(true);
      expect(screen.getByRole('button', { name: '生成链接' })).not.toBeDisabled();
    });
    expect(fetchMock.mock.calls.some(
      ([url]) => String(url) === '/api/hdw/api/share-link/generate',
    )).toBe(false);
  });

  it('never exposes generation to a guest, even if the link has not been created', async () => {
    renderDialog({ canPublishToCommunity: false, canShareFile: false, canGenerateLink: false });
    expect(await screen.findByText('暂无分享链接，请联系项目成员生成')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '生成链接' })).toBeNull();
  });

  it('generates a shared-with-me link without owner workspace identity headers', async () => {
    const fetchMock = stubHdwFetch({ generatedData: { token: 'shared-token' } });

    renderDialog({
      workspaceId: 'owner-workspace',
      workspaceContext: null,
      canPublishToCommunity: false,
      canShareFile: false,
    });

    fireEvent.click(await getEnabledGenerateButton());

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/hdw/api/share-link/generate')).toBe(true);
    });

    const generateCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/api/hdw/api/share-link/generate',
    );
    expect(generateCall).toBeTruthy();
    const init = generateCall?.[1] as RequestInit;
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({
      project_id: 'project-1',
      workspace_id: 'owner-workspace',
      public_base: RUNTIME_PUBLIC_BASE,
    });
    expect(fetchMock.mock.calls.some(
      ([input]) => String(input) === '/api/projects/project-1/collab/sync-intent',
    )).toBe(false);
  });

  it('re-syncs the project before every link generation', async () => {
    const workspaceContext = workspaceContextFixture({
      workspaceId: 'kt7pwus8k23k0sy2x52avt7xv',
      workspaceMemberId: 'member-1',
      role: 'member',
    });
    const fetchMock = stubHdwFetch();
    renderDialog({ workspaceContext, canPublishToCommunity: false, canShareFile: false });

    fireEvent.click(await getEnabledGenerateButton());
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(
        ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
      )).toHaveLength(1);
    });
    await screen.findByDisplayValue(`${RUNTIME_PUBLIC_BASE}/hdw/share/generated-token`);

    fireEvent.click(screen.getByRole('button', { name: '重新生成链接' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(
        ([url]) => String(url) === '/api/projects/project-1/collab/sync-intent',
      )).toHaveLength(2);
    });
  });

  it('gates Vue sharing behind a compiled artifact', async () => {
    const onClose = vi.fn();
    let resolveCompile: (() => void) | undefined;
    const onCompileArtifact = vi.fn(() => new Promise<void>((resolve) => {
      resolveCompile = resolve;
    }));
    renderDialog({
      vueCompileRequired: true,
      vueCompileState: 'uncompiled',
      onCompileArtifact,
      onClose,
    });

    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '分享文件' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '分享链接' })).toBeNull();
    expect(screen.getByText('当前成果物未编译，编译后才可分享')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '编译' }));
    expect(onCompileArtifact).toHaveBeenCalledTimes(1);
    expect(screen.getByText('正在编译成果物', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '编译' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).not.toBeDisabled();

    resolveCompile?.();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '编译' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks tabbed sharing while the previous Vue build failed', () => {
    const onCompileArtifact = vi.fn();
    renderDialog({
      vueCompileRequired: true,
      vueCompileState: 'failed',
      onCompileArtifact,
    });

    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '分享文件' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '分享链接' })).toBeNull();
    expect(screen.getByText('当前成果物未编译，编译后才可分享')).toBeTruthy();

    const compileButton = screen.getByRole('button', { name: '编译' });
    expect(compileButton).not.toBeDisabled();
    fireEvent.click(compileButton);
    expect(onCompileArtifact).toHaveBeenCalledTimes(1);
  });

  it('shows a first-build compiling state with only cancel enabled', () => {
    const onCompileArtifact = vi.fn();
    renderDialog({
      vueCompileRequired: true,
      vueCompileState: 'building',
      vueArtifactPresent: false,
      onCompileArtifact,
    });

    expect(screen.getByText('正在编译成果物', { selector: 'p' })).toBeTruthy();
    expect(document.querySelector('[class*="vueCompileIconLoading"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: '编译' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).not.toBeDisabled();
    expect(screen.queryByRole('tab', { name: '分享链接' })).toBeNull();
    expect(onCompileArtifact).not.toHaveBeenCalled();
  });

  it('asks whether to continue sharing when the Vue artifact is stale', () => {
    const onCompileArtifact = vi.fn();
    renderDialog({
      canPublishToCommunity: true,
      canShareFile: true,
      vueCompileRequired: true,
      vueCompileState: 'stale',
      onCompileArtifact,
    });

    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
    expect(screen.getByText('当前成果物编译未更新，是否继续分享？')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '更新编译' }));
    expect(onCompileArtifact).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
  });

  it('continues sharing a stale artifact in every tab without compile content', () => {
    const onCompileArtifact = vi.fn();
    renderDialog({
      canPublishToCommunity: true,
      canShareFile: true,
      vueCompileRequired: true,
      vueCompileState: 'stale',
      onCompileArtifact,
    });

    fireEvent.click(screen.getByRole('button', { name: '继续分享' }));

    for (const tabName of ['社区', '分享文件', '分享链接']) {
      const tab = screen.getByRole('tab', { name: tabName });
      fireEvent.click(tab);
      expect(tab.getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('button', { name: '返回编译' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: '更新编译' })).toBeNull();
      expect(screen.queryByRole('button', { name: '重新编译' })).toBeNull();
      expect(screen.queryByText(/源码在上次编译后有修改/)).toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: '返回编译' }));
    expect(screen.getByText('当前成果物编译未更新，是否继续分享？')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: '社区' })).toBeNull();
    expect(onCompileArtifact).not.toHaveBeenCalled();
  });

  it('disables recompile and continue actions while a stale rebuild is in progress', () => {
    renderDialog({
      vueCompileRequired: true,
      vueCompileState: 'building',
      vueArtifactPresent: true,
      onCompileArtifact: vi.fn(),
    });

    expect(screen.getByText('正在编译成果物', { selector: 'p' })).toBeTruthy();
    expect(document.querySelector('[class*="vueCompileIconLoading"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: '重新编译' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '继续分享' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).not.toBeDisabled();
    expect(screen.queryByRole('tab', { name: '分享链接' })).toBeNull();
  });

  it('enters the stale rebuilding state immediately after requesting recompilation', async () => {
    stubHdwFetch({ existingData: { token: 'existing-token' } });
    let resolveCompile: (() => void) | undefined;
    const onCompileArtifact = vi.fn(() => new Promise<void>((resolve) => {
      resolveCompile = resolve;
    }));
    renderDialog({
      canPublishToCommunity: false,
      canShareFile: false,
      vueCompileRequired: true,
      vueCompileState: 'stale',
      vueArtifactPresent: true,
      onCompileArtifact,
    });

    fireEvent.click(screen.getByRole('button', { name: '更新编译' }));
    expect(onCompileArtifact).toHaveBeenCalledTimes(1);
    expect(screen.getByText('正在编译成果物', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '重新编译' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '继续分享' })).toBeDisabled();

    resolveCompile?.();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '更新编译' })).not.toBeDisabled();
    });
  });

  it('shares a current Vue artifact without compile actions', async () => {
    stubHdwFetch({ existingData: { token: 'existing-token' } });
    renderDialog({
      canPublishToCommunity: false,
      canShareFile: false,
      vueCompileRequired: true,
      vueCompileState: 'ready',
      vueArtifactPresent: true,
      onCompileArtifact: vi.fn(),
    });

    expect(await screen.findByDisplayValue(`${RUNTIME_PUBLIC_BASE}/hdw/share/existing-token`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新编译' })).toBeNull();
    expect(screen.queryByRole('button', { name: '返回编译' })).toBeNull();
  });

  it('requests the runtime share base and prefers the full URL returned by HDW', async () => {
    const fullUrl = 'https://share.example.test/published/existing-token';
    const fetchMock = stubHdwFetch({
      existingData: {
        token: 'existing-token',
        url: fullUrl,
      },
    });

    renderDialog({ canPublishToCommunity: false, canShareFile: false });

    expect(await screen.findByDisplayValue(fullUrl)).toBeTruthy();
    const configCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/api/hdw/runtime-config',
    );
    expect(configCall?.[1]).toMatchObject({ cache: 'no-store' });

    const shareLinkCall = fetchMock.mock.calls.find(
      ([input]) => String(input).startsWith('/api/hdw/api/share-link?'),
    );
    expect(shareLinkCall).toBeTruthy();
    const requestUrl = new URL(
      String(shareLinkCall?.[0]),
      'https://daemon.example.test',
    );
    expect(requestUrl.searchParams.get('project_id')).toBe('project-1');
    expect(requestUrl.searchParams.get('workspace_id')).toBe('workspace-1');
    expect(requestUrl.searchParams.get('public_base')).toBe(RUNTIME_PUBLIC_BASE);
  });

  it('shows the generate affordance when HDW returns a null data payload', async () => {
    stubHdwFetch({ existingData: null });

    renderDialog({ canPublishToCommunity: false, canShareFile: false });

    expect(await screen.findByText('点击右下角的"生成链接"以创建分享链接。')).toBeTruthy();
    expect(await getEnabledGenerateButton()).toBeTruthy();
  });

  it('lets the task owner confirm revocation of a generated link', async () => {
    const fetchMock = stubHdwFetch();
    const workspaceContext = workspaceContextFixture({ workspaceId: 'current-workspace', workspaceMemberId: 'task-owner' });
    const props = { canPublishToCommunity: false, canShareFile: false, canRevokeLink: true, workspaceContext };
    const { unmount } = renderDialog(props);
    expect(screen.queryByRole('button', { name: '撤销链接' })).toBeNull();
    fireEvent.click(await getEnabledGenerateButton());
    fireEvent.click(await screen.findByRole('button', { name: '撤销链接' }));
    const confirmation = within(screen.getByRole('alertdialog', { name: '撤销链接' }));
    fireEvent.click(confirmation.getByRole('button', { name: '返回' }));
    expect(screen.getByRole('textbox', { name: '分享链接' })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '撤销链接' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '停用' }));
    await screen.findByRole('button', { name: '生成链接' });
    expect(fetchMock).toHaveBeenCalledWith('/api/hdw/api/share-link?project_id=project-1&workspace_id=current-workspace', expect.objectContaining({
      method: 'DELETE',
      headers: expect.objectContaining({ 'x-od-workspace-member-id': 'task-owner' }),
    }));
    expect(screen.queryByRole('textbox', { name: '分享链接' })).toBeNull();
    unmount();
    renderDialog(props);
    await getEnabledGenerateButton();
    expect(screen.queryByRole('button', { name: '撤销链接' })).toBeNull();
  });

  it('keeps an existing link when the server rejects revocation', async () => {
    const notify = vi.spyOn(toastContext, 'notifyToast').mockImplementation(() => {});
    stubHdwFetch({ existingData: { token: 'existing-token' }, revokeResponse: { code: -1 } });
    renderDialog({ canPublishToCommunity: false, canShareFile: false, canRevokeLink: true });
    fireEvent.click(await screen.findByRole('button', { name: '撤销链接' }));
    const confirmation = within(screen.getByRole('alertdialog'));
    fireEvent.click(confirmation.getByRole('button', { name: '停用' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith({ message: '撤销分享链接失败，请重试。', tone: 'error' }));
    fireEvent.click(confirmation.getByRole('button', { name: '返回' }));
    expect(screen.getByRole('textbox', { name: '分享链接' })).toHaveValue(`${RUNTIME_PUBLIC_BASE}/hdw/share/existing-token`);
  });

  it('does not offer revocation to someone who can generate a link without owning the task', async () => {
    stubHdwFetch({ existingData: { token: 'existing-token' } });
    renderDialog({ canPublishToCommunity: false, canShareFile: false });
    await screen.findByRole('textbox', { name: '分享链接' });
    expect(screen.getByRole('button', { name: '重新生成链接' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '撤销链接' })).toBeNull();
  });
});
