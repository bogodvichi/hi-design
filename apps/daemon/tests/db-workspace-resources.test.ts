import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  closeDatabase,
  deleteWorkspaceResource,
  deleteWorkspaceResourceByResourceId,
  ensureWorkspaceProject,
  ensureWorkspaceResource,
  getWorkspaceResource,
  getWorkspaceResourceByResourceId,
  insertProject,
  listTeamWorkspaceResourceWorkspaceIds,
  listWorkspaceActivity,
  listWorkspaceResources,
  openDatabase,
  updateWorkspaceResource,
} from '../src/db.js';

describe('workspace_resources persistence', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'od-workspace-resources-'));
  });

  afterEach(() => {
    closeDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function seed() {
    return openDatabase(tempDir, { dataDir: tempDir });
  }

  it('returns undefined for a resource that was never bound', () => {
    const db = seed();
    expect(getWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a')).toBeUndefined();
    expect(getWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a')).toBeUndefined();
    expect(listWorkspaceResources(db, 'plugin', 'ws-1')).toEqual([]);
  });

  it('migrates legacy bindings and persists community installation provenance across updates and reopen', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'skill', 'ws-1', 'legacy-skill', { visibility: 'team', resourceState: 'active' });
    db.exec('ALTER TABLE workspace_resources DROP COLUMN installation_source');
    closeDatabase();
    const migrated = seed();
    expect(getWorkspaceResource(migrated, 'skill', 'ws-1', 'legacy-skill'))
      .toMatchObject({ resourceState: 'active', installationSource: null });
    ensureWorkspaceResource(migrated, 'skill', 'ws-1', 'community-skill', { installationSource: 'community' });
    updateWorkspaceResource(migrated, 'skill', 'ws-1', 'legacy-skill', { installationSource: 'community' });
    updateWorkspaceResource(migrated, 'skill', 'ws-1', 'community-skill', { resourceState: 'active' });
    closeDatabase();
    const reopened = seed();
    expect(listWorkspaceResources(reopened, 'skill', 'ws-1')).toEqual(expect.arrayContaining([
      expect.objectContaining({ resourceId: 'community-skill', resourceState: 'active', installationSource: 'community' }),
      expect.objectContaining({ resourceId: 'legacy-skill', installationSource: 'community' }),
    ]));
  });

  it('binds a resource and round-trips every envelope field', () => {
    const db = seed();
    const now = Date.now();
    const bound = ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {
      visibility: 'personal',
      resourceState: 'active',
      createdByWorkspaceMemberId: 'member-a',
      updatedByWorkspaceMemberId: 'member-a',
      resourceHubResourceId: 'hub-123',
      syncState: 'local_only',
      version: 3,
      createdAt: now,
      updatedAt: now,
    });
    expect(bound).toMatchObject({
      resourceType: 'plugin',
      resourceId: 'plugin-a',
      workspaceId: 'ws-1',
      visibility: 'personal',
      resourceState: 'active',
      createdByWorkspaceMemberId: 'member-a',
      updatedByWorkspaceMemberId: 'member-a',
      resourceHubResourceId: 'hub-123',
      syncState: 'local_only',
      version: 3,
    });

    const read = getWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a');
    expect(read).toMatchObject({ resourceId: 'plugin-a', workspaceId: 'ws-1' });

    const readByResourceId = getWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a');
    expect(readByResourceId).toMatchObject({ resourceId: 'plugin-a', workspaceId: 'ws-1' });
  });

  // Mirrors `ensureWorkspaceProject`'s idempotency contract (db.ts doc
  // comment above it): a resource already bound is returned as-is rather
  // than bound a second time — the `(resource_type, resource_id)` primary
  // key physically enforces this, so a naive second INSERT would throw
  // instead of silently duplicating.
  it('is idempotent across repeated ensure calls, even naming a different workspace', () => {
    const db = seed();
    const first = ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {
      createdByWorkspaceMemberId: 'member-a',
    });
    const second = ensureWorkspaceResource(db, 'plugin', 'ws-2', 'plugin-a', {
      createdByWorkspaceMemberId: 'member-b',
    });
    expect(first?.workspaceId).toBe('ws-1');
    expect(second?.workspaceId).toBe('ws-1');
    expect(listWorkspaceResources(db, 'plugin', 'ws-1')).toHaveLength(1);
    expect(listWorkspaceResources(db, 'plugin', 'ws-2')).toHaveLength(0);
  });

  it('keeps two resource types with the same resource id independent', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'shared-id', { visibility: 'personal' });
    ensureWorkspaceResource(db, 'skill', 'ws-2', 'shared-id', { visibility: 'team' });
    expect(getWorkspaceResourceByResourceId(db, 'plugin', 'shared-id')).toMatchObject({ workspaceId: 'ws-1' });
    expect(getWorkspaceResourceByResourceId(db, 'skill', 'shared-id')).toMatchObject({ workspaceId: 'ws-2' });
  });

  it('updates the mutable fields without disturbing the binding key', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {
      visibility: 'personal',
      createdByWorkspaceMemberId: 'member-a',
    });
    const updated = updateWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {
      visibility: 'team',
      resourceState: 'frozen',
      updatedByWorkspaceMemberId: 'member-owner',
    });
    expect(updated).toMatchObject({
      visibility: 'team',
      resourceState: 'frozen',
      updatedByWorkspaceMemberId: 'member-owner',
      createdByWorkspaceMemberId: 'member-a',
    });
  });

  it('returns null updating a resource that has no binding row', () => {
    const db = seed();
    expect(updateWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-missing', { visibility: 'team' })).toBeNull();
  });

  it('lists only the resources bound to the requested workspace, most recently updated first', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', { updatedAt: 1_000 });
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-b', { updatedAt: 2_000 });
    ensureWorkspaceResource(db, 'plugin', 'ws-2', 'plugin-c', { updatedAt: 3_000 });
    const rows = listWorkspaceResources(db, 'plugin', 'ws-1');
    expect(rows.map((r) => r.resourceId)).toEqual(['plugin-b', 'plugin-a']);
  });

  it('lists each persisted live Team resource Workspace once for background reconciliation', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-b', 'plugin-a', {
      visibility: 'team',
      resourceState: 'active',
    });
    ensureWorkspaceResource(db, 'skill', 'ws-a', 'skill-a', {
      visibility: 'team',
      resourceState: 'active',
    });
    ensureWorkspaceResource(db, 'design_system', 'ws-a', 'system-a', {
      visibility: 'team',
      resourceState: 'deleted',
    });
    ensureWorkspaceResource(db, 'plugin', 'ws-personal', 'plugin-personal', {
      visibility: 'personal',
      resourceState: 'active',
    });

    expect(listTeamWorkspaceResourceWorkspaceIds(db)).toEqual(['ws-a', 'ws-b']);
  });

  it('aggregates the latest live task activity for each workspace', () => {
    const db = seed();
    insertProject(db, {
      id: 'project-a',
      name: 'Project A',
      createdAt: 100,
      updatedAt: 300,
    });
    ensureWorkspaceProject(db, {
      projectId: 'project-a',
      workspaceId: 'ws-a',
      createdAt: 100,
      updatedAt: 700,
    });
    insertProject(db, {
      id: 'project-b',
      name: 'Project B',
      createdAt: 100,
      updatedAt: 1_500,
    });
    ensureWorkspaceProject(db, {
      projectId: 'project-b',
      workspaceId: 'ws-a',
      createdAt: 100,
      updatedAt: 1_000,
    });
    insertProject(db, {
      id: 'project-c',
      name: 'Project C',
      createdAt: 100,
      updatedAt: 2_000,
    });
    ensureWorkspaceProject(db, {
      projectId: 'project-c',
      workspaceId: 'ws-b',
      createdAt: 100,
      updatedAt: 2_500,
    });
    insertProject(db, {
      id: 'deleted-project',
      name: 'Deleted project',
      createdAt: 100,
      updatedAt: 9_000,
    });
    ensureWorkspaceProject(db, {
      projectId: 'deleted-project',
      workspaceId: 'ws-deleted',
      resourceState: 'deleted',
      createdAt: 100,
      updatedAt: 10_000,
    });

    expect(listWorkspaceActivity(db)).toEqual(new Map([
      ['ws-a', 1_500],
      ['ws-b', 2_500],
    ]));
  });

  it('deletes a binding scoped to the workspace it names', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {});
    deleteWorkspaceResource(db, 'plugin', 'ws-other', 'plugin-a');
    expect(getWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a')).toBeDefined();
    deleteWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a');
    expect(getWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a')).toBeUndefined();
  });

  // Uninstall must call this regardless of which workspace the binding
  // actually lives in — see installer.ts's uninstallPlugin, which has no
  // caller-supplied workspaceId to scope a two-key delete with.
  it('deletes a binding by resource id alone, regardless of its bound workspace', () => {
    const db = seed();
    ensureWorkspaceResource(db, 'plugin', 'ws-1', 'plugin-a', {});
    deleteWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a');
    expect(getWorkspaceResourceByResourceId(db, 'plugin', 'plugin-a')).toBeUndefined();
  });
});
