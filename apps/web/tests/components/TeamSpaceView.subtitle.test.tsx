// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamSpaceView } from '../../src/components/TeamSpaceView';
import { I18nProvider } from '../../src/i18n';
import type { WorkspaceKind } from '@open-design/contracts';

vi.mock('../../src/components/CloudSkillList', () => ({ CloudSkillList: () => <div>Skill content</div> }));
vi.mock('../../src/components/CloudMcpList', () => ({ CloudMcpList: () => <div>MCP content</div> }));
vi.mock('../../src/components/AddSkillDialog', () => ({ AddSkillDialog: () => null }));
vi.mock('../../src/components/AddMcpDialog', () => ({ AddMcpDialog: () => null }));
vi.mock('../../src/auth/auth', async (original) => ({
  ...await original<typeof import('../../src/auth/auth')>(),
  getStoredUsername: () => 'teammate',
}));
vi.mock('../../src/utils/deterministicId', async (original) => ({
  ...await original<typeof import('../../src/utils/deterministicId')>(),
  getTeamMemberId: async () => 'member-1',
}));

function renderTeamSpace(workspaceKind?: WorkspaceKind) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId: 'team-1',
        workspaceName: 'Design Team',
        workspaceType: 'team',
        workspaceMemberId: 'member-1',
        role: 'member',
        memberStatus: 'active',
        lifecycleState: 'active',
        workspaceKind,
      }] });
    }
    if (url === '/api/hdw/api/team/team-1/member/member-1') {
      return Response.json({ code: 0, data: { workspace_member_id: 'member-1', role: 'member' } });
    }
    return Response.json({ code: 0, data: { folders: [], projects: [] }, projects: [] });
  }));

  render(
    <I18nProvider initial="zh-CN">
      <TeamSpaceView teamId="team-1" />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TeamSpaceView workspace subtitle', () => {
  it('labels IRDMS workspaces from the directory context', async () => {
    renderTeamSpace('irdms');

    await screen.findByText('Design Team');
    expect(screen.getByText('IRDMS项目')).toBeInTheDocument();
  });

  it('labels normal workspaces from the directory context', async () => {
    renderTeamSpace('normal');

    await screen.findByText('Design Team');
    expect(screen.getByText('其他项目')).toBeInTheDocument();
  });
});
