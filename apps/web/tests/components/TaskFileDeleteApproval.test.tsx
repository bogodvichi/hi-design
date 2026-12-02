// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskFileDeleteApproval } from '../../src/components/TaskFileDeleteApproval';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['Keep file', 'deny', 'denied', 0],
  ['Approve deletion', 'approve', 'deleted', 1],
] as const)('responds to the displayed file with %s', async (label, decision, outcome, refreshes) => {
  const request = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => init?.method === 'POST' ? { outcome } : {
      requests: [{ id: 'approval-id', file: 'source/old.html', expiresAt: Date.now() + 90_000 }],
    },
  }));
  vi.stubGlobal('fetch', request);
  const onDeleted = vi.fn();
  render(<TaskFileDeleteApproval projectId="task" conversationId="chat" onDeleted={onDeleted} />);
  expect(await screen.findByText('source/old.html')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: label }));
  expect(request).toHaveBeenLastCalledWith('/api/projects/task/conversations/chat/file-delete-approvals',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: 'approval-id', decision }) }));
  await waitFor(() => expect(screen.queryByText('source/old.html')).toBeNull());
  expect(onDeleted).toHaveBeenCalledTimes(refreshes);
});
