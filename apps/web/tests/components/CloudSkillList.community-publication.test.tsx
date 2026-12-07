// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudSkillList } from '../../src/components/CloudSkillList';
import { ToastProvider } from '../../src/components/ToastProvider';
import { I18nProvider } from '../../src/i18n';
import { parseRoute } from '../../src/router';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function fixture(mode: 'personal' | 'square' = 'square', installed = false, viewerMemberId = 'publisher') {
  const canManage = viewerMemberId === 'publisher';
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/skills') return Response.json({ skills: installed ? [
      { id: 'imported-skill', cloudResourceId: 'community-import', teamSynced: true, installedCloudVersionId: 'v1' },
    ] : [] });
    if (url.startsWith('/api/workspace/skills/cloud?')) return Response.json({ skills: [
      {
        resourceId: 'community-reference', localId: 'source-skill', title: 'Referenced Skill',
        ownerMemberId: 'source-member', homeWorkspaceId: 'source-team',
        homeWorkspaceMemberId: canManage ? 'source-member' : 'viewer-source-member',
        homeWorkspaceType: 'team', canManage, publicationSourceType: 'reference',
        communitySourceResourceId: 'source-id', version: 1, createdAt: '', updatedAt: '',
      },
      {
        resourceId: 'community-import', localId: 'imported-skill', title: 'Uploaded Skill',
        ownerMemberId: 'publisher', homeWorkspaceId: 'team', homeWorkspaceMemberId: viewerMemberId,
        homeWorkspaceType: 'team', canManage, publicationSourceType: mode === 'square' ? 'local_import' : 'legacy',
        version: 1, createdAt: '', updatedAt: '',
      },
      {
        resourceId: 'community-legacy', localId: 'legacy-skill', title: 'Legacy Skill',
        ownerMemberId: 'publisher', provider: 'hdw', sourceLabel: 'HiDesign Community',
        publicationSourceType: 'legacy', version: 1, createdAt: '', updatedAt: '',
      },
    ] });
    if (url.startsWith('/api/workspace/skills/cloud/upload?')) {
      return Response.json({ shared: true, resourceId: 'community-import', title: 'Uploaded Skill', version: 2 });
    }
    if (url.startsWith('/api/workspace/skills/cloud/community-import/install?')) {
      return Response.json({ installed: true, localId: 'imported-skill', versionId: 'v2' });
    }
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<I18nProvider initial="zh-CN"><CloudSkillList
    workspaceId="team" workspaceMemberId={viewerMemberId} workspaceType="team"
    mode={mode} scope={mode === 'square' ? 'public' : undefined}
  /></I18nProvider>);
  return fetchMock;
}

function openMenu(title: string) {
  const article = screen.getByText(title).closest('article');
  expect(article).toBeTruthy();
  fireEvent.click(within(article!).getByRole('button', { name: '更多' }));
}

it('keeps the source information and personal Skill link for the publisher', async () => {
  const previousPath = window.location.pathname;
  const previousState = window.history.state;
  window.history.replaceState(null, '', '/my-publishes/skill');
  try {
    fixture();
    const reference = (await screen.findByText('Referenced Skill')).closest('article')!;
    const uploaded = (await screen.findByText('Uploaded Skill')).closest('article')!;
    const legacy = (await screen.findByText('Legacy Skill')).closest('article')!;
    const source = within(reference).getByRole('link', { name: '来源：个人所有' });
    expect(source).toHaveAttribute('href', '/personal-all/skill');
    expect(within(uploaded).getByText('来源：本地上传')).toBeTruthy();
    expect(within(uploaded).queryByRole('link')).toBeNull();
    expect(within(legacy).getByText('HiDesign Community')).toBeTruthy();
    expect(within(legacy).queryByRole('link')).toBeNull();

    fireEvent.click(source);
    await waitFor(() => expect(parseRoute(window.location.pathname)).toEqual({
      kind: 'home', view: 'personal-all', tab: 'skill',
    }));
  } finally {
    window.history.replaceState(previousState, '', previousPath);
  }
});

it('shows HiDesign Community as the source for another user’s publications', async () => {
  fixture('square', false, 'viewer');
  for (const title of ['Referenced Skill', 'Uploaded Skill', 'Legacy Skill']) {
    const card = (await screen.findByText(title)).closest('article')!;
    const source = within(card).getByText('来源：HiDesign 社区');
    expect(source.closest('a')).toBeNull();
  }
});

describe('community Skill publication menus', () => {
  it('shows a community name conflict when restoring a withdrawn Skill', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/workspace/skills/cloud?')) return Response.json({ skills: [{
        resourceId: 'withdrawn', localId: 'hui-design-demo', title: 'hui-design-demo',
        ownerMemberId: 'publisher', canManage: true, publicationStatus: 'unpublished',
      }] });
      if (url === '/api/workspace/skills/cloud/withdrawn/republish') {
        return Response.json({ error: 'SKILL_COMMUNITY_NAME_CONFLICT' }, { status: 409 });
      }
      return Response.json({ skills: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<I18nProvider initial="zh-CN"><ToastProvider><CloudSkillList
      mode="square" scope="community" ownerMemberId="publisher"
      workspaceId="team" workspaceMemberId="publisher" workspaceType="team"
    /></ToastProvider></I18nProvider>);
    await screen.findByText('hui-design-demo');
    openMenu('hui-design-demo');
    fireEvent.click(screen.getByRole('menuitem', { name: '发布' }));
    expect(await screen.findByText('该名称已在社区使用')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/skills/cloud/withdrawn/republish',
      expect.objectContaining({ method: 'POST' }));
  });

  it('reference publication offers cancellation/manual update but not destructive deletion', async () => {
    const fetchMock = fixture();
    await screen.findByText('Referenced Skill');
    openMenu('Referenced Skill');
    expect(screen.queryByRole('menuitem', { name: '删除' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '更新发布' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '取消发布' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/可在「我的发布」中重新发布/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '下架' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/workspace/skills/cloud/community-reference/unpublish',
      expect.objectContaining({ method: 'POST' }),
    ));
  });

  it('retains cancellation for a local-import publication', async () => {
    const fetchMock = fixture();
    await screen.findByText('Uploaded Skill');
    openMenu('Uploaded Skill');
    expect(screen.queryByRole('menuitem', { name: '删除' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '更新发布' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '取消发布' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/将从社区隐藏/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '下架' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/workspace/skills/cloud/community-import/unpublish',
      expect.objectContaining({ method: 'POST' }),
    ));
  });
});

it.each([
  ['personal', '更新内容'],
  ['square', '更新发布'],
] as const)('replaces a Skill from the %s card using the original cloud identity', async (mode, label) => {
  const fetchMock = fixture(mode, mode === 'personal');
  await screen.findByText('Uploaded Skill');
  openMenu('Uploaded Skill');
  fireEvent.click(screen.getByRole('menuitem', { name: label }));
  const dialog = await screen.findByRole('dialog', { name: label });
  const contents = '---\nname: imported-skill\n---\n# New instructions';
  const file = new File([contents], 'SKILL.md', { type: 'text/markdown' });
  Object.defineProperty(file, 'text', { value: async () => contents });
  fireEvent.change(dialog.querySelector('input[accept=".zip,.md"]')!, { target: { files: [file] } });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '确认' })).not.toBeDisabled());
  fireEvent.click(within(dialog).getByRole('button', { name: '确认' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: label })).toBeNull());
  const upload = fetchMock.mock.calls.find(([url]) => url === '/api/workspace/skills/cloud/upload?resource_id=community-import');
  expect(upload?.[1]).toMatchObject({ method: 'POST', headers: {
    'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'publisher',
  } });
  expect((upload?.[1]?.body as FormData).get('paths')).toBe('["SKILL.md"]');
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/cloud/check?'))).toBe(false);
  const localUpdates = fetchMock.mock.calls.filter(([url]) => String(url).includes('/install?'));
  if (mode === 'personal') {
    expect(localUpdates).toEqual([[
      '/api/workspace/skills/cloud/community-import/install?home_workspace_id=team&update=1',
      expect.objectContaining({ method: 'POST' }),
    ]]);
  } else {
    expect(localUpdates).toHaveLength(0);
  }
});

it.each(['hdw', 'maas-skillhub'])('updates an existing %s copy without recording a new connection', async (source) => {
  const cloudId = source === 'hdw' ? 'demo' : 'maas-skillhub:demo';
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/skills') return Response.json({ skills: [
      { id: 'demo-skill', cloudResourceId: cloudId, installedCloudVersionId: 'v1', teamSynced: source === 'hdw' },
    ] });
    if (url.startsWith('/api/workspace/skills/cloud?')) return Response.json({ skills: [
      { resourceId: 'demo', localId: 'demo-skill', title: 'Demo Skill', provider: source,
        versionId: 'v2', homeWorkspaceId: 'publisher', canManage: false },
    ] });
    return Response.json({ installed: true, localId: 'demo-skill', versionId: 'v2' });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<I18nProvider initial="zh-CN"><CloudSkillList workspaceId="team" workspaceMemberId="me"
    workspaceType="team" mode="square" scope="community" sourceProvider={source} /></I18nProvider>);
  await screen.findByText(/有新版本/);
  openMenu('Demo Skill');
  fireEvent.click(screen.getByRole('menuitem', { name: '更新本地副本' }));
  await waitFor(() => expect(screen.queryByText(/有新版本/)).toBeNull());
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/workspace/skills/cloud/demo/install?home_workspace_id=publisher&source=${source}&update=1`,
    expect.objectContaining({ method: 'POST' }),
  );
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/stats/record'))).toBe(false);
  expect(screen.getByRole('button', { name: '已添加' })).toBeTruthy();
});
