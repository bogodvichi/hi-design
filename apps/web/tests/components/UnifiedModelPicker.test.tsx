// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UnifiedModelPicker } from '../../src/components/UnifiedModelPicker';
import { DEFAULT_CONFIG } from '../../src/state/config';
vi.mock('../../src/i18n', () => { const t = (key: string) => key; return { useT: () => t }; });
vi.mock('../../src/state/model-connections', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/state/model-connections')>(),
  useModelConnections: () => [{ id: 'lanz', name: 'Lanz', protocol: 'openai', baseUrl: 'https://lanz.test', model: '', apiKeyConfigured: true, requiresApiKey: true }, { id: 'two', name: 'Second API', protocol: 'openai', baseUrl: 'https://two.test', model: 'two-model', apiKeyConfigured: true, requiresApiKey: true }],
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('can stage a provider without a default model and apply its model without changing another connection', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ ok: true, models: [{ id: 'lanz-model', label: 'Lanz model' }] }) }));
  const change = vi.fn();
  render(<UnifiedModelPicker config={{ ...DEFAULT_CONFIG, agentId: 'codex' }} agents={[{ id: 'codex', name: 'Codex', bin: 'codex', available: true, models: [{ id: 'default', label: 'Default' }] }]} onChange={change} onOpenSettings={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Codex/ }));
  fireEvent.change(screen.getByLabelText('modelConnections.connection'), { target: { value: 'api:lanz' } });
  expect(change).not.toHaveBeenCalled();
  const input = screen.getByLabelText('modelConnections.customModel');
  fireEvent.change(input, { target: { value: 'lanz-model' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(change).toHaveBeenCalledWith({ kind: 'api', connectionId: 'lanz', model: 'lanz-model' });
});
