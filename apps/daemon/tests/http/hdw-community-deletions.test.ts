import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  readCoverDigests,
  readHdwCommunityDeletions,
  removeCoverDigest,
  removeHdwCommunityDeletion,
  writeCoverDigest,
  writeHdwCommunityDeletion,
} from '../../src/http/hdw.js';

describe('HDW community deletion local state', () => {
  let dataDir = '';

  afterEach(async () => {
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = '';
  });

  it('starts empty when the file is missing', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-empty-'));
    await expect(readHdwCommunityDeletions(dataDir)).toEqual({});
  });

  it('persists the unpublish snapshot with deletedAt, entry, and archiveDigest', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-soft-'));
    const entry = {
      name: 'alpha',
      version: '1.2.3',
      publisher: { id: 'alice' },
      dist: { integrity: `sha256-${'a'.repeat(64)}` },
    };
    expect(writeHdwCommunityDeletion(dataDir, 'alpha', '2026-09-19T00:00:00.000Z', {
      entry,
      archiveDigest: 'a'.repeat(64),
    })).toBe(true);

    const state = readHdwCommunityDeletions(dataDir);
    expect(state.alpha).toEqual({
      deletedAt: '2026-09-19T00:00:00.000Z',
      entry,
      archiveDigest: 'a'.repeat(64),
    });
    const raw = JSON.parse(
      await readFile(path.join(dataDir, 'hdw-community-deletions.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(raw).toMatchObject({
      alpha: {
        deletedAt: '2026-09-19T00:00:00.000Z',
        archiveDigest: 'a'.repeat(64),
      },
    });
  });

  it('normalizes legacy hardDeleted files by keeping valid fields and dropping marker-only entries', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-legacy-'));
    const legacyEntry = { name: 'alpha', publisher: { id: 'alice' } };
    await writeFile(
      path.join(dataDir, 'hdw-community-deletions.json'),
      JSON.stringify({
        alpha: {
          deletedAt: '2026-09-19T00:00:00.000Z',
          entry: legacyEntry,
          archiveDigest: 'a'.repeat(64),
          hardDeleted: true,
        },
        legacyOnly: { hardDeleted: true },
        beta: { deletedAt: '2026-09-20T00:00:00.000Z', hardDeleted: true },
        gamma: { entry: { name: 'gamma' }, hardDeleted: false },
        invalid: 'not-an-object',
      }),
      'utf8',
    );

    const state = readHdwCommunityDeletions(dataDir);
    expect(state.alpha).toEqual({
      deletedAt: '2026-09-19T00:00:00.000Z',
      entry: legacyEntry,
      archiveDigest: 'a'.repeat(64),
    });
    expect(state.alpha).not.toHaveProperty('hardDeleted');
    expect(state.legacyOnly).toBeUndefined();
    expect(state.beta).toEqual({ deletedAt: '2026-09-20T00:00:00.000Z' });
    expect(state.gamma).toEqual({ entry: { name: 'gamma' } });
    expect(state.invalid).toBeUndefined();
  });

  it('removes one snapshot while preserving sibling snapshots', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-remove-one-'));
    writeHdwCommunityDeletion(dataDir, 'alpha', '2026-09-19T00:00:00.000Z');
    writeHdwCommunityDeletion(dataDir, 'beta', '2026-09-20T00:00:00.000Z');

    expect(removeHdwCommunityDeletion(dataDir, 'alpha')).toBe(true);
    expect(readHdwCommunityDeletions(dataDir)).toEqual({
      beta: { deletedAt: '2026-09-20T00:00:00.000Z' },
    });
  });

  it('removing the final snapshot deletes the state file', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-remove-last-'));
    writeHdwCommunityDeletion(dataDir, 'alpha', '2026-09-19T00:00:00.000Z');

    expect(removeHdwCommunityDeletion(dataDir, 'alpha')).toBe(true);
    await expect(
      readFile(path.join(dataDir, 'hdw-community-deletions.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removing a missing snapshot is idempotent', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-deletions-remove-missing-'));
    writeHdwCommunityDeletion(dataDir, 'alpha', '2026-09-19T00:00:00.000Z');

    expect(removeHdwCommunityDeletion(dataDir, 'missing')).toBe(true);
    expect(readHdwCommunityDeletions(dataDir)).toEqual({
      alpha: { deletedAt: '2026-09-19T00:00:00.000Z' },
    });
  });

  it('removes one cover digest and deletes the file when the last digest is removed', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-hdw-cover-digest-'));
    writeCoverDigest(dataDir, 'alpha', 'a'.repeat(64));
    writeCoverDigest(dataDir, 'beta', 'b'.repeat(64));

    expect(removeCoverDigest(dataDir, 'alpha')).toBe(true);
    expect(readCoverDigests(dataDir)).toEqual({ beta: 'b'.repeat(64) });

    expect(removeCoverDigest(dataDir, 'beta')).toBe(true);
    expect(readCoverDigests(dataDir)).toEqual({});
    await expect(
      readFile(path.join(dataDir, 'hdw-cover-digests.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
