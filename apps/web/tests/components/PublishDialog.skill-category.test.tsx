// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import * as auth from '../../src/auth/auth';
import { PublishDialog } from '../../src/components/PublishDialog';
import { ToastProvider } from '../../src/components/ToastProvider';
import { buildZip } from '../../src/runtime/zip';

const {
  uploadSkillToCloudMock,
  importProjectFilesMock,
  importProjectZipMock,
  getOpenDesignHostMock,
  fetchProjectFilesMock,
  navigateMock,
} = vi.hoisted(() => ({
  uploadSkillToCloudMock: vi.fn(),
  importProjectFilesMock: vi.fn(),
  importProjectZipMock: vi.fn(),
  getOpenDesignHostMock: vi.fn(),
  fetchProjectFilesMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock('../../src/router', () => ({ navigate: navigateMock }));

vi.mock('../../src/providers/registry', () => ({
  fetchProjectFiles: fetchProjectFilesMock,
  openFolderDialog: vi.fn(),
  projectFileUrl: vi.fn((projectId: string, name: string) => `/api/projects/${projectId}/raw/${name}`),
  uploadSkillToCloud: uploadSkillToCloudMock,
}));

vi.mock('@open-design/host', () => ({
  getOpenDesignHost: getOpenDesignHostMock,
}));

vi.mock('../../src/state/projects', () => ({
  importProjectFiles: importProjectFilesMock,
  importProjectZip: importProjectZipMock,
  resolvedWorkspaceContextForWrite: (state: any) => state.context ?? null,
}));

vi.mock('../../src/collab/useWorkspaceContext', () => ({
  currentWorkspaceAccountGeneration: () => 0,
  readWorkspaceDirectoryForCurrentGeneration: async () => {
    const response = await fetch('/api/workspace/directory');
    return response.json();
  },
  workspaceContextFromDirectoryItem: (item: any) => ({
    workspaceId: item.workspaceId,
    workspaceType: item.workspaceType,
    workspaceMemberId: item.workspaceMemberId,
    role: item.role ?? 'owner',
    memberStatus: item.memberStatus ?? 'active',
    lifecycleState: item.lifecycleState ?? 'active',
    permissions: {},
  }),
  useWorkspaceContext: () => ({
    context: {
      workspaceId: 'workspace-1',
      workspaceType: 'team',
      workspaceMemberId: 'member-1',
      role: 'owner',
      memberStatus: 'active',
      lifecycleState: 'active',
      permissions: {},
    },
    loading: false,
  }),
}));

vi.mock('../../src/collab/workspace-identity', () => ({
  workspaceProjectHeaders: (context: any) => ({
    'x-od-workspace-id': context.workspaceId,
    'x-od-workspace-member-id': context.workspaceMemberId,
    'x-od-workspace-type': context.workspaceType,
  }),
}));

vi.mock('../../src/utils/platform', () => ({
  isMacPlatform: () => false,
}));

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function skillZipFile(entries: { path: string; content: string }[]): Promise<File> {
  const blob = buildZip(entries);
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
  const file = new File([bytes], 'skill.zip', { type: 'application/zip' });
  Object.defineProperty(file, 'slice', { value: (start = 0, end = file.size) => ({ arrayBuffer: async () => bytes.slice(start, end) }) });
  return file;
}

describe('PublishDialog Skill category', () => {
  it.each(['SKILL.md', '2SKILL.md', 'design-review.md'])('publishes a deeply nested native folder with entry %s', async entryName => {
    const onPublish = vi.fn();
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource: vi.fn().mockResolvedValue({
      ok: true, kind: 'folder', folderName: 'wrapper', files: [
        { path: `one/two/three/${entryName}`, data: new TextEncoder().encode('---\nname: nested-native\n---\n# Skill').buffer },
        { path: 'one/two/three/references/four/example.md', data: new TextEncoder().encode('Example').buffer },
        { path: 'README.md', data: new TextEncoder().encode('Wrapper only').buffer },
      ],
    }) } });
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));
    await screen.findByText('wrapper');
    const summary = screen.getByRole('group', { name: '已选择的 Skill' });
    expect(summary).toHaveTextContent('wrapper');
    expect(summary).toHaveTextContent('3 个文件');
    expect(summary).toHaveTextContent(/\d+ B/);
    expect(summary).toContainElement(screen.getByRole('button', { name: '删除已导入 Skill' }));
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    const publish = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publish).not.toBeDisabled());
    fireEvent.click(publish);
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
    expect(onPublish.mock.calls[0]![0].upload.map((entry: { path: string }) => entry.path))
      .toEqual(['SKILL.md', 'references/four/example.md']);
  });

  it.each([
    { entries: [{ path: 'one/two/three/SKILL.md', content: '---\nname: nested-zip\n---' }], error: null },
    { entries: [{ path: 'one/two/three/2SKILL.md', content: '---\nname: nested-zip\n---' }], error: null },
    { entries: [{ path: 'SKILL.md', content: 'First' }, { path: 'one/two/SKILL.md', content: 'Second' }], error: '无法上传多个skill，请单独上传' },
    { entries: [{ path: 'one/two/example.txt', content: 'Example' }], error: '未找到skill.md文件' },
  ])('validates a ZIP selected through the file input (error=$error)', async ({ entries, error }) => {
    const onPublish = vi.fn();
    const file = await skillZipFile(entries);
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    const publish = screen.getByRole('button', { name: '确认发布' });
    if (error) {
      expect(await screen.findByRole('alert')).toHaveTextContent(error);
      expect(publish).toBeDisabled();
      expect(onPublish).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(publish).not.toBeDisabled());
      fireEvent.click(publish);
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ name: 'nested-zip', upload: { zip: file } })));
    }
  });

  it('rejects a folder containing multiple nested Skills', async () => {
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource: vi.fn().mockResolvedValue({
      ok: true, kind: 'folder', folderName: 'multiple', files: ['one/SKILL.md', 'two/three/skill.md'].map(path => ({ path, data: new TextEncoder().encode('---\nname: skill\n---').buffer })),
    }) } });
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法上传多个skill，请单独上传');
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('shows a readable error for a corrupt ZIP', async () => {
    const file = new File(['bad'], 'broken.zip');
    Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) });
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [file] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('ZIP 包无法读取，请确认文件未损坏后重新选择。');
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('reports a nested directory read failure instead of silently skipping it', async () => {
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    const entry = { isFile: false, isDirectory: true, name: 'folder', createReader: () => ({
      readEntries: (_success: unknown, failure: (error: DOMException) => void) => failure(new DOMException('Denied', 'NotReadableError')),
    }) };
    fireEvent.drop(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }), { dataTransfer: { files: [], items: [{ webkitGetAsEntry: () => entry }] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('文件读取失败，请检查访问权限后重新选择。');
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it.each([
    { code: 'SKILL_MD_NOT_FOUND', status: 400, copy: '未找到skill.md文件' },
    { code: 'MULTIPLE_SKILLS', status: 400, copy: '无法上传多个skill，请单独上传' },
    { code: 'PAYLOAD_TOO_LARGE', status: 413, copy: '文件太大（超过500MB）' },
    { code: 'AUTHENTICATION_REQUIRED', status: 401, copy: '登录已失效，请重新登录后上传。' },
    { code: 'FORBIDDEN', status: 403, copy: '没有发布权限，请切换账号或工作空间后重试。' },
    { code: 'RESOURCE_NAME_REGISTRY_NOT_READY', status: 503, copy: '发布服务尚未就绪，请联系管理员后重试。' },
    { code: 'ENOENT', status: 500, copy: '文件读取失败，请重新选择后上传。' },
  ])('shows actionable publishing errors for $code', async ({ code, status, copy }) => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const onPublish = vi.fn().mockRejectedValue(Object.assign(new Error('Upload failed'), { code, status }));
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    const file = new File(['---\nname: retry-skill\n---'], 'SKILL.md');
    Object.defineProperty(file, 'text', { value: async () => '---\nname: retry-skill\n---' });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    const publish = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publish).not.toBeDisabled());
    fireEvent.click(publish);
    await waitFor(() => expect(dispatch.mock.calls.some(([event]) => event.type === 'od:operation-toast' && (event as CustomEvent).detail.message === copy)).toBe(true));
    expect(screen.getByRole('button', { name: '删除已导入 Skill' })).not.toBeDisabled();
  });

  it('shows the 500 MB limit and blocks an oversized source before publishing', async () => {
    const onPublish = vi.fn();
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    expect(screen.getByText('支持文件夹/.zip包/.md文件，总大小不超过500MB')).toBeTruthy();
    const file = new File(['---\nname: oversized\n---'], 'SKILL.md');
    Object.defineProperty(file, 'size', { value: 501 * 1024 * 1024 });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [file] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('文件太大（超过500MB）');
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
    expect(onPublish).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'])('locks imported files while publishing and recovers after %s', async (outcome) => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const onClose = vi.fn();
    const onPublish = vi.fn(() => pending);
    const text = '---\nname: test-skill\n---\n# Skill';
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource: vi.fn().mockResolvedValue({
      ok: true, kind: 'files', files: [{ path: 'SKILL.md', data: new TextEncoder().encode(text).buffer }],
    }) } });
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill" onClose={onClose} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));
    await screen.findByText('SKILL.md');
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    const publish = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publish).not.toBeDisabled());
    const remove = screen.getByRole('button', { name: '删除已导入 Skill' });
    expect(remove).not.toBeDisabled();
    fireEvent.click(publish);
    await screen.findByRole('button', { name: '发布中…' });
    expect(remove).toBeDisabled();
    expect(screen.getByRole('tab', { name: '模板' })).toBeDisabled();
    remove.click();
    expect(screen.getByText('SKILL.md')).toBeTruthy();
    expect(onPublish).toHaveBeenCalledTimes(1);
    await act(async () => { if (outcome === 'success') resolve(); else reject(new Error('Skill publish failed')); });
    if (outcome === 'success') {
      expect(onClose).toHaveBeenCalledTimes(1);
    } else {
      expect(onClose).not.toHaveBeenCalled();
      expect(remove).not.toBeDisabled();
      fireEvent.click(remove);
      expect(screen.queryByText('SKILL.md')).toBeNull();
    }
  });

  it.each(['skill', 'mcp'] as const)('marks published %s sources and routes updates to My publications', async (kind) => {
    const onClose = vi.fn();
    const onPublish = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') return jsonResponse({ items: [
        { workspaceId: 'workspace-1', workspaceType: 'team', workspaceMemberId: 'member-1', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' },
      ] });
      const resources = [
        { id: 'published', localId: 'published', resourceId: 'published-source', title: 'Published source', label: 'Published source', communityPublicationResourceId: 'publication' },
        { id: 'ready', localId: 'ready', resourceId: 'ready-source', title: 'Ready source', label: 'Ready source', category: 'development_tools' },
      ];
      return jsonResponse(kind === 'skill' ? { skills: resources } : { templates: resources });
    }));
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory={kind} onClose={onClose} onPublish={onPublish} /></I18nProvider>);
    expect(screen.getByRole('tab', { name: '个人所有' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '我创建的' })).toBeNull();
    expect(screen.queryByText(`仅显示你拥有、可发布的 ${kind === 'skill' ? 'Skill' : 'MCP'}。`)).toBeNull();
    const published = await screen.findByRole('option', { name: /Published source.*已发布/ });
    expect(published).toBeDisabled();
    fireEvent.click(published);
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'ready' } });
    expect(screen.queryByRole('option', { name: /Published source/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Ready source/ })).not.toBeDisabled();
    fireEvent.change(search, { target: { value: 'unmatched' } });
    expect(screen.getByText(kind === 'skill' ? '没有匹配的 Skill' : '没有匹配的 MCP')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往我的发布' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(navigateMock).toHaveBeenCalledWith({ kind: 'home', view: 'my-publishes', tab: kind });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it('selects a creator-owned MCP without requiring installation or a Team category', async () => {
    const onPublish = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') return jsonResponse({ items: [
        { workspaceId: 'workspace-1', workspaceName: 'Personal', workspaceType: 'team', workspaceMemberId: 'member-1', role: 'owner', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' },
        { workspaceId: 'team', workspaceName: '技术平台部', workspaceType: 'team', workspaceMemberId: 'team-member', role: 'owner', memberStatus: 'active' },
      ] });
      if (url.includes('/api/workspace/mcp/cloud?owner_member_id=member-1')) return jsonResponse({ templates: [
        { homeWorkspaceId: 'team', homeWorkspaceMemberId: 'team-member', homeWorkspaceType: 'team', id: 'team-mcp', resourceId: 'mcp-team', label: 'Team MCP', transport: 'http', url: 'https://mcp.example' },
      ] });
      return jsonResponse({ templates: [], servers: [] });
    }));
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="mcp" onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    expect(screen.queryByRole('button', { name: /技术平台部/ })).toBeNull();
    fireEvent.click(await screen.findByText('Team MCP'));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'mcp-team',
      workspaceContext: expect.objectContaining({ workspaceId: 'team', workspaceMemberId: 'team-member' }) })));
  });

  it.each([false, true])('publishes an owned source from its original workspace (community conflict=%s)', async (conflict) => {
    const onPublish = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') return jsonResponse({ items: [
        { workspaceId: 'workspace-1', workspaceName: 'Personal', workspaceType: 'team', workspaceMemberId: 'member-1', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' },
        { workspaceId: 'team-a', workspaceName: '技术平台部', workspaceType: 'team', workspaceMemberId: 'member-a', memberStatus: 'active' },
      ] });
      if (url === '/api/workspace/skills/cloud?owner_member_id=member-1') return jsonResponse({ skills: [
        { localId: 'requirement-analysis', homeWorkspaceId: 'team-a', homeWorkspaceMemberId: 'member-a', homeWorkspaceType: 'team', resourceId: 'skill-team-a-requirement-analysis', title: 'Requirement analysis' },
      ] });
      if (url === '/api/workspace/skills/skill-team-a-requirement-analysis/share?scope=public') {
        return conflict
          ? Response.json({ error: 'SKILL_COMMUNITY_NAME_CONFLICT', message: 'Name already in use' }, { status: 409 })
          : jsonResponse({ shared: true, version: 3 });
      }
      return jsonResponse({ skills: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<I18nProvider initial="zh-CN"><ToastProvider>
      <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} />
    </ToastProvider></I18nProvider>);
    expect(screen.queryByRole('button', { name: /技术平台部/ })).toBeNull();
    fireEvent.click(await screen.findByText('Requirement analysis'));
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/workspace/skills/skill-team-a-requirement-analysis/share?scope=public',
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'x-od-workspace-id': 'team-a', 'x-od-workspace-member-id': 'member-a' }) })));
    if (conflict) {
      expect(await screen.findByText('该名称已在社区使用')).toBeTruthy();
      expect(onPublish).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ name: 'Requirement analysis' })));
    }
  });

  beforeEach(() => {
    navigateMock.mockReset();
    uploadSkillToCloudMock.mockReset();
    uploadSkillToCloudMock.mockResolvedValue({ ok: true, title: 'my-skill' });
    importProjectFilesMock.mockReset();
    importProjectFilesMock.mockResolvedValue({ project: { id: 'imported-project' } });
    importProjectZipMock.mockReset();
    importProjectZipMock.mockResolvedValue({ project: { id: 'imported-zip-project' } });
    getOpenDesignHostMock.mockReset();
    getOpenDesignHostMock.mockReturnValue(null);
    fetchProjectFilesMock.mockReset();
    fetchProjectFilesMock.mockResolvedValue([{
      name: 'index.html',
      path: 'index.html',
      kind: 'html',
      mtime: 1,
      size: 1,
    }]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'workspace-1',
            workspaceName: 'Personal',
            workspaceType: 'team',
            workspaceMemberId: 'member-1',
            isDefaultTeam: true,
            isSharedSpace: false,
            memberStatus: 'active',
            lifecycleState: 'active',
          }],
        });
      }
      if (url === '/api/folders?workspace_id=workspace-1') {
        return jsonResponse({ data: { folders: [] } });
      }
      if (url === '/api/folders/root/projects?workspace_id=workspace-1') {
        return jsonResponse({ data: { projects: [] } });
      }
      if (url === '/api/workspace/skills/cloud?owner_member_id=member-1') {
        return jsonResponse({ skills: [] });
      }
      return jsonResponse({ exists: false });
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('publishes an owned Skill to the chosen department without using public scope', async () => {
    vi.spyOn(auth, 'getStoredUserInfo').mockReturnValue({
      department: '技术平台部', departmentCode: 'gxrj.xt',
      departmentPath: '软件产品研发中心/技术平台部/构架开发部/设计体系管理组',
    });
    const onPublish = vi.fn();
    const fetchMock = vi.mocked(fetch);
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input) === '/api/workspace/skills/cloud?owner_member_id=member-1'
      ? Promise.resolve(jsonResponse({ skills: [{ resourceId: 'skill-owned', localId: 'owned-skill', title: 'Owned Skill', category: 'development_tools' }] }))
      : String(input).includes('/skill-owned/share?scope=department%3Agxrj.xt') ? Promise.resolve(jsonResponse({ shared: true, version: 1 }))
      : originalFetch(input, init));
    render(<I18nProvider initial="zh-CN"><PublishDialog initialCategory="skill"
      onClose={() => {}} onPublish={onPublish} /></I18nProvider>);
    fireEvent.click(await screen.findByText('Owned Skill'));
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    const confirm = screen.getByRole('button', { name: '确认发布' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('公开范围', { selector: 'legend' })).toHaveTextContent(/^公开范围$/);
    expect(screen.getByRole('radiogroup', { name: '公开范围' })).toHaveAttribute('aria-required', 'true');
    expect(Array.from(screen.getByRole('radiogroup', { name: '公开范围' }).querySelectorAll('input')).every((radio) => !radio.checked)).toBe(true);
    expect(screen.queryByRole('radio', { name: /构架开发部|设计体系管理组/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /^技术平台部/ }));
    expect(screen.queryByText('仅向本部门成员展示；发布范围由服务端验证。')).not.toBeInTheDocument();
    await waitFor(() => expect(confirm).not.toBeDisabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ publicationScope: 'department:gxrj.xt' })));
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/skills/skill-owned/share?scope=department%3Agxrj.xt', expect.objectContaining({ method: 'POST' }));

  });

  it('requires a category and sends the canonical category with community publishing', async () => {
    const onPublish = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog
          initialCategory="skill"
          onClose={() => {}}
          onPublish={onPublish}
        />
      </I18nProvider>,
    );

    const publishButton = screen.getByRole('button', { name: '确认发布' });
    expect(screen.getByRole('searchbox', { name: '搜索 Skill' })).toBeTruthy();
    expect(publishButton).toBeDisabled();
    expect(screen.getByRole('radio', { name: '开发工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '构建' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    expect(screen.getByRole('radio', { name: '开发工具' })).toBeTruthy();

    const file = new File([
      '---\nname: my-skill\ndescription: Example\n---\n# Skill',
    ], 'SKILL.md', { type: 'text/markdown' });
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', {
        value: async () => '---\nname: my-skill\ndescription: Example\n---\n# Skill',
      });
    }
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
    expect(fileInput).not.toBeNull();
    fireEvent.change(fileInput!, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByText('SKILL.md')).toBeTruthy());
    expect(uploadSkillToCloudMock).not.toHaveBeenCalled();
    expect(onPublish).not.toHaveBeenCalled();
    expect(publishButton).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    await waitFor(() => expect(publishButton).not.toBeDisabled());
    fireEvent.click(publishButton);

    expect(uploadSkillToCloudMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      name: 'my-skill',
      category: 'development_tools',
      logoKey: 'craft',
      upload: expect.any(Array),
    })));
  });

  it.each([
    ['native picker', 'design-review.md'],
    ['file input', 'design-review SKILL.md'],
    ['drop files', '设计评审.MD'],
    ['drop entries', 'review.md'],
  ])(
    'publishes a renamed Markdown Skill from %s as SKILL.md',
    async (entryPoint, fileName) => {
      const content = '---\nname: design-review\n---\n# Design review';
      const file = new File([content], fileName, { type: 'text/markdown' });
      if (typeof file.text !== 'function') {
        Object.defineProperty(file, 'text', { value: async () => content });
      }
      if (entryPoint === 'native picker') {
        getOpenDesignHostMock.mockReturnValue({
          project: {
            pickSkillSource: vi.fn().mockResolvedValue({
              ok: true,
              kind: 'files',
              files: [{ path: file.name, data: new TextEncoder().encode(content).buffer }],
            }),
          },
        });
      }
      const onPublish = vi.fn();
      render(
        <I18nProvider initial="zh-CN">
          <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} />
        </I18nProvider>,
      );
      fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
      const uploadButton = screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ });
      if (entryPoint === 'native picker') {
        fireEvent.click(uploadButton);
      } else if (entryPoint === 'file input') {
        const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
        fireEvent.change(input!, { target: { files: [file] } });
      } else {
        const items = entryPoint === 'drop entries' ? [{
          webkitGetAsEntry: () => ({
            isFile: true,
            isDirectory: false,
            file: (callback: (selected: File) => void) => callback(file),
          }),
        }] : [];
        fireEvent.drop(uploadButton, { dataTransfer: { files: [file], items } });
      }
      fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
      fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
      const publishButton = screen.getByRole('button', { name: '确认发布' });
      await waitFor(() => expect(publishButton).not.toBeDisabled());
      expect(screen.getByText(file.name)).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onPublish).not.toHaveBeenCalled();
      fireEvent.click(publishButton);
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        name: 'design-review',
        upload: [{ file: expect.any(File), path: 'SKILL.md' }],
      })));
      const uploaded = onPublish.mock.calls[0]![0].upload[0].file as File;
      expect(await uploaded.text()).toBe(content);
    },
  );

  it.each([
    { fileName: 'review.md', content: ' ', error: 'SKILL.md 内容为空，请补充内容后重新选择。' },
    { fileName: 'review.md', content: '# Review', error: 'SKILL.md 缺少 name 字段，请补充后重新选择。' },
    { fileName: 'review.txt', content: '---\nname: review\n---', error: '单文件导入仅支持 Markdown（.md）文件，请重新选择。' },
    { fileName: 'review.md', content: '---\nname: review\n---', conflict: 'personal', error: '该名称已在个人所有中使用' },
    { fileName: 'review.md', content: '---\nname: review\n---', conflict: 'community', error: '该名称已在社区使用' },
  ])('blocks invalid single-file Skill content: $error', async ({ fileName, content, conflict, error }) => {
    if (conflict) {
      const fetchOriginal = globalThis.fetch;
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (
        String(input) === '/api/workspace/skills/cloud/check?title=review&scope=community'
          ? jsonResponse({ exists: true, conflict })
          : fetchOriginal(input)
      )));
    }
    getOpenDesignHostMock.mockReturnValue({
      project: {
        pickSkillSource: vi.fn().mockResolvedValue({
          ok: true,
          kind: 'files',
          files: [{ path: fileName, data: new TextEncoder().encode(content).buffer }],
        }),
      },
    });
    const onPublish = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={onPublish} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(error);
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
    expect(onPublish).not.toHaveBeenCalled();
  });

  it('accepts an arbitrary Markdown filename inside an imported folder', async () => {
    const file = new File(['---\nname: review\n---'], 'review.md');
    Object.defineProperty(file, 'webkitRelativePath', { value: 'review/review.md' });
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
    fireEvent.change(input!, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('radio', { name: '开发工具' }));
    fireEvent.click(screen.getByRole('radio', { name: /^全部成员/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: '确认发布' })).not.toBeDisabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('publishes a project selected directly from Personal All', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'workspace-1',
            workspaceName: 'Personal',
            workspaceType: 'team',
            workspaceMemberId: 'member-1',
            isDefaultTeam: true,
            isSharedSpace: false,
            memberStatus: 'active',
            lifecycleState: 'active',
          }],
        });
      }
      if (url === '/api/folders?workspace_id=workspace-1') {
        return jsonResponse({ data: { folders: [] } });
      }
      if (url === '/api/workspaces/workspace-1/projects?view=all') {
        return jsonResponse({
          projects: [{
            workspaceId: 'workspace-1',
            visibility: 'personal',
            createdByWorkspaceMemberId: 'member-1',
            project: {
              id: 'project-1',
              name: 'Landing page',
              updatedAt: Date.now(),
            },
          }],
        });
      }
      return jsonResponse({ exists: false });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onPublish = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={onPublish} />
      </I18nProvider>,
    );

    const option = await screen.findByRole('option', { name: /Landing page/ });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/workspaces/workspace-1/projects?view=all',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({
          'x-od-workspace-member-id': 'member-1',
        }),
      }),
    );
    const search = screen.getByRole('searchbox', { name: '搜索模板' });
    fireEvent.change(search, { target: { value: 'Landing' } });
    expect(screen.getByRole('option', { name: /Landing page/ })).toBeTruthy();
    fireEvent.click(option);
    const publishButton = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publishButton).not.toBeDisabled());
    fireEvent.click(publishButton);

    await waitFor(() => expect(onPublish).toHaveBeenCalledWith({
      projectId: 'project-1',
      name: 'Landing page',
      description: '',
    }));
  });

  it('blocks publishing an empty project and shows a readable error immediately', async () => {
    fetchProjectFilesMock.mockResolvedValue([]);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return jsonResponse({
          items: [{
            workspaceId: 'workspace-1',
            workspaceName: 'Personal',
            workspaceType: 'team',
            workspaceMemberId: 'member-1',
            isDefaultTeam: true,
            isSharedSpace: false,
            memberStatus: 'active',
            lifecycleState: 'active',
          }],
        });
      }
      if (url === '/api/folders?workspace_id=workspace-1') {
        return jsonResponse({ data: { folders: [] } });
      }
      if (url === '/api/workspaces/workspace-1/projects?view=all') {
        return jsonResponse({
          projects: [{
            workspaceId: 'workspace-1',
            visibility: 'personal',
            createdByWorkspaceMemberId: 'member-1',
            project: {
              id: 'empty-project',
              name: '表格页 Copy',
              updatedAt: Date.now(),
            },
          }],
        });
      }
      return jsonResponse({ exists: false });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    const option = await screen.findByRole('option', { name: /表格页 Copy/ });
    fireEvent.click(option);

    expect(await screen.findByText('模板暂无可发布内容，请先完成模板内容后再发布。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('shows nested team groups and loads projects from the selected group', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return jsonResponse({
          items: [
            {
              workspaceId: 'personal',
              workspaceName: 'Personal',
              workspaceType: 'team',
              workspaceMemberId: 'personal-member',
              isDefaultTeam: true,
              isSharedSpace: false,
              memberStatus: 'active',
              lifecycleState: 'active',
            },
            {
              workspaceId: 'team-testing',
              workspaceName: '测试',
              workspaceType: 'team',
              workspaceMemberId: 'team-member',
              isDefaultTeam: false,
              isSharedSpace: false,
              memberStatus: 'active',
              lifecycleState: 'active',
            },
          ],
        });
      }
      if (url === '/api/folders?workspace_id=personal') {
        return jsonResponse({ data: { folders: [] } });
      }
      if (url === '/api/hdw/api/folder/list?workspace_id=team-testing') {
        return jsonResponse({
          data: {
            folders: [{
              folder_id: 'f-4treter',
              folder_name: '4treter',
              subfolder_count: '1',
            }],
          },
        });
      }
      if (url === '/api/hdw/api/folder/list?workspace_id=team-testing&folder_pid=f-4treter') {
        return jsonResponse({
          data: {
            folders: [{
              folder_id: 'f-342',
              folder_name: '342',
              subfolder_count: '0',
            }],
          },
        });
      }
      if (url === '/api/workspaces/personal/projects?view=all') {
        return jsonResponse({ projects: [] });
      }
      if (url === '/api/workspace/projects/team?folder_id=f-4treter') {
        return jsonResponse({ projects: [] });
      }
      if (url === '/api/workspace/projects/team?folder_id=f-342') {
        return jsonResponse({
          projects: [{
            projectId: 'nested-project',
            ownerMemberId: 'team-member',
            sharedAt: '2026-09-23T03:42:40.011Z',
            folderId: 'f-342',
            name: '霞浦国庆行程',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }],
        });
      }
      return jsonResponse({ projects: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getByText('4treter')).toBeTruthy());
    expect(screen.queryByText('342')).toBeNull();
    fireEvent.click(screen.getByText('4treter'));

    const project = await screen.findByRole('option', { name: /霞浦国庆行程/ });
    expect(project).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/workspace/projects/team?folder_id=f-342',
      expect.objectContaining({
        cache: 'no-store',
        headers: { 'x-od-workspace-id': 'team-testing' },
      }),
    );
  });

  it('stages a local project and creates it only after confirm', async () => {
    const onPublish = vi.fn();
    const sourceData = new TextEncoder().encode('<html>local</html>').buffer;
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'folder',
      folderName: 'local-project',
      files: [{ path: 'index.html', data: sourceData }],
    });
    getOpenDesignHostMock.mockReturnValue({
      project: { pickSkillSource },
    });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={onPublish} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '导入本地模板' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));

    await waitFor(() => expect(screen.getByText('local-project')).toBeTruthy());
    expect(importProjectFilesMock).not.toHaveBeenCalled();
    expect(importProjectZipMock).not.toHaveBeenCalled();
    expect(onPublish).not.toHaveBeenCalled();

    const publishButton = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publishButton).not.toBeDisabled());
    fireEvent.click(publishButton);

    await waitFor(() => expect(importProjectFilesMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith({
      projectId: 'imported-project',
      name: 'local-project',
      description: '',
    }));
  });

  it('packages multiple text/image files into one project', async () => {
    const onPublish = vi.fn();
    const defaultFetch = globalThis.fetch;
    const analyze = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      input === '/api/community/design-analysis'
        ? jsonResponse({ designNotes: '双栏页面' })
        : defaultFetch(input, init));
    vi.stubGlobal('fetch', analyze);
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'files',
      selectionName: 'landing-assets',
      files: [
        { path: 'index.html', data: new TextEncoder().encode('<html></html>').buffer },
        { path: 'cover.png', data: new Uint8Array([137, 80, 78, 71]).buffer },
      ],
    });
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource } });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={onPublish} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '导入本地模板' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));

    await waitFor(() => expect(screen.getByText('landing-assets')).toBeTruthy());
    await screen.findByDisplayValue('双栏页面');
    const request = analyze.mock.calls.find(([url]) => url === '/api/community/design-analysis')?.[1];
    expect(JSON.parse(String(request?.body))).toMatchObject({
      image: 'iVBORw==',
      sources: [{ name: 'index.html', text: '<html></html>' }],
    });
    const publishButton = screen.getByRole('button', { name: '确认发布' });
    await waitFor(() => expect(publishButton).not.toBeDisabled());

    fireEvent.click(publishButton);

    await waitFor(() => expect(importProjectFilesMock).toHaveBeenCalledTimes(1));
    const [files, projectName] = importProjectFilesMock.mock.calls[0]!;
    expect(files).toHaveLength(2);
    expect(files.map((entry: { path: string }) => entry.path)).toEqual(['index.html', 'cover.png']);
    expect(projectName).toBe('landing-assets');
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith({
      projectId: 'imported-project',
      name: 'landing-assets',
      description: '',
      designNotes: '双栏页面',
    }));
  });

  it('rejects video files when importing a project directly', async () => {
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'files',
      selectionName: 'video-project',
      files: [{ path: 'demo.mp4', data: new Uint8Array([0, 0, 0, 0]).buffer }],
    });
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource } });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '导入本地模板' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));

    expect(await screen.findByText('暂不支持视频文件，请选择文本或图片文件。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('validates a local project immediately and clears the error when the file is removed', async () => {
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'files',
      selectionName: 'Hi-Builder-D2C-EBG行业知识库共建维护指南',
      files: [{
        path: 'Hi-Builder-D2C-EBG行业知识库共建维护指南.docx',
        data: new TextEncoder().encode('not-supported').buffer,
      }],
    });
    getOpenDesignHostMock.mockReturnValue({
      project: { pickSkillSource },
    });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '导入本地模板' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP/ }));

    const error = await screen.findByRole('alert');
    expect(error.textContent).toBe('文件类型不支持，仅支持文本类型和图片类型文件。');
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '删除已导入模板' }));
    expect(screen.queryByText('文件类型不支持，仅支持文本类型和图片类型文件。')).toBeNull();
  });

  it('validates a local Skill immediately and clears the error when the file is removed', async () => {
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    const file = new File(['hello'], 'README.md', { type: 'text/markdown' });
    if (typeof file.text !== 'function') {
      Object.defineProperty(file, 'text', { value: async () => 'hello' });
    }
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
    expect(fileInput).not.toBeNull();
    fireEvent.change(fileInput!, { target: { files: [file] } });

    const error = await screen.findByRole('alert');
    expect(error.textContent).toBe('SKILL.md 缺少 name 字段，请补充后重新选择。');
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '删除已导入 Skill' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('accepts a single SKILL.md file from the native picker', async () => {
    const skillText = '---\nname: direct-skill\n---\n# Direct Skill';
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'files',
      selectionName: 'SKILL',
      files: [{ path: 'SKILL.md', data: new TextEncoder().encode(skillText).buffer }],
    });
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource } });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP \/ Markdown 文件/ }));

    await waitFor(() => expect(screen.getByText('SKILL.md')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rejects multiple direct files for Skill import', async () => {
    const pickSkillSource = vi.fn().mockResolvedValue({
      ok: true,
      kind: 'files',
      selectionName: 'skill-files',
      files: [
        { path: 'SKILL.md', data: new TextEncoder().encode('---\nname: a\n---').buffer },
        { path: 'README.md', data: new TextEncoder().encode('# README').buffer },
      ],
    });
    getOpenDesignHostMock.mockReturnValue({ project: { pickSkillSource } });

    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="skill" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '上传本地 Skill' }));
    fireEvent.click(screen.getByRole('button', { name: /选择文件夹 \/ ZIP \/ Markdown 文件/ }));

    expect(await screen.findByText('无法上传多个skill，请单独上传')).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('shows a readable MCP config error instead of silently disabling publish', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/mcp/servers') return jsonResponse({ servers: [] });
      return jsonResponse({ exists: false });
    }));
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="mcp" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '填写 MCP 配置' }));
    const config = screen.getByRole('textbox', { name: /JSON/i });
    fireEvent.change(config, { target: { value: '{"type":"stdio"}' } });

    expect(await screen.findByText('当前为 stdio 类型，请填写启动命令（command）。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认发布' })).toBeDisabled();
  });

  it('uses one MCP name field plus an optional description for manual entry', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/mcp/servers') return jsonResponse({ servers: [] });
      return jsonResponse({ exists: false });
    }));
    render(
      <I18nProvider initial="zh-CN">
        <PublishDialog initialCategory="mcp" onClose={() => {}} onPublish={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '填写 MCP 配置' }));
    expect(screen.getByText('MCP 名称')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'MCP 名称' })).toBeTruthy();
    expect(screen.getByText('简介')).toBeTruthy();
    expect(screen.queryByText('显示名称')).toBeNull();
  });
});
