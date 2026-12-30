// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UnifiedModelPicker } from '../../src/components/UnifiedModelPicker';
import { configWithDefaultCli, selectionForConfig } from '../../src/state/model-connections';
import type { AgentInfo } from '../../src/types';
import { DEFAULT_CONFIG } from '../../src/state/config';
vi.mock('../../src/i18n', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('../../src/components/Icon', () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));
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
  vi.restoreAllMocks();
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
it('renders the models-and-providers action as a default button with a sliders icon', () => {
  render(
    <UnifiedModelPicker
      config={{ ...DEFAULT_CONFIG, agentId: 'codex' }}
      agents={[{
        id: 'codex',
        name: 'Codex',
        bin: 'codex',
        available: true,
        models: [{ id: 'default', label: 'Default' }],
      }]}
      onChange={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'inlineSwitcher.modelDefault' }));
  const manage = screen.getByRole('button', { name: 'modelConnections.manage' });
  expect(manage).not.toHaveClass('primary');
  expect(manage.querySelector('[data-icon="sliders"]')).not.toBeNull();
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

it('fits composer menus to their parent, with search for custom models and an inline reasoning slider', () => {
  const parentRect = new DOMRect(120, 160, 260, 210);
  const fieldRect = new DOMRect(132, 210, 236, 36);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('inline-switcher__popover') ? parentRect : fieldRect;
  });
  const reasoningOptions = ['low', 'medium', 'high', 'xhigh'].map((id) => ({
    id,
    label: id,
  }));
  const onChange = vi.fn();
  const { container } = render(
    <UnifiedModelPicker
      config={{
        ...DEFAULT_CONFIG,
        executionSelection: { kind: 'cli', agentId: 'codex', model: 'default', reasoning: 'low' },
      }}
      agents={[{
        id: 'codex',
        name: 'Codex',
        bin: 'codex',
        available: true,
        models: [{ id: 'default', label: 'Default' }],
        reasoningOptions,
      }]}
      onChange={onChange}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /^inlineSwitcher\.modelDefault/ }));
  const openMenu = (name: string) => {
    fireEvent.click(screen.getByRole('combobox', { name }));
    expect(screen.getByRole('listbox').parentElement).toHaveStyle({
      left: '132px',
      top: '252px',
      width: '260px',
      minWidth: '0px',
    });
  };
  // The chip only reports the current tier; the slider lives in the popover.
  expect(screen.getByTestId('unified-model-picker-reasoning')).toHaveTextContent(
    'reasoningEffort.low',
  );
  const slider = screen.getByRole('slider', { name: 'inlineSwitcher.reasoningEffort' });
  expect(slider).toHaveValue('0');
  expect(slider).toHaveAttribute('aria-valuetext', 'reasoningEffort.low');
  expect(screen.getByTestId('unified-model-picker-reasoning-tier')).toHaveTextContent(
    'reasoningEffort.low',
  );
  // Every supported stop is drawn as a dot on the track.
  expect(container.querySelectorAll('[data-testid="reasoning-effort-control"] [data-stop]')).toHaveLength(4);
  const track = slider.parentElement as HTMLElement;
  fireEvent.pointerMove(track, { clientX: fieldRect.left + 20 });
  const lowDot = container.querySelector('[data-stop="low"]') as HTMLElement;
  const mediumDot = container.querySelector('[data-stop="medium"]') as HTMLElement;
  expect(lowDot.className).toContain('isHovered');
  expect(mediumDot.className).not.toContain('isHovered');
  fireEvent.pointerMove(track, { clientX: fieldRect.left + 100 });
  expect(mediumDot.className).toContain('isHovered');
  expect(lowDot.className).not.toContain('isHovered');
  fireEvent.change(slider, { target: { value: '2' } });
  expect(onChange).toHaveBeenLastCalledWith({ kind: 'cli', agentId: 'codex', model: 'default', reasoning: 'high' });
  openMenu('modelConnections.connection');
  fireEvent.keyDown(document, { key: 'Escape' });
  openMenu('inlineSwitcher.modelLabel');
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'private-cli-model' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledWith({ kind: 'cli', agentId: 'codex', model: 'private-cli-model', reasoning: 'low', serviceTier: undefined });
});

it('renders only the four canonical reasoning stops the CLI supports, defaulting to medium', () => {
  const onChange = vi.fn();
  const { container } = render(
    <UnifiedModelPicker
      config={{
        ...DEFAULT_CONFIG,
        executionSelection: { kind: 'cli', agentId: 'codex', model: 'default' },
      }}
      agents={[{
        id: 'codex',
        name: 'Codex',
        bin: 'codex',
        available: true,
        models: [{ id: 'default', label: 'Default' }],
        reasoningOptions: [
          { id: 'default', label: 'Default' },
          { id: 'off', label: 'Off' },
          { id: 'minimal', label: 'Minimal' },
          { id: 'medium', label: 'Medium' },
          { id: 'x-high', label: 'Extra high' },
          { id: 'max', label: 'Max' },
        ],
      }]}
      onChange={onChange}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /^inlineSwitcher\.modelDefault/ }));
  expect(screen.getByTestId('unified-model-picker-reasoning')).toHaveTextContent(
    'reasoningEffort.medium',
  );
  const slider = screen.getByRole('slider', { name: 'inlineSwitcher.reasoningEffort' });
  // minimal folds into low, max folds into xhigh: three stops, no off/default.
  expect(container.querySelectorAll('[data-testid="reasoning-effort-control"] [data-stop]')).toHaveLength(3);
  expect(slider).toHaveValue('1');
  expect(slider).toHaveAttribute('aria-valuetext', 'reasoningEffort.medium');
  expect(screen.getByTestId('unified-model-picker-reasoning-tier')).toHaveTextContent(
    'reasoningEffort.medium',
  );
  expect(slider).toHaveAttribute('max', '2');
  fireEvent.change(slider, { target: { value: '2' } });
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cli',
    agentId: 'codex',
    model: 'default',
    reasoning: 'x-high',
  });
});

it('keeps or downgrades the selected reasoning effort when switching models', () => {
  const onChange = vi.fn();
  const picker = (model: string, reasoning: string) => (
    <UnifiedModelPicker
      config={{
        ...DEFAULT_CONFIG,
        executionSelection: {
          kind: 'cli',
          agentId: 'codex',
          model,
          reasoning,
        },
      }}
      agents={[{
        id: 'codex',
        name: 'Codex',
        bin: 'codex',
        available: true,
        models: [
          {
            id: 'full',
            label: 'Full',
            reasoningOptions: [
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
              { id: 'high', label: 'High' },
              { id: 'xhigh', label: 'XHigh' },
            ],
          },
          {
            id: 'same',
            label: 'Same',
            reasoningOptions: [
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
              { id: 'high', label: 'High' },
            ],
          },
          {
            id: 'downgrade',
            label: 'Downgrade',
            reasoningOptions: [
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
            ],
          },
          {
            id: 'higher-only',
            label: 'Higher only',
            reasoningOptions: [{ id: 'high', label: 'High' }],
          },
        ],
      }]}
      onChange={onChange}
      onOpenSettings={() => {}}
    />
  );
  const selectModel = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Full/ }));
    fireEvent.click(screen.getByRole('combobox', {
      name: 'inlineSwitcher.modelLabel',
    }));
    fireEvent.click(screen.getByRole('option', { name: label }));
  };

  const { rerender } = render(picker('full', 'high'));
  selectModel('Same');
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cli',
    agentId: 'codex',
    model: 'same',
    reasoning: 'high',
    serviceTier: undefined,
  });

  rerender(picker('full', 'xhigh'));
  selectModel('Downgrade');
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cli',
    agentId: 'codex',
    model: 'downgrade',
    reasoning: 'medium',
    serviceTier: undefined,
  });

  rerender(picker('full', 'low'));
  selectModel('Higher only');
  expect(onChange).toHaveBeenLastCalledWith({
    kind: 'cli',
    agentId: 'codex',
    model: 'higher-only',
    reasoning: undefined,
    serviceTier: undefined,
  });
});

it('uses the detected CLI as the first-run selection after probing', () => {
  const agents: AgentInfo[] = [
    { id: 'codex', name: 'Codex', bin: 'codex', available: false },
    {
      id: 'claude',
      name: 'Claude',
      bin: 'claude',
      available: true,
      models: [{ id: 'sonnet', label: 'Sonnet', default: true }],
    },
    { id: 'gemini', name: 'Gemini', bin: 'gemini', available: true },
  ];
  const props = { agents, onChange: vi.fn(), onOpenSettings: vi.fn() };
  const { container, rerender } = render(
    <UnifiedModelPicker {...props} config={DEFAULT_CONFIG} agentsLoading />,
  );
  expect(screen.getByRole('button', { name: 'modelConnections.checking' })).toBeDisabled();
  expect(container.querySelector('.inline-switcher__chip-icon')).toBeNull();
  expect(container.querySelector('.inline-switcher__chip-divider')).toBeNull();
  expect(selectionForConfig(DEFAULT_CONFIG)).toBeUndefined();

  const config = configWithDefaultCli(DEFAULT_CONFIG, agents);
  expect(selectionForConfig(config)).toEqual({ kind: 'cli', agentId: 'claude', model: 'sonnet' });
  expect(configWithDefaultCli({ ...DEFAULT_CONFIG, agentId: 'codex' }, agents).agentId).toBe('claude');
  const savedConfig = { ...DEFAULT_CONFIG, executionSelection: { kind: 'cli' as const, agentId: 'codex' } };
  expect(configWithDefaultCli(savedConfig, agents)).toBe(savedConfig);
  rerender(<UnifiedModelPicker {...props} config={config} />);
  expect(container.querySelector('.inline-switcher__chip-icon')).not.toBeNull();
  expect(container.querySelector('.inline-switcher__chip-divider')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sonnet' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'modelConnections.connection' }));
  expect(screen.getByRole('option', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('option', { name: /unavailable/i })).toBeNull();
});

it('closes when focus moves into the preview iframe', () => {
  render(
    <UnifiedModelPicker
      config={{
        ...DEFAULT_CONFIG,
        executionSelection: { kind: 'cli', agentId: 'codex', model: 'default' },
      }}
      agents={[{
        id: 'codex',
        name: 'Codex',
        bin: 'codex',
        available: true,
        models: [{ id: 'default', label: 'Default' }],
      }]}
      onChange={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'inlineSwitcher.modelDefault' }));
  expect(screen.getByRole('combobox', { name: 'modelConnections.connection' })).toBeTruthy();

  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  Object.defineProperty(document, 'activeElement', {
    configurable: true,
    get: () => iframe,
  });
  try {
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
  } finally {
    delete (document as unknown as { activeElement?: Element }).activeElement;
    iframe.remove();
  }

  expect(screen.queryByRole('combobox', { name: 'modelConnections.connection' })).toBeNull();
});
