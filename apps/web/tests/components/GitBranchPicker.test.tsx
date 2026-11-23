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
  it('hides the trigger when the project has no linked git refs', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { git_refs: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId="team-1"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('git-branch-trigger')).toBeNull();
  });

  it('groups branches from the same repository URL and reports the selected ref', async () => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [
              {
                id: 11,
                git_url: 'https://example.com/team/repo.git',
                git_branch_name: 'main',
              },
              {
                id: 12,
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
      gitRefId: '12',
    }));
  });
});
