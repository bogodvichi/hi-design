import { createHash } from 'node:crypto';
import { getSsoUser } from '../sso-user.js';
import { getSharedSpaceMemberId, getTeamMemberId } from '../ids.js';

/** Local acquisitions belong to the signed-in account, independently of project ownership. */
export function accountResourceScope(dataDir: string) {
  const username = getSsoUser(dataDir)?.username;
  if (!username) return null;
  const id = `account-${createHash('sha256').update(username.toLowerCase()).digest('hex').slice(0, 24)}`;
  return { workspaceId: id, workspaceMemberId: id,
    ownsLegacy: (workspaceId: string, memberId: unknown) => legacyInstallerMatches(username, workspaceId, memberId),
  };
}

/** Only a recorded installer/owner can recover a legacy workspace acquisition. */
export function accountOwnsLegacyResource(dataDir: string, workspaceId: string, memberId: unknown): boolean {
  const username = getSsoUser(dataDir)?.username;
  return Boolean(username && legacyInstallerMatches(username, workspaceId, memberId));
}

function legacyInstallerMatches(username: string, workspaceId: string, memberId: unknown): boolean {
  if (typeof memberId !== 'string' || !memberId) return false;
  return memberId === getSharedSpaceMemberId(username)
    || memberId === getTeamMemberId(workspaceId, username);
}
