// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { UnifiedShareDialog } from '../../src/components/UnifiedShareDialog';
import { EntryTopRightCluster } from '../../src/components/EntryNavRail';
import type { WorkspaceCollabContext } from '@open-design/contracts';
// Preload the lazy lesson outside Testing Library's DOM wait budget.
import '../../src/components/vue-guide/VueLesson';
import { DEFAULT_CONFIG } from '../../src/state/config';
import { I18nProvider } from '../../src/i18n';
import { VueGuideProvider, useOpenVueGuide } from '../../src/components/vue-guide/VueGuide';

function Account() {
  const start = useOpenVueGuide();
  return <button onClick={start}>新手引导</button>;
}

function app(ready = true, onStartDesign = vi.fn()) {
  return <I18nProvider initial="zh-CN">
    <VueGuideProvider account="test" ready={ready} onStartDesign={onStartDesign} surface={{
      config: DEFAULT_CONFIG, agents: [], projects: [], modelConnections: [], workspace: null,
    }}><Account /></VueGuideProvider>
  </I18nProvider>;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

function expectStep(step: number) {
  const progress = document.querySelector('[data-guide-progress]');
  expect(progress?.getAttribute('aria-valuenow')).toBe(String(step));
  expect(progress?.getAttribute('aria-valuemax')).toBe('5');
  expect(progress?.textContent).toBe(`${step} / 5`);
  expect(progress?.children.length).toBe(0);
  expect(document.querySelector('[data-guide-bar]')).toBeNull();
  expect(document.querySelector('[data-dialog-backdrop][data-guide-dock]')).toBeNull();
  expect(document.querySelector('[data-dialog-backdrop]')?.getAttribute('style') ?? '').not.toContain('--guide-reserve');
}

async function saveExample() {
  const trigger = await screen.findByTestId('git-branch-trigger');
  expect(screen.getByTestId('home-view').textContent).not.toContain('设计一个充电车位详情页');
  expect(screen.getByTestId('unified-model-picker')).toBeTruthy();
  expect(document.querySelector('.home-view .recent-projects')).toBeTruthy();
  expectStep(1);
  expect((screen.getByTestId('home-hero-submit') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(trigger);
  // An outside press on the hint should never dismiss the current menu.
  fireEvent.mouseDown(screen.getByLabelText('退出引导'));
  fireEvent.click(screen.getByTestId('git-branch-configure'));
  expect(screen.getByDisplayValue('https://git.example.com/design/charging-space.git')).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'dev', checked: true })).toBeTruthy();
  expectStep(1);
  fireEvent.click(screen.getByText('保存'));
  expectStep(2);
  expect(screen.queryByTestId('git-repository-draft-card')).toBeNull();
  expect(screen.getByTestId('home-view').textContent).toContain('设计一个充电车位详情页');
  expect(document.querySelector('.entry-nav-rail')).toBeTruthy();
  expect(screen.getByTestId('project-location-trigger')).toBeTruthy();
}

it('waits for the workspace, offers the Vue lesson just once and preserves the original page', () => {
  const first = render(app(false));
  expect(screen.queryByText('探索 Vue 工程设计')).toBeNull();
  const original = screen.getByText('新手引导');
  first.rerender(app());
  expect(screen.getByText('探索 Vue 工程设计')).toBeTruthy();
  expect(screen.getByText('跟随示例，体验如何在真实 Vue 工程中用 AI 设计页面。')).toBeTruthy();
  expect(screen.getByText('随时点击「头像 → 新手引导」重新体验')).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(screen.getByText('稍后再说'));
  expect(screen.getByText('新手引导')).toBe(original);
  first.unmount();
  render(app());
  expect(screen.queryByText('探索 Vue 工程设计')).toBeNull();
});

it('can restart after skipping, connect the example branch and exit without touching Git', async () => {
  const network = vi.fn(() => Promise.reject(new Error('Unexpected network request')));
  vi.stubGlobal('fetch', network);
  render(app());
  fireEvent.click(screen.getByText('稍后再说'));
  fireEvent.click(screen.getByText('新手引导'));
  fireEvent.click(screen.getByText('开始体验'));
  await saveExample();
  expect((screen.getByTestId('home-hero-submit') as HTMLButtonElement).disabled).toBe(false);
  const exit = screen.getByLabelText('退出引导');
  expect(exit.closest('[data-guide-tip]')).toBeTruthy();
  expect(exit.textContent).toBe('');
  expect(exit.querySelector('svg')).toBeTruthy();
  fireEvent.click(exit);
  expect(screen.queryByTestId('git-branch-trigger')).toBeNull();
  expect(network).not.toHaveBeenCalled();
});

it('uses only example data from design through preview, compilation and share, then resets', async () => {
  const network = vi.fn(() => Promise.reject(new Error('Unexpected network request')));
  vi.stubGlobal('fetch', network);
  const writeText = vi.fn();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(app());
  fireEvent.click(screen.getByText('开始体验'));
  await saveExample();
  vi.useFakeTimers();
  const click = (text: string) => fireEvent.click(screen.getByText(text));
  const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  expect(document.querySelector('.app .split .split-chat-slot .pane')).toBeTruthy();
  expect(screen.getByTestId('chat-composer')).toBeTruthy();
  expect(screen.getByTestId('unified-model-picker')).toBeTruthy();
  expect(screen.queryByTestId('file-workspace')).toBeNull();
  expectStep(2);
  const designTitle = screen.getByText('AI 设计');
  expect(designTitle.parentElement?.querySelector('[data-guide-progress]')?.textContent).toBe('2 / 5');
  expect(screen.getByTestId('task-activity-toggle').getAttribute('data-run-state')).toBe('running');
  await advance(800);
  expect(screen.getByTestId('task-activity-preview').textContent).toContain('车位信息和充电曲线');
  await advance(800);
  expect(screen.getByTestId('task-activity-preview').textContent).toContain('启动本地服务');
  expect(screen.getByText('正在启动本地预览服务…')).toBeTruthy();
  expect(screen.getByText('AI 设计')).toBeTruthy();
  expect(screen.queryByTestId('file-workspace')).toBeNull();
  await advance(800);
  expect(screen.getByTestId('task-activity-toggle').getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByTestId('file-workspace')).toBeTruthy();
  expect(screen.getByTestId('file-ops-row-open-http://localhost:5173/spaces/B2-086')).toBeTruthy();
  expect(screen.getByText('编辑车位')).toBeTruthy();
  expectStep(3);
  expect(screen.queryByText('AI 设计')).toBeNull();
  const workspace = screen.getByTestId('file-workspace');
  await act(async () => { click('开发工具'); });
  expect(screen.getByText('运行中').closest('[inert]')).toBeNull();
  expect(screen.getByText('本地服务运行中')).toBeTruthy();
  const reopen = vi.fn();
  screen.getByLabelText('本地预览服务').addEventListener('click', reopen);
  click('下一步');
  expect(reopen).not.toHaveBeenCalled();
  expectStep(4);
  expect(screen.getByTestId('file-workspace')).toBe(workspace);
  expect(screen.queryByRole('dialog', { name: '编辑车位' })).toBeNull();
  expect(screen.getByText('开始编译').closest('[inert]')).toBeNull();
  expect(screen.getByText(/可独立查看、评论和分享/)).toBeTruthy();
  click('开始编译');
  expectStep(4);
  expect(document.querySelector('[data-user-action-card="build"]')).toBeTruthy();
  expect(screen.queryByTestId('file-ops-row-open-preview-dist/index.html')).toBeNull();
  await advance(600);
  expect(screen.getByTestId('task-activity-preview').textContent).toContain('打包 Vue 页面');
  await advance(1200);
  expect(screen.getByText('新能源专用')).toBeTruthy();
  const previewTab = screen.getByRole('tab', { name: '本地预览' });
  const buildTab = screen.getByRole('tab', { name: 'index.html' });
  expect(buildTab.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(previewTab);
  expect(previewTab.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByTestId('file-ops-row-open-preview-dist/index.html'));
  expect(buildTab.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText('后续修改设计后，记得重新编译').tagName).toBe('STRONG');
  fireEvent.click(screen.getByLabelText('分享'));
  expectStep(5);
  expect(screen.getByRole('tab', { name: '分享链接' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByDisplayValue('https://example.invalid/share/charging-space')).toBeTruthy();
  expect(screen.queryByText('生成链接')).toBeNull();
  expect(screen.getByText('分享到社区').closest('[inert]')).toBeNull();
  click('分享到社区');
  expect(screen.getByDisplayValue('充电车位详情页（Vue）')).toBeTruthy();
  click('分享文件');
  expect(screen.getByDisplayValue('lin@example.com')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: '分享链接' }));
  click('复制链接');
  expect(screen.getByText('恭喜你，完成初次体验！')).toBeTruthy();
  expect(screen.getByText('你已经完成 Vue 工程设计体验，现在可以尝试自己的项目啦～')).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
  click('再试一次');
  expectStep(1);
  expect(screen.getByTestId('git-branch-trigger').textContent).toContain('选择仓库分支');
  expect(writeText).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
});

it('advances the highlighted action with Next without skipping the repository, preview or build', async () => {
  vi.stubGlobal('fetch', vi.fn());
  const onStartDesign = vi.fn();
  render(app(true, onStartDesign));
  fireEvent.click(screen.getByText('开始体验'));
  await screen.findByTestId('git-branch-trigger');
  vi.useFakeTimers();
  const next = async () => {
    const button = screen.getByText('下一步').closest('button')!;
    expect(button.disabled).toBe(false);
    await act(async () => { fireEvent.click(button); });
  };
  const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await next();
  expect(screen.getByTestId('git-branch-configure')).toBeTruthy();
  await next();
  expect(screen.getByTestId('git-repository-draft-card')).toBeTruthy();
  await next();
  expectStep(2);
  await next();
  expect(screen.getByText('下一步').closest('button')?.disabled).toBe(true);
  await advance(1600);
  await advance(800);
  expectStep(3);
  await next();
  expect(screen.getByText('本地服务运行中')).toBeTruthy();
  await next();
  expectStep(4);
  expect(screen.queryByDisplayValue('B2-086')).toBeNull();
  expect(screen.getByText('开始编译')).toBeTruthy();
  await next();
  expect(screen.getByText('下一步').closest('button')?.disabled).toBe(true);
  await advance(1800);
  expectStep(5);
  await next();
  expect(screen.getByDisplayValue('https://example.invalid/share/charging-space')).toBeTruthy();
  await next();
  expect(screen.getByText('恭喜你，完成初次体验！')).toBeTruthy();
  expect(onStartDesign).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('开始设计'));
  expect(onStartDesign).toHaveBeenCalledOnce();
  expect(screen.queryByText('恭喜你，完成初次体验！')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('shows the same invitation every time the user selects the avatar menu guide', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ loggedIn: false, items: [] })));
  render(<StrictMode><I18nProvider initial="zh-CN">
    <VueGuideProvider ready account="user" onStartDesign={vi.fn()}>
      <EntryTopRightCluster page="home" context={{ workspaceId: 'demo', displayName: 'Demo',
        workspaceType: 'personal', role: 'owner' } as WorkspaceCollabContext} />
    </VueGuideProvider>
  </I18nProvider></StrictMode>);
  fireEvent.click(screen.getByText('稍后再说'));
  const openFromAvatar = () => {
    fireEvent.click(screen.getByTestId('entry-nav-account'));
    fireEvent.click(screen.getByRole('menuitem', { name: '新手引导' }));
    expect(screen.getByText('探索 Vue 工程设计')).toBeTruthy();
    expect(screen.queryByTestId('git-branch-trigger')).toBeNull();
    return screen.getByText('开始体验').closest('dialog')!;
  };
  expect(openFromAvatar().open).toBe(true);
  fireEvent.click(screen.getByText('稍后再说'));
  const shell = openFromAvatar();
  // A native close can leave the invitation mounted until its close event arrives.
  shell.close();
  expect(openFromAvatar().open).toBe(true);
  fireEvent(shell, new Event('close'));
  expect(screen.getByText('开始体验').closest('dialog')?.open).toBe(true);
  shell.close();
  fireEvent(shell, new Event('close'));
  expect(screen.queryByText('开始体验')).toBeNull();
  expect(openFromAvatar().open).toBe(true);
  fireEvent.click(screen.getByText('开始体验'));
  expect(await screen.findByTestId('git-branch-trigger')).toBeTruthy();
  fireEvent.keyDown(screen.getByTestId('git-branch-trigger'), { key: 'Escape' });
  expect(screen.queryByTestId('git-branch-trigger')).toBeNull();
});

it.each([['分享到社区', '发布'], ['分享文件', '分享']])('ends the %s example without sending anything', (tab, action) => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  const finish = vi.fn();
  render(<I18nProvider initial="zh-CN">
    <UnifiedShareDialog projectId="guide" workspaceId="" workspaceContext={null} projectName="充电车位详情页（Vue）"
      onClose={vi.fn()} example={{ url: 'https://example.invalid/share/demo', recipient: 'lin@example.com', finish }} />
  </I18nProvider>);
  fireEvent.click(screen.getByRole('tab', { name: tab }));
  fireEvent.click(screen.getByRole('button', { name: action }));
  expect(finish).toHaveBeenCalledOnce();
  expect(network).not.toHaveBeenCalled();
});
