// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ModelConnectionCards } from '../../src/components/ModelConnectionCards';
const fixture = vi.hoisted(() => ({ save: vi.fn(), connections: [{ id: 'lanz', name: 'Lanz', protocol: 'openai', baseUrl: 'https://lanz.test/v1', model: 'original', requiresApiKey: true, apiKeyConfigured: true }] }));
vi.mock('../../src/i18n', () => { const t = (key: string) => key; return { useT: () => t }; });
vi.mock('../../src/state/model-connections', () => ({ useModelConnections: () => fixture.connections, saveModelConnection: fixture.save, refreshModelConnections: vi.fn() }));
afterEach(() => { cleanup(); fixture.save.mockReset(); });
it('retains an existing secret when editing the model and collapses only after save completes', async () => {
  let finish!: () => void;
  fixture.save.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  render(<ModelConnectionCards />);
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.configure' }));
  fireEvent.change(screen.getByLabelText('inlineSwitcher.modelLabel'), { target: { value: 'replacement' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(screen.getByLabelText('inlineSwitcher.modelLabel')).toBeTruthy();
  expect(fixture.save.mock.calls[0]?.[1]).toMatchObject({ id: 'lanz', model: 'replacement' });
  expect(fixture.save.mock.calls[0]?.[1]).not.toHaveProperty('apiKey');
  finish();
  await screen.findByRole('button', { name: 'modelConnections.configure' });
  // The editor disappears only after persistence resolves.
  await vi.waitFor(() => expect(screen.queryByLabelText('inlineSwitcher.modelLabel')).toBeNull());
});
