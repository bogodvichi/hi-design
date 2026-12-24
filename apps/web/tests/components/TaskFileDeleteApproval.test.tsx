// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  const card = await screen.findByRole('group', { name: 'File deletion requested' });
  expect(card).toHaveClass('question-form');
  expect(card.querySelector('.question-form-body')).toHaveTextContent('source/old.html');
  expect(card).toHaveTextContent('The task is waiting for your decision about this file.');
  fireEvent.click(within(card).getByRole('button', { name: label }));
  expect(request).toHaveBeenLastCalledWith('/api/projects/task/conversations/chat/file-delete-approvals',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: 'approval-id', decision }) }));
  await waitFor(() => expect(screen.queryByText('source/old.html')).toBeNull());
  expect(onDeleted).toHaveBeenCalledTimes(refreshes);
});
