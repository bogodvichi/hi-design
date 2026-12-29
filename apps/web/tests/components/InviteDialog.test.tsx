// @vitest-environment jsdom

import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InviteDialog } from '../../src/components/InviteDialog';
import { I18nProvider } from '../../src/i18n';

function openDialog(canAssignRoles = true) {
  const onClose = vi.fn();
  render(
    <I18nProvider initial="zh-CN">
      <InviteDialog open teamId="design" workspaceContext={null}
        canAssignRoles={canAssignRoles} onClose={onClose} />
    </I18nProvider>,
  );
  return onClose;
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem('open-design:auth-session');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('opens on an empty selection with a title only and no submit action until a person is selected', () => {
  const close = openDialog();
  expect(screen.getByRole('dialog', { name: '添加项目成员' })).toBeTruthy();
  expect(screen.queryByText(/受邀|邀请/)).toBeNull();
  expect(screen.getByText('还未选择成员')).toBeTruthy();
  expect(screen.getByRole('button', { name: '确认添加' }).hasAttribute('disabled')).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(close).toHaveBeenCalledOnce();
});

const people = [
  { id: '1', name: '林晨', email: 'chen@example.org', userDeptPath: '产品中心' },
  { id: '2', name: '林晨', email: 'lin@example.org', userDeptPath: '体验设计部' },
  { id: '3', name: '陈一帆', email: 'fan@example.org' },
];

function directory(avatars: Record<string, string> = {}) {
  vi.useFakeTimers();
  const search = vi.fn(async () => Response.json({ data: { list: people } }));
  vi.stubGlobal('fetch', (url: string) => url.endsWith('/members')
    ? Promise.resolve(Response.json({ code: 0, data: { members: [{ username: 'chen' }] } }))
    : url.endsWith('/member-avatars')
      ? Promise.resolve(Response.json({ code: 0, data: { avatars } }))
      : search());
  return search;
}

async function query(value: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  await act(() => vi.advanceTimersByTimeAsync(300));
}

it('distinguishes loading, no results, and search failures and lets the user retry', async () => {
  const search = directory();
  search.mockResolvedValueOnce(Response.json({ data: { list: [] } })).mockRejectedValueOnce(new Error());
  openDialog();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '林小满' } });
  await act(() => vi.advanceTimersByTimeAsync(299));
  expect(screen.getByText('正在搜索…')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('未找到匹配的同事')).toBeTruthy();
  await query('林');
  expect(screen.getByRole('alert').textContent).toContain('搜索失败');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(screen.getByRole('button', { name: /产品中心.*已是成员/ }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: /体验设计部.*选择/ })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByText('还未选择成员')).toBeTruthy();
});

it('keeps matching names intact in available, existing and picked results', async () => {
  directory();
  openDialog();
  await query(' 林 ');
  const existing = screen.getByRole('button', { name: /林晨.*产品中心.*已是成员/ });
  const available = screen.getByRole('button', { name: /林晨.*体验设计部.*选择/ });
  expect(existing.querySelector('mark')).toBeNull();
  expect(available.querySelector('mark')).toBeNull();
  fireEvent.click(available);
  await query('林晨');
  expect(screen.getByRole('button', { name: /林晨.*体验设计部.*已选/ }).querySelector('mark')).toBeNull();
});

it('keeps selections across searches, blocks duplicates and lets the last person be removed', async () => {
  directory();
  openDialog();
  await query('林');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(screen.getByText('待添加 · 1')).toBeTruthy();
  await query('陈');
  expect(screen.getByRole('button', { name: /体验设计部.*已选/ }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /陈一帆.*选择/ }));
  expect(screen.getByRole('button', { name: '确认添加（2 人）' }).hasAttribute('disabled')).toBe(false);
  await query('林');
  fireEvent.click(screen.getByRole('button', { name: '查看已选 2 人' }));
  fireEvent.click(screen.getByRole('button', { name: '移除陈一帆' }));
  fireEvent.click(screen.getByRole('button', { name: '移除林晨' }));
  expect(screen.getByText('还未选择成员')).toBeTruthy();
});

it('explains permissions and edits roles independently in a long list', async () => {
  const search = directory();
  openDialog();
  fireEvent.click(screen.getByRole('button', { name: '角色说明' }));
  expect(screen.getByText(/可添加、移除成员/)).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  for (let i = 1; i <= 6; i++) {
    const person = { id: String(i), name: '同事' + i, email: 'user' + i + '@example.org' };
    search.mockResolvedValueOnce(Response.json({ data: { list: [person] } }));
    await query(person.name);
    fireEvent.click(screen.getByRole('button', { name: /选择/ }));
  }
  expect(screen.getByText('待添加 · 6')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '同事1的角色，成员' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /访客/ }));
  expect(screen.getByRole('button', { name: '同事1的角色，访客' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '同事2的角色，成员' })).toBeTruthy();
});

it('locks edits while adding, preserves roles on failure, and lets the user continue after success', async () => {
  directory();
  sessionStorage.setItem('open-design:auth-session', JSON.stringify({ version: 1, username: 'owner' }));
  vi.stubGlobal('crypto', webcrypto);
  const close = openDialog();
  await query('林');
  fireEvent.click(screen.getByRole('button', { name: /体验设计部.*选择/ }));
  fireEvent.click(screen.getByRole('button', { name: '林晨的角色，成员' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /管理员/ }));

  vi.useRealTimers();
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ code: 0, data: { invited: 1, skipped: 0 } })));
  fireEvent.click(screen.getByRole('button', { name: '确认添加（1 人）' }));
  expect(screen.getByRole('button', { name: '添加中…' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  resolve(Response.json({ code: -1 }));
  expect((await screen.findByRole('alert')).textContent).toContain('添加失败');
  expect(screen.getByRole('button', { name: '林晨的角色，管理员' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重新添加（1 人）' }));
  expect(await screen.findByText('已添加 1 名项目成员')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '继续添加' }));
  expect(screen.getByText('还未选择成员')).toBeTruthy();
});

it('shows a fixed member role when the user cannot assign roles', async () => {
  directory();
  openDialog(false);
  await query('陈');
  fireEvent.click(screen.getByRole('button', { name: /陈一帆.*选择/ }));
  expect(screen.getByText('成员')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /陈一帆的角色/ })).toBeNull();
});

it('ignores a delayed response to a previous name while typing', async () => {
  const search = directory();
  let finish!: (response: Response) => void;
  search.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }));
  openDialog();
  await query('林');
  await query('陈');
  await act(async () => finish(Response.json({ data: { list: [] } })));
  expect(screen.getByRole('button', { name: /陈一帆.*选择/ })).toBeTruthy();
});

it('shows the matching user image in search and selection and falls back only for missing or broken images', async () => {
  const search = directory();
  const img = '/avatars/lin.png';
  search.mockResolvedValueOnce(Response.json({ data: { list: [people[0], { ...people[1], img }] } }));
  openDialog();
  await query('林');
  const existing = screen.getByRole('button', { name: /产品中心.*已是成员/ });
  const candidate = screen.getByRole('button', { name: /体验设计部.*选择/ });
  expect(existing.querySelector('img')).toBeNull();
  expect(candidate.querySelector('img')?.getAttribute('src')).toBe(img);
  fireEvent.click(candidate);
  const selected = screen.getByRole('dialog').querySelector('img');
  expect(selected?.getAttribute('src')).toBe(img);
  await act(async () => { fireEvent.error(selected!); });
  expect(screen.getByText('林')).toBeTruthy();
});

it('uses cached HDW avatars by account for people missing img, even when two names match', async () => {
  const digest = 'a'.repeat(64);
  const search = directory({ lin: digest, chen: 'b'.repeat(64) });
  search.mockResolvedValueOnce(Response.json({ data: { list: [
    { ...people[0], img: '/avatars/chen.png' }, { ...people[1], img: '  ' }, people[2],
  ] } }));
  openDialog();
  await query('林');
  const candidate = screen.getByRole('button', { name: /体验设计部.*选择/ });
  expect(candidate.querySelector('img')?.getAttribute('src')).toBe('/api/hdw/api/community/avatar/' + digest);
  expect(screen.getByRole('button', { name: /产品中心/ }).querySelector('img')?.getAttribute('src')).toBe('/avatars/chen.png');
  expect(screen.getByRole('button', { name: /陈一帆/ }).querySelector('img')).toBeNull();
  fireEvent.click(candidate);
  expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('/api/hdw/api/community/avatar/' + digest);
});

it('keeps selection available while the avatar cache responds and updates the selected person', async () => {
  directory();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const lookup = fetch;
  vi.stubGlobal('fetch', (url: string) => url.endsWith('/member-avatars') ? pending : lookup(url));
  openDialog();
  await query('林');
  fireEvent.click(screen.getByRole('button', { name: /体验设计部.*选择/ }));
  expect(screen.queryByText('林')).toBeNull();
  const digest = 'c'.repeat(64);
  await act(async () => finish(Response.json({ code: 0, data: { avatars: { lin: digest } } })));
  expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('/api/hdw/api/community/avatar/' + digest);
});

it('recovers a broken directory image from the HDW cache before using initials', async () => {
  const digest = 'd'.repeat(64);
  const search = directory({ lin: digest });
  search.mockResolvedValueOnce(Response.json({ data: { list: [{ ...people[1], img: '/expired.png' }] } }));
  openDialog();
  await query('林');
  const candidate = screen.getByRole('button', { name: /体验设计部/ });
  await act(async () => { fireEvent.error(candidate.querySelector('img')!); });
  expect(candidate.querySelector('img')?.getAttribute('src')).toBe('/api/hdw/api/community/avatar/' + digest);
  fireEvent.error(candidate.querySelector('img')!);
  expect(screen.getByText('林')).toBeTruthy();
});
