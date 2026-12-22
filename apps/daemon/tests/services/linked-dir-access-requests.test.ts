import { afterEach, describe, expect, it } from 'vitest';

import {
  MAX_LINKED_DIR_ACCESS_REASON_LENGTH,
  createLinkedDirAccessRequest,
  getLinkedDirAccessRequest,
  listPendingLinkedDirAccessRequests,
  normalizeLinkedDirAccessReason,
  requiresDirectoryWriteApproval,
  resetLinkedDirAccessRequestsForTests,
  resolveLinkedDirAccessRequest,
} from '../../src/services/linked-dir-access-requests.js';

// The store is a module-level singleton, so every case starts from empty.
afterEach(() => {
  resetLinkedDirAccessRequestsForTests();
});

const T0 = 1_700_000_000_000;

function ask(overrides: Partial<Parameters<typeof createLinkedDirAccessRequest>[0]> = {}) {
  return createLinkedDirAccessRequest({
    projectId: 'project-1',
    dir: '/outside/repo',
    canonicalDir: '/private/outside/repo',
    reason: null,
    source: 'agent',
    now: T0,
    ...overrides,
  });
}

describe('linked-dir access requests', () => {
  it('does not require a directory confirmation card on Windows', () => {
    expect(requiresDirectoryWriteApproval('win32')).toBe(false);
  });

  it('keeps directory confirmation cards on every other platform', () => {
    expect(requiresDirectoryWriteApproval('darwin')).toBe(true);
    expect(requiresDirectoryWriteApproval('linux')).toBe(true);
  });

  it('parks a pending request that expires after the decision window', () => {
    const { request, created } = ask({ reason: 'fix the failing test' });

    expect(created).toBe(true);
    expect(request.status).toBe('pending');
    expect(request.reason).toBe('fix the failing test');
    expect(request.source).toBe('agent');
    expect(request.canonicalDir).toBe('/private/outside/repo');
    expect(request.expiresAt).toBeGreaterThan(T0);

    expect(listPendingLinkedDirAccessRequests('project-1', T0)).toEqual([request]);
    expect(listPendingLinkedDirAccessRequests('project-1', request.expiresAt)).toEqual([]);
    expect(getLinkedDirAccessRequest('project-1', request.requestId, request.expiresAt)?.status)
      .toBe('expired');
  });

  it('joins a second requester to the same pending question', () => {
    const first = ask();
    const second = ask({ dir: '/outside/repo/', reason: 'another reason' });

    expect(second.created).toBe(false);
    expect(second.request.requestId).toBe(first.request.requestId);
    // The first question stands; the second reason does not rewrite it.
    expect(second.request.reason).toBeNull();
    expect(listPendingLinkedDirAccessRequests('project-1', T0)).toHaveLength(1);
  });

  it('keeps questions separate per project and per directory', () => {
    const base = ask();
    const otherProject = ask({ projectId: 'project-2' });
    const otherDir = ask({ canonicalDir: '/private/outside/other' });

    const ids = new Set([
      base.request.requestId,
      otherProject.request.requestId,
      otherDir.request.requestId,
    ]);
    expect(ids.size).toBe(3);
    expect(listPendingLinkedDirAccessRequests('project-1', T0)).toHaveLength(2);
    expect(listPendingLinkedDirAccessRequests('project-2', T0)).toHaveLength(1);
    expect(getLinkedDirAccessRequest('project-2', base.request.requestId, T0)).toBeNull();
  });

  it('keeps separate continuations when two conversations request the same directory', () => {
    const first = ask({ conversationId: 'conversation-1' });
    const repeated = ask({ conversationId: 'conversation-1' });
    const second = ask({ conversationId: 'conversation-2' });

    expect(repeated.request).toEqual(first.request);
    expect(second.request.requestId).not.toBe(first.request.requestId);
    expect(second.request.conversationId).toBe('conversation-2');
  });

  it('keeps a new user action independent of a pending request in the same conversation', () => {
    const first = ask({ conversationId: 'conversation', turnId: 'turn-a' });
    const second = ask({ conversationId: 'conversation', turnId: 'turn-b' });
    expect(second.request.requestId).not.toBe(first.request.requestId);
    expect(ask({ conversationId: 'conversation', turnId: 'turn-b' }).request).toEqual(second.request);
  });

  it('resolves a pending request exactly once', () => {
    const { request } = ask();

    const approved = resolveLinkedDirAccessRequest(
      'project-1',
      request.requestId,
      'approved',
      T0 + 1,
    );
    expect(approved?.status).toBe('approved');
    expect(approved?.resolvedAt).toBe(T0 + 1);
    expect(listPendingLinkedDirAccessRequests('project-1', T0 + 1)).toEqual([]);

    expect(resolveLinkedDirAccessRequest('project-1', request.requestId, 'denied', T0 + 2))
      .toBeNull();
    expect(resolveLinkedDirAccessRequest('project-1', 'no-such-request', 'denied', T0 + 2))
      .toBeNull();
    expect(resolveLinkedDirAccessRequest('project-2', request.requestId, 'denied', T0 + 2))
      .toBeNull();
    expect(getLinkedDirAccessRequest('project-1', request.requestId, T0 + 2)?.status)
      .toBe('approved');
  });

  it('does not resolve a request whose window already closed', () => {
    const { request } = ask();

    expect(resolveLinkedDirAccessRequest(
      'project-1',
      request.requestId,
      'approved',
      request.expiresAt,
    )).toBeNull();
    expect(getLinkedDirAccessRequest('project-1', request.requestId, request.expiresAt)?.status)
      .toBe('expired');
  });

  it('normalizes the reason the requester gave', () => {
    expect(normalizeLinkedDirAccessReason(undefined)).toBeNull();
    expect(normalizeLinkedDirAccessReason('   ')).toBeNull();
    expect(normalizeLinkedDirAccessReason(42)).toBeNull();
    expect(normalizeLinkedDirAccessReason('  needs to patch the config  '))
      .toBe('needs to patch the config');
    expect(normalizeLinkedDirAccessReason('x'.repeat(MAX_LINKED_DIR_ACCESS_REASON_LENGTH + 50)))
      .toHaveLength(MAX_LINKED_DIR_ACCESS_REASON_LENGTH);
  });
});
