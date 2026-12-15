// Targeted, request-free cover update for the card of the project that was
// edited in a conversation view.
//
// Saving an HTML artifact already produces the new cover digest on the client
// (captureCoverForEditedHtml -> updateRecentlyOpenedProjectCover). Nothing has
// to be re-fetched: the daemon row, the list requests and the folder previews
// all stay exactly as they are. This module just keeps a per-project digest
// override in memory and lets every mounted card surface read it while
// rendering. Only the edited project's cover URL changes, so the browser
// loads one new PNG and no other card re-requests anything.
//
// The override also survives unmount/remount of a surface (the map is module
// scoped), which matters because Home recents is a keep-alive surface while
// 个人所有 / 分享给我 / 团队 own independent list reads that may mount later.

import { useSyncExternalStore } from 'react';

export type LocalCoverSource = 'save' | 'local-read' | 'daemon';

const coverDigests = new Map<string, { digest: string | null; source: LocalCoverSource }>();
/** Per-project bump used to cache-bust local cover URLs without a digest. */
const coverVersions = new Map<string, number>();
const subscribers = new Set<() => void>();
let revision = 0;

/** Daemon events are newest proof; a pending client capture cannot replace them. */
const COVER_SOURCE_RANK = {
  save: 2,
  'local-read': 1,
  daemon: 3,
} as const;

/** Announce a freshly generated cover digest. No network, no list refresh. */
export function publishProjectCoverDigest(
  projectId: string,
  coverDigest: string | null,
  source: LocalCoverSource = 'save',
): void {
  if (!projectId) return;
  const current = coverDigests.get(projectId);
  if (COVER_SOURCE_RANK[source] < COVER_SOURCE_RANK[current?.source ?? 'local-read']) return;
  if (current?.digest === coverDigest && current.source === source) return;
  coverDigests.set(projectId, { digest: coverDigest, source });
  coverVersions.set(projectId, (coverVersions.get(projectId) ?? 0) + 1);
  revision += 1;
  for (const listener of subscribers) listener();
}

/** Once a newer catalog cover arrives, use it for team cards. */
export function acknowledgeTeamProjectCover(projectId: string): void {
  const current = coverDigests.get(projectId);
  if (current?.source !== 'save' && current?.source !== 'daemon') return;
  coverDigests.set(projectId, { ...current, source: 'local-read' });
  revision += 1;
  for (const listener of subscribers) listener();
}

function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

function getRevision(): number { return revision; }

/** Re-render the subscribed card surfaces whenever one cover changes. */
export function useProjectCoverRefresh(): void {
  useSyncExternalStore(subscribe, getRevision, getRevision);
}

/** Effective digest: the targeted override wins over the stale list row. */
export function projectCoverDigestFor(
  projectId: string,
  rowDigest: string | null | undefined,
): string | null {
  const override = coverDigests.get(projectId);
  return override ? override.digest : (rowDigest ?? null);
}

export function projectCoverVersionFor(projectId: string): number {
  return coverVersions.get(projectId) ?? 0;
}

/** Whether a save-time publish already supplied an authoritative digest. */
export function hasProjectCoverOverride(projectId: string): boolean {
  return coverDigests.has(projectId);
}

/** Local daemon cover URL, addressed by the effective digest. */
export function localProjectCoverUrl(
  projectId: string,
  rowDigest?: string | null,
): string {
  const digest = projectCoverDigestFor(projectId, rowDigest);
  const params = new URLSearchParams();
  if (digest) params.set('digest', digest);
  const version = projectCoverVersionFor(projectId);
  if (version > 0) params.set('v', String(version));
  const query = params.toString();
  return `/api/projects/${encodeURIComponent(projectId)}/cover${query ? `?${query}` : ''}`;
}

/** HDW catalog cover URL for team / shared-with-me cards. */
export function sharedProjectCoverUrl(
  projectId: string | null | undefined,
  rowDigest?: string | null,
): string | null {
  const digest = projectId
    ? projectCoverDigestFor(projectId, rowDigest)
    : (rowDigest ?? null);
  if (!digest) return null;
  return `/api/hdw/api/community/cover/${encodeURIComponent(digest)}`;
}

/**
 * Cover URL for one project card or folder-preview thumbnail.
 *
 * A digest produced by a local edit (or by the local project read) is the
 * daemon's SHA-256 of `.cover.png`. HDW assigns its own blob digest when the
 * cover is synced. An edited card reads the PNG just written by the local
 * daemon until the catalog supplies its updated cover. A digest read from
 * local storage or task details can be older than the catalog cover.
 */
export function projectCardCoverUrl(
  projectId: string | null | undefined,
  rowDigest: string | null | undefined,
  isPersonal: boolean,
): string | null {
  const local = projectId ? coverDigests.get(projectId) : undefined;
  if (projectId && (isPersonal || local?.source === 'save' || local?.source === 'daemon')) {
    return projectCoverDigestFor(projectId, rowDigest)
      ? localProjectCoverUrl(projectId, rowDigest)
      : null;
  }
  return sharedProjectCoverUrl(null, rowDigest);
}

/** Test-only: clear the in-memory overrides between cases. */
export function resetProjectCoverOverrides(): void {
  coverDigests.clear();
  coverVersions.clear();
  revision += 1;
}
