// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SquareView } from '../../src/components/SquareView';
import { I18nProvider } from '../../src/i18n';
import * as auth from '../../src/auth/auth';
import { publicationDepartmentFromUserInfo } from '../../src/utils/community-publication-scope';

const organization = {
  department: '技术平台部', departmentCode: 'gxrj.xt',
  departmentPath: '软件产品研发中心\\技术平台部\\构架开发部\\设计体系管理组',
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  ['简短说明', false],
  ['这是超过一行宽度的简介', true],
  ['设备概览\n支持按日期筛选', true],
  ['Shared from 设备管理', false],
] as const)('shows the community description in the project preview: %s', async (description, multiline) => {
  if (multiline && !description.includes('\n')) {
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === description ? 500 : 0;
    });
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).startsWith('/api/marketplaces/hdw-community/plugins')) {
      return Response.json({ plugins: [{
        name: 'devices', title: '设备管理', version: '0.0.0', description,
        publisher: { displayName: '张三', avatarUrl: multiline ? '/author.jpg' : null },
      }] });
    }
    return Response.json({ items: [] });
  }));
  render(<I18nProvider initial="zh-CN"><SquareView tab="projects" /></I18nProvider>);
  fireEvent.click(await screen.findByText('设备管理'));
  const header = screen.getByRole('dialog').querySelector('header')!;
  const author = within(header).getByText('张三').closest('.ds-modal-subtitle')!;
  expect(author.textContent).not.toContain('设备管理');
  const avatar = author.querySelector('img');
  if (multiline) {
    expect(avatar?.getAttribute('src')).toBe('/author.jpg');
    fireEvent.error(avatar!);
    expect(avatar?.style.display).toBe('none');
  } else {
    expect(avatar).toBeNull();
  }
  expect(within(header).getByText('张')).toBeTruthy();
  expect(header.textContent).not.toContain('v0.0.0');
  expect(header.textContent?.includes(description.split('\n')[0]!)).toBe(!description.startsWith('Shared from'));
  const toggle = within(header).queryByRole('button', { name: '展开' });
  if (!multiline) return expect(toggle).toBeNull();
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle!);
  expect(header.textContent).toContain(description);
  fireEvent.click(within(header).getByRole('button', { name: '收起' }));
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
});

it.each(['community', 'my-publishes'] as const)('distinguishes same-name Skill sources in %s without filtering by department', async (mode) => {
  vi.spyOn(auth, 'getStoredUserInfo').mockReturnValue(organization);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/workspace/directory') return Response.json({ items: [
      { workspaceId: 'personal', workspaceMemberId: 'member', workspaceType: 'team', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' },
    ] });
    if (url.pathname !== '/api/workspace/skills/cloud') return Response.json({ skills: [] });
    if (url.searchParams.get('source') === 'maas-skillhub') return Response.json({ skills: [
      { resourceId: 'hub', title: 'Hub Skill', provider: 'maas-skillhub' },
    ] });
    const skill = { title: 'Icon Skill', provider: 'hdw', ownerMemberId: 'member', sourceLabel: 'HiDesign Community' };
    return Response.json({ skills: [
      { ...skill, resourceId: 'migrated', scope: 'department:gxrj.xt', publicationSourceType: 'legacy' },
      { ...skill, resourceId: 'public', scope: 'public', publicationSourceType: 'local_import' },
    ] });
  }));
  render(<I18nProvider initial="zh-CN"><SquareView tab="skill" mode={mode} /></I18nProvider>);
  const cards = await screen.findAllByText('Icon Skill');
  expect(cards).toHaveLength(2);
  expect(cards[0]!.closest('article')).toHaveTextContent('来源：社区 / 技术平台部');
  expect(within(cards[1]!.closest('article')!).getByText('来源：社区')).toBeTruthy();
  if (mode === 'community') expect(await screen.findByText('来源：MaaS Skillhub')).toBeTruthy();
});

it('resolves the actual second-level department and does not invent one without login metadata', () => {
  expect(publicationDepartmentFromUserInfo(organization)).toEqual({ id: 'gxrj.xt', name: '技术平台部' });
  expect(publicationDepartmentFromUserInfo({ departmentDetail: '软件产品研发中心/技术平台部/设计体系管理组' }))
    .toEqual({ id: '软件产品研发中心/技术平台部', name: '技术平台部' });
  expect(publicationDepartmentFromUserInfo({ departmentPath: '软件产品研发中心' })).toBeNull();
  expect(publicationDepartmentFromUserInfo(null)).toBeNull();
});

it.each(['community', 'my-publishes'] as const)('keeps resource tabs and ordered filters in the existing %s page', async (mode) => {
  vi.spyOn(auth, 'getStoredUserInfo').mockReturnValue(organization);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/community/resource-migrations') return Response.json({ planId: 'a'.repeat(64), items: [], readyCount: 0, blockedCount: 0 });
    if (String(input) === '/api/workspace/directory') return Response.json({ items: [{ workspaceId: 'personal', workspaceMemberId: 'member', workspaceType: 'team', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' }] });
    return Response.json({ skills: [], servers: [] });
  }));
  render(<I18nProvider initial="zh-CN"><SquareView tab="skill" mode={mode} /></I18nProvider>);
  const filters = screen.getByTestId('community-resource-filters');
  const search = within(filters).getByRole('searchbox', { name: '搜索 Skill' });
  const range = within(filters).getByRole('button', { name: '范围' });
  const category = await within(filters).findByRole('button', { name: '分类' });
  const sort = within(filters).getByRole('button', { name: '排序' });
  for (const [before, after] of [[range, category], [category, sort], [sort, search]]) {
    expect(before!.compareDocumentPosition(after!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['模板', 'Skill', 'MCP', '工具']);
  expect(screen.getByRole('tab', { name: 'Skill' }).parentElement).not.toContainElement(filters);
  expect(screen.queryByText('预览部门分类')).not.toBeInTheDocument();
  fireEvent.click(range);
  expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual(['全部', '技术平台部']);
  fireEvent.click(screen.getByRole('menuitemradio', { name: '技术平台部' }));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('scope=community') && String(input).includes('range=department'))).toBe(true));
  expect(category).not.toBeDisabled();
  fireEvent.click(range);
  fireEvent.click(screen.getByRole('menuitemradio', { name: '全部' }));
  expect(screen.queryByText('部门内容暂不可用')).not.toBeInTheDocument();
  expect(category).not.toBeDisabled();
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});

it.each([
  ['projects', '模板'], ['mcp', 'MCP'], ['tool', '工具'],
])('sorts and searches the %s catalog from the second toolbar row', async (tab, label) => {
  const items = [
    { key: 'middle', title: 'Fixture Middle', peopleCount: 2, actionCount: 2, updatedAt: '2026-11-15T00:00:00Z' },
    { key: 'recent', title: 'Fixture Recent', peopleCount: 1, actionCount: 1, updatedAt: '2026-11-17T00:00:00Z' },
    { key: 'popular', title: 'Fixture Popular', peopleCount: 10, actionCount: 20, updatedAt: '2026-11-16T00:00:00Z' },
  ];
  vi.spyOn(auth, 'getStoredUserInfo').mockReturnValue(organization);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/community/resource-migrations') return Response.json({ planId: 'a'.repeat(64), items: [], readyCount: 0, blockedCount: 0 });
    if (url === '/api/workspace/directory') return Response.json({ items: [
      { workspaceId: 'personal', workspaceMemberId: 'member', workspaceType: 'team', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' },
    ] });
    if (url.startsWith('/api/marketplaces/hdw-community/plugins')) return Response.json({ plugins: items.map((item) => ({
      ...item, name: item.key, version: '1.0.0', previewUserCount: item.peopleCount,
    })) });
    if (url.startsWith('/api/workspace/mcp/cloud?')) return Response.json({ templates: items.map((item) => ({
      ...item, id: item.key, resourceId: item.key, ownerMemberId: 'author', label: item.title, transport: 'http', url: 'https://example.com',
    })) });
    if (url.startsWith('/api/workspace/tool/cloud?')) return Response.json({ tools: items.map((item) => ({
      ...item, resourceId: item.key, ownerMemberId: 'author', label: item.title, name: item.title,
      url: 'https://example.com', description: '', createdAt: item.updatedAt,
    })) });
    return Response.json({ servers: [] });
  }));
  render(<I18nProvider initial="zh-CN"><SquareView tab={tab} /></I18nProvider>);
  const filters = screen.getByTestId('community-resource-filters');
  const search = within(filters).getByRole('searchbox', { name: `搜索 ${label}` });
  const sort = within(filters).getByRole('button', { name: '排序' });
  expect(sort.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole('tab', { name: label }).parentElement).not.toContainElement(filters);
  await screen.findByText('Fixture Middle');
  const titles = () => Array.from(document.querySelectorAll(tab === 'projects'
    ? '[data-testid="square-projects-grid"] [data-plugin-name]'
    : 'article')).map((card) => card.textContent?.match(/Fixture (Middle|Recent|Popular)/)?.[0]).filter(Boolean);
  expect(titles()).toEqual(['Fixture Middle', 'Fixture Recent', 'Fixture Popular']);
  const chooseSort = (name: string) => {
    fireEvent.click(sort);
    fireEvent.click(screen.getByRole('menuitemradio', { name }));
  };
  chooseSort('最受欢迎');
  expect(titles()).toEqual(['Fixture Popular', 'Fixture Middle', 'Fixture Recent']);
  chooseSort('最近更新');
  expect(titles()).toEqual(['Fixture Recent', 'Fixture Popular', 'Fixture Middle']);
  fireEvent.change(search, { target: { value: 'Fixture Popular' } });
  expect(titles()).toEqual(['Fixture Popular']);
  chooseSort('默认');
  expect(titles()).toEqual(['Fixture Popular']);
  fireEvent.change(search, { target: { value: '' } });
  expect(titles()).toEqual(['Fixture Middle', 'Fixture Recent', 'Fixture Popular']);
});
