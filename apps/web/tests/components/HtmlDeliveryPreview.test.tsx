// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HtmlDeliveryPreview } from '../../src/components/HtmlDeliveryPreview';
import { copyToClipboard } from '../../src/lib/copy-to-clipboard';

vi.mock('../../src/lib/copy-to-clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function preview(send?: (prompt: string) => Promise<boolean>, revision = '1') {
  return (
    <HtmlDeliveryPreview projectId="task" name="index.html" revision={revision} active
      viewerOnly={!send} actions={{ send, disabled: !send }}>
      <iframe title="real preview" />
    </HtmlDeliveryPreview>
  );
}

const moduleResult = { status: { 'index.html': false }, moduleHtml: { 'index.html': true } };

it('shows the reason, copies and sends the displayed instruction once, then restores the repaired page', async () => {
  let accept!: (value: boolean) => void;
  const send = vi.fn((_prompt: string) => new Promise<boolean>(resolve => { accept = resolve; }));
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(moduleResult))
    .mockResolvedValueOnce(Response.json({ status: { 'index.html': true } }));
  vi.stubGlobal('fetch', request);
  const { rerender } = render(preview(send));
  expect(screen.queryByTitle('real preview')).toBeNull();
  await screen.findByText(/index.html uses module scripts/);
  const text = screen.getByText(/Make “index.html”/).textContent;
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));
  await screen.findByText('Copied');
  expect(copyToClipboard).toHaveBeenCalledWith(text);
  const button = screen.getByRole('button', { name: 'Send to chat' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(text);
  await act(async () => accept(true));
  expect(screen.getByText('Sent to chat')).toBeTruthy();
  rerender(preview(send, '2'));
  await screen.findByTitle('real preview');
  expect(screen.queryByTestId('html-delivery-card')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('retries a failed check without diagnosing the file and keeps read-only access copy-only', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ status: { 'index.html': false }, missingAsset: { 'index.html': 'main.js' } })));
  render(preview());
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByTestId('html-delivery-card')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /retry/i }));
  await screen.findByText(/missing file, main.js/);
  expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send to chat' })).toBeNull();
});

it('handles unsafe asset paths and allows retry after a rejected send', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: { 'index.html': false } })));
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(preview(send));
  await screen.findByText(/uses resource paths/);
  fireEvent.click(screen.getByRole('button', { name: 'Send to chat' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry sending' }));
  await screen.findByText('Sent to chat');
  expect(send).toHaveBeenCalledTimes(2);
});
