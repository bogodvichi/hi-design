// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UnifiedModelPicker } from '../../src/components/UnifiedModelPicker';
import { DEFAULT_CONFIG } from '../../src/state/config';
vi.mock('../../src/i18n', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('../../src/state/model-connections', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/state/model-connections')
  >()),
  useModelConnections: () => [
    {
      id: 'lanz',
      name: 'Lanz',
      protocol: 'openai',
      baseUrl: 'https://lanz.test',
      model: '',
      apiKeyConfigured: true,
      requiresApiKey: true,
    },
    {
      id: 'two',
      name: 'Second API',
      protocol: 'openai',
      baseUrl: 'https://two.test',
      model: 'two-model',
      availability: 'unavailable',
      apiKeyConfigured: true,
      requiresApiKey: true,
    },
  ],
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('uses the connection availability for its status dot even when credentials exist', () => {
  const { container } = render(
    <UnifiedModelPicker
      config={{
        ...DEFAULT_CONFIG,
        executionSelection: {
          kind: 'api',
          connectionId: 'two',
          model: 'two-model',
        },
      }}
      agents={[]}
      onChange={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  expect(
    container.querySelector('.inline-switcher__chip-conn'),
  ).toHaveAttribute('data-availability', 'unavailable');
  expect(
    container.querySelector('.inline-switcher__chip-conn'),
  ).toHaveAttribute('data-connected', 'false');
  expect(screen.getByRole('button', { name: 'two-model' })).toHaveTextContent(
    'two-model',
  );
});
it('can stage a provider without a default model and apply its model without changing another connection', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      json: async () => ({
        ok: true,
        models: [{ id: 'lanz-model', label: 'Lanz model' }],
      }),
    }),
  );
  const change = vi.fn();
  render(
    <UnifiedModelPicker
      config={{ ...DEFAULT_CONFIG, agentId: 'codex' }}
      agents={[
        {
          id: 'codex',
          name: 'Codex',
          bin: 'codex',
          available: true,
          models: [{ id: 'default', label: 'Default' }],
        },
      ]}
      onChange={change}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'inlineSwitcher.modelDefault' }),
  );
  fireEvent.click(
    screen.getByRole('combobox', { name: 'modelConnections.connection' }),
  );
  fireEvent.click(screen.getByRole('option', { name: 'Lanz' }));
  expect(change).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('modelConnections.customModel')).toBeNull();
  fireEvent.click(
    screen.getByRole('combobox', { name: 'inlineSwitcher.modelLabel' }),
  );
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'lanz-model' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(change).toHaveBeenCalledWith({
    kind: 'api',
    connectionId: 'lanz',
    model: 'lanz-model',
  });
});

it('accepts a custom CLI model and exposes per-conversation reasoning', () => {
  const onChange = vi.fn();
  render(<UnifiedModelPicker config={{ ...DEFAULT_CONFIG, executionSelection: { kind: 'cli', agentId: 'codex', model: 'default', reasoning: 'high' } }}
    agents={[{ id: 'codex', name: 'Codex', bin: 'codex', available: true, models: [{ id: 'default', label: 'Default' }], reasoningOptions: [{ id: 'high', label: 'High' }] }]}
    onChange={onChange} onOpenSettings={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'inlineSwitcher.modelDefault' }));
  expect(screen.getByRole('combobox', { name: 'settings.reasoningPicker' })).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'inlineSwitcher.modelLabel' }));
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'private-cli-model' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledWith({ kind: 'cli', agentId: 'codex', model: 'private-cli-model', reasoning: undefined, serviceTier: undefined });
});
