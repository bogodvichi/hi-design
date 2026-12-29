// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAllView } from '../../src/components/PersonalAllView';
import { GitBranchPicker } from '../../src/components/GitBranchPicker';
import { SharedWithMeView } from '../../src/components/SharedWithMeView';
import { navigate } from '../../src/router';
import type { CloudSkillList } from '../../src/components/CloudSkillList';
import type { AddSkillDialog } from '../../src/components/AddSkillDialog';
import type { ComponentProps } from 'react';

vi.mock('../../src/i18n', () => {
  const translate = (key: string) => key;
  return { useT: () => translate };
});
vi.mock('../../src/router', () => ({ navigate: vi.fn() }));
vi.mock('../../src/components/RecentProjectsStrip', () => ({ RecentProjectsStrip: () => <div>projects</div> }));
vi.mock('../../src/components/CloudSkillList', () => ({
  CloudSkillList: ({ workspaceId, workspaceMemberId, workspaceType, mode = 'personal' }: ComponentProps<typeof CloudSkillList>) => (
    <div data-testid="skill-list">{[workspaceId, workspaceMemberId, workspaceType, mode].join(':')}</div>
  ),
}));
vi.mock('../../src/components/CloudMcpList', () => ({
  CloudMcpList: ({ workspaceId, workspaceMemberId, workspaceType, mode = 'personal' }: ComponentProps<typeof CloudSkillList>) => (
    <div data-testid="mcp-list">{[workspaceId, workspaceMemberId, workspaceType, mode].join(':')}</div>
  ),
}));
vi.mock('../../src/components/AddSkillDialog', () => ({
  AddSkillDialog: ({ open, workspaceContext, onClose }: ComponentProps<typeof AddSkillDialog>) => open ? (
    <div role="dialog" aria-label="add-skill">{workspaceContext?.workspaceId}<button onClick={onClose}>close</button></div>
  ) : null,
}));
vi.mock('../../src/components/AddMcpDialog', () => ({
  AddMcpDialog: ({ open, workspaceContext, onClose }: ComponentProps<typeof AddSkillDialog>) => open ? (
    <div role="dialog" aria-label="add-mcp">{workspaceContext?.workspaceId}<button onClick={onClose}>close</button></div>
  ) : null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/workspace/directory') return Response.json({ items: [
      { workspaceId: 'active-team', workspaceMemberId: 'team-member', workspaceType: 'team', isDefaultTeam: false },
      { workspaceId: 'personal-space', workspaceMemberId: 'personal-member', workspaceType: 'team', isDefaultTeam: true,
        role: 'owner', memberStatus: 'active', lifecycleState: 'active' },
    ] });
    return Response.json({ projects: [], folders: [], code: 0, data: { folders: [], projects: [] } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('manages the existing personal Git list and refreshes the composer picker', async () => {
  const repository = {
    id: 'personal-repo',
    repositoryUrl: 'https://gitlab.example.com/personal/site.git',
    branch: 'personal-main',
  };
  const options = [repository];
  const fallbackFetch = fetch;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/git/repository-options') {
      return Response.json({ ok: true, options });
    }
    if (String(input) === '/api/git/repository-options?id=personal-repo' && init?.method === 'DELETE') {
      options.pop();
      return Response.json({ ok: true, deleted: true });
    }
    return fallbackFetch(input, init);
  });
  vi.stubGlobal('fetch', fetchMock);

  render(<>
    <PersonalAllView onOpenProject={vi.fn()} onDeleteProject={vi.fn()} onRenameProject={vi.fn()} />
    <GitBranchPicker value={null} teamId={null} onChange={vi.fn()} />
  </>);

  const pickerTrigger = screen.getByTestId('git-branch-trigger');
  fireEvent.click(pickerTrigger);
  expect(await screen.findByText(repository.branch)).toBeTruthy();
  fireEvent.click(pickerTrigger);

  const settings = screen.getByRole('button', { name: 'homeGitBranch.configure' });
  settings.focus();
  fireEvent.click(settings);
  const dialog = within(screen.getByRole('dialog', { name: 'homeGitBranch.configure' }));
  const close = dialog.getAllByRole('button', { name: 'common.close' })[0]!;
  expect(document.activeElement).toBe(close);
  expect(dialog.queryByRole('tablist')).toBeNull();
  expect(await dialog.findByText(repository.branch)).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'projectConfig.gitDeleteRepository site' }));
  fireEvent.click(dialog.getByRole('button', { name: 'projectConfig.gitConfirm' }));
  expect(await dialog.findByText('projectConfig.gitEmpty')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith('/api/git/repository-options?id=personal-repo', expect.objectContaining({ method: 'DELETE' }));
  expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/git-refs'))).toBe(false);

  fireEvent.click(close);
  expect(document.activeElement).toBe(settings);
  fireEvent.click(pickerTrigger);
  expect(await screen.findByText('homeGitBranch.reposEmpty')).toBeTruthy();
});

describe.each(['personal', 'shared'] as const)('%s resource tabs', (scope) => {
  function view(tab?: string) {
    return scope === 'personal'
      ? <PersonalAllView tab={tab} onOpenProject={vi.fn()} onDeleteProject={vi.fn()} onRenameProject={vi.fn()} />
      : <SharedWithMeView tab={tab} onOpenProject={vi.fn()} />;
  }

  it('switches between projects, Skill and MCP with the personal identity and correct catalog mode', async () => {
    render(view());
    expect(screen.getByRole('tab', { name: 'personalScope.tabProjects' }).getAttribute('aria-selected')).toBe('true');
    for (const kind of ['skill', 'mcp'] as const) {
      fireEvent.click(screen.getByRole('tab', { name: kind === 'skill' ? 'personalScope.tabSkill' : 'personalScope.tabMcp' }));
      await waitFor(() => expect(screen.getByTestId(`${kind}-list`).textContent).toBe(`personal-space:personal-member:team:${scope}`));
      expect(navigate).toHaveBeenLastCalledWith(
        { kind: 'home', view: scope === 'personal' ? 'personal-all' : 'shared-with-me', tab: kind }, { replace: true },
      );
      expect(screen.queryByText('projects')).toBeNull();
      if (scope === 'personal') {
        fireEvent.click(screen.getByRole('button', { name: kind === 'skill' ? 'personalScope.addSkill' : 'personalScope.addMcp' }));
        expect(screen.getByRole('dialog', { name: `add-${kind}` }).textContent).toContain('personal-space');
        fireEvent.click(screen.getByRole('button', { name: 'close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
      } else {
        expect(screen.queryByRole('button', { name: /personalScope.add/ })).toBeNull();
      }
    }
    fireEvent.click(screen.getByRole('tab', { name: 'personalScope.tabProjects' }));
    expect(await screen.findByText('projects')).toBeTruthy();
    expect(screen.queryByTestId('mcp-list')).toBeNull();
  });

  it('opens a Skill deep link and follows route changes to MCP and projects', async () => {
    const { rerender } = render(view('skill'));
    await screen.findByTestId('skill-list');
    expect(screen.getByRole('tab', { name: 'personalScope.tabSkill' }).getAttribute('aria-selected')).toBe('true');
    rerender(view('mcp'));
    expect(await screen.findByTestId('mcp-list')).toBeTruthy();
    expect(screen.queryByTestId('skill-list')).toBeNull();
    rerender(view());
    expect(await screen.findByText('projects')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'personalScope.tabProjects' }).getAttribute('aria-selected')).toBe('true');
  });
});
