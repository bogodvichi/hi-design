// The cloud transfer carries the review binding. Daemon catalog publications
// omit that field so they preserve the value already stored by the service.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCollabRuntime, type CollabRuntime } from '../../src/collab/runtime.js';
import type { ResourceHubPrincipal } from '../../src/collab/resource-principal.js';

const SOURCE_PRINCIPAL: ResourceHubPrincipal = {
  memberId: 'member-owner',
  teamId: 'team-personal',
  role: 'owner',
  lifecycleState: 'active',
};

describe('team project catalog preserves the cloud review binding', () => {
  let runtime: CollabRuntime | null = null;

  afterEach(() => {
    runtime?.dispose();
    runtime = null;
  });

  it('omits the review field from content and metadata publishing', async () => {
    const upsert = vi.fn(async (_input: Record<string, unknown>, _principal?: unknown) => {});
    runtime = createCollabRuntime({
      adapter: { publish: vi.fn(async () => ({ version: 1, versionId: 'v1' })) },
      describeProject: () => ({ name: 'Project without review' }),
      teamProjectCatalog: { upsert, remove: vi.fn(async () => {}) },
    });

    await runtime.requestTeamShare('project-2', SOURCE_PRINCIPAL, null);

    const input = upsert.mock.calls[0]?.[0] ?? {};
    expect('uedroReviewId' in input).toBe(false);
  });

  it('leaves the review carried by a cloud transfer intact during the follow-up upsert', async () => {
    const upsert = vi.fn(async (_input: Record<string, unknown>, _principal?: unknown) => {});
    const targetPrincipal: ResourceHubPrincipal = {
      ...SOURCE_PRINCIPAL,
      teamId: 'team-shared',
      memberId: 'member-target',
    };
    runtime = createCollabRuntime({
      adapter: {
        publish: vi.fn(async () => null),
        transferToWorkspace: vi.fn(async () => ({
          version: 9,
          versionId: 'v9',
          resourceId: 'res-1',
          targetOwnerMemberId: 'member-target',
        })),
      },
      describeProject: () => ({ name: 'Moved project' }),
      teamProjectCatalog: { upsert, remove: vi.fn(async () => {}) },
    });

    await runtime.requestTeamTransfer(
      'project-1',
      'team-personal',
      'team-shared',
      targetPrincipal,
    );

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-1' }),
      expect.objectContaining({ teamId: 'team-shared' }),
    );
    expect(upsert.mock.calls[0]?.[0]).not.toHaveProperty('uedroReviewId');
  });
});
