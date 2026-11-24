// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

import { CreateGitRepositoryDialog } from '../../src/components/CreateGitRepositoryDialog';
import { I18nProvider } from '../../src/i18n';

const workspaceContext = {
  workspaceId: 'team-1',
  workspaceType: 'team',
  workspaceMemberId: 'member-1',
  role: 'owner',
  memberStatus: 'active',
  lifecycleState: 'active',
  workspaceKind: 'normal',
} as WorkspaceCollabContext;

function renderDialog(props: Partial<Parameters<typeof CreateGitRepositoryDialog>[0]> = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <CreateGitRepositoryDialog
        teamId="team-1"
        isTeamProject={false}
        workspaceContext={workspaceContext}
        existingRepositories={[]}
        onClose={vi.fn()}
        onCreated={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CreateGitRepositoryDialog', () => {
  it('treats a configured shared or team repository branch as a duplicate', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git') {
        return Response.json({ ok: true, branches: ['main', 'feature/one'] });
      }
      if (url.includes('/git-refs/check?')) {
        return Response.json({ code: 0, data: { available: true } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onCreated = vi.fn();

    renderDialog({
      isTeamProject: true,
      existingRepositories: [{
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'feature/one',
      }],
      onClose,
      onCreated,
    });

    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    fireEvent.change(screen.getByLabelText('分支'), {
      target: { value: 'feature/one' },
    });

    expect(await screen.findByText('该仓库和分支已存在')).toBeTruthy();
    expect((screen.getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled)
      .toBe(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'))
      .toHaveLength(0);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('allows creating a repository branch that was only suggested remotely', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        !init?.method
        && url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git'
      ) {
        return Response.json({ ok: true, branches: ['feature/remote'] });
      }
      if (init?.method === 'POST' && url === '/api/git/repository-options') {
        expect(JSON.parse(String(init?.body))).toEqual({
          repositoryUrl: 'https://gitlab.example.com/team/server.git',
          branch: 'feature/remote',
        });
        return Response.json({
          ok: true,
          repository: {
            id: 'gitrepo-1',
            workspaceId: 'shared-space-team',
            repositoryUrl: 'https://gitlab.example.com/team/server.git',
            branch: 'feature/remote',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onCreated = vi.fn();

    renderDialog({ onClose, onCreated });

    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    await waitFor(() => {
      const option = document.querySelector<HTMLButtonElement>(
        '#create-git-repository-branch-options option',
      );
      expect(option?.value).toBe('feature/remote');
    });
    fireEvent.change(screen.getByLabelText('分支'), {
      target: { value: 'feature/remote' },
    });

    const saveButton = screen.getByRole('button', { name: '创建' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(saveButton);
    });

    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
