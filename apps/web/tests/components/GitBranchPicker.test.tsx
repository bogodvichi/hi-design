// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitBranchPicker } from '../../src/components/GitBranchPicker';
import { I18nProvider } from '../../src/i18n';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GitBranchPicker', () => {
  it('always shows the trigger and exposes shared options for a team project', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({
          ok: true,
          options: [
            {
              id: 'shared-1',
              repositoryUrl: 'https://example.com/me/shared-repo.git',
              branch: 'main',
            },
          ],
        });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({ code: 0, data: { git_refs: [] } });
      }
      if (url.startsWith('/api/git/remote-branches?url=')) {
        return Response.json({ ok: true, branches: ['main'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId="team-1"
          isTeamProject
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/git/repository-options',
      expect.anything(),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/hdw/api/team/team-1/git-refs',
      expect.anything(),
    ));
    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    expect(screen.getByTestId('git-branch-trigger')).toBeTruthy();
    expect(screen.getByTestId('git-branch-panel')).toBeTruthy();
    expect(await screen.findByText('main')).toBeTruthy();
    expect(screen.getByTestId('git-branch-new-repository')).toBeTruthy();
  });

  it('copies a locked branch instead of opening the selection panel', async () => {
    const onChange = vi.fn();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: {
        git_refs: [
          {
            id: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
            git_url: 'https://example.com/team/repo.git',
            git_branch_name: 'main',
          },
        ],
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'release',
            gitRefId: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          onCopyFeedback={onChange}
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByTestId('git-branch-trigger');
    fireEvent.click(trigger);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('release'));
    expect(screen.queryByTestId('git-branch-panel')).toBeNull();
  });

  it('groups branches from the same repository URL and reports the selected ref', async () => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [
              {
                id: 'd2494142-5702-4a4f-9b78-c885bd03002c',
                git_url: 'https://example.com/team/repo.git',
                git_branch_name: 'main',
              },
              {
                id: '8a637433-a2a7-4bbe-9602-ab25cb838967',
                git_url: 'https://EXAMPLE.com/team/repo',
                git_branch_name: 'release',
              },
            ],
          },
        });
      }
      if (url.startsWith('/api/git/remote-branches?url=')) {
        return Response.json({
          ok: true,
          url,
          branches: ['main', 'develop'],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId="team-1"
          isTeamProject
          onChange={onChange}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByTestId('git-branch-trigger');
    fireEvent.click(trigger);

    expect(await screen.findByTestId('git-branch-panel')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('git-branch-repo-group')).toHaveLength(1));
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText('release')).toBeTruthy();
    expect(await screen.findByText('develop')).toBeTruthy();

    fireEvent.click(screen.getByText('release'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'release',
      gitRefId: '8a637433-a2a7-4bbe-9602-ab25cb838967',
    }));
  });

  it('allows reselecting the current branch and preserves its UUID ref id', async () => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [
              {
                id: 'd2494142-5702-4a4f-9b78-c885bd03002c',
                git_url: 'https://example.com/team/repo.git',
                git_branch_name: 'dev',
              },
            ],
          },
        });
      }
      if (url.startsWith('/api/git/remote-branches?url=')) {
        return Response.json({ ok: true, branches: ['dev', 'main'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'dev',
            gitRefId: 'd2494142-5702-4a4f-9b78-c885bd03002c',
          }}
          teamId="team-1"
          isTeamProject
          onChange={onChange}
        />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    const selectedOption = (await screen.findAllByTestId('git-branch-item'))
      .find((item) => item.title === 'dev');
    expect(selectedOption).toBeTruthy();
    if (selectedOption) fireEvent.click(selectedOption);

    expect(onChange).toHaveBeenCalledWith({
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'dev',
      gitRefId: 'd2494142-5702-4a4f-9b78-c885bd03002c',
    });
  });
});
