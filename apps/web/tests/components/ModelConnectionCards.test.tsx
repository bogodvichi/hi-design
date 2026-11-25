// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LANZ_OPENAI_BASE_URL } from '@open-design/contracts';
import { ModelConnectionCards } from '../../src/components/ModelConnectionCards';
import { ModelCatalogEditor } from '../../src/components/ModelCatalogEditor';
import { ModelConnectionForm } from '../../src/components/ModelConnectionForm';
vi.mock('../../src/media/aihubmix-image-models', () => ({
  useByokImageModelOptions: () => [{ id: 'image-a', label: 'Image A' }],
  useByokVideoModelOptions: () => [{ id: 'video-a', label: 'Video A' }],
  useByokSpeechModelOptions: () => [{ id: 'speech-a', label: 'Speech A' }],
}));
const fixture = vi.hoisted(() => ({
  save: vi.fn(),
  refresh: vi.fn(),
  connections: [
    {
      id: 'lanz',
      name: 'Lanz',
      protocol: 'openai',
      baseUrl: 'http://lanz.hikvision.com/v3/openai/model',
      model: 'original',
      requiresApiKey: true,
      apiKeyConfigured: true,
      availability: 'available',
    },
  ],
}));
vi.mock('../../src/i18n', () => {
  const t = (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key} (${values.count})`;
  return { useT: () => t };
});
vi.mock('../../src/state/model-connections', () => ({
  useModelConnections: () => fixture.connections,
  saveModelConnection: fixture.save,
  refreshModelConnections: fixture.refresh,
}));
beforeEach(() => { vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ extraction: null, connectionModels: {} }) })); });
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  fixture.save.mockReset();
  fixture.refresh.mockReset();
});
it('shows the saved provider count and prevents duplicate rechecks until results arrive', async () => {
  let finish!: () => void;
  fixture.refresh.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  render(<ModelConnectionCards />);
  expect(screen.getByText('modelConnections.hint')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'modelConnections.yourProviders (1)' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.add' }));
  expect(screen.getByRole('heading', { name: 'modelConnections.yourProviders (1)' })).toBeTruthy();
  const button = screen.getByRole('button', { name: 'modelConnections.recheck' }) as HTMLButtonElement;
  fireEvent.click(button);
  expect(fixture.refresh).toHaveBeenCalledWith({ forceCheck: true });
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe('modelConnections.rechecking');
  fireEvent.click(button);
  expect(fixture.refresh).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  expect(screen.getByRole('status').textContent).toBe('modelConnections.recheckComplete');
  expect(button.disabled).toBe(false);
});

it('allows retrying a failed provider recheck', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  render(<ModelConnectionCards />);
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.recheck' }));
  expect((await screen.findByRole('alert')).textContent).toBe('modelConnections.recheckFailed');
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.recheck' }));
  expect((await screen.findByRole('status')).textContent).toBe('modelConnections.recheckComplete');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('retains an existing secret when editing the model and collapses only after save completes', async () => {
  let finish!: () => void;
  fixture.save.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(fetch).mockImplementation(async (url) => new Response(JSON.stringify(
    String(url).endsWith('/lanz/key')
      ? { apiKey: 'fixture-saved-key' }
      : { extraction: null, connectionModels: {} },
  )));
  render(<ModelConnectionCards />);
  fireEvent.click(
    screen.getByRole('button', { name: 'modelConnections.configure' }),
  );
  const provider = screen.getByRole('combobox', { name: 'modelConnections.provider' });
  expect(provider).toHaveTextContent('Lanz');
  expect(provider.querySelector('img')).toHaveAttribute('src', '/agent-icons/lanz.png');
  expect(screen.queryByRole('combobox', { name: 'settings.protocolAria' })).toBeNull();
  const key = screen.getByLabelText('settings.apiKey');
  expect(key).toHaveAttribute('type', 'password');
  await vi.waitFor(() => expect(key).toHaveValue('fixture-saved-key'));
  expect(key).toHaveAttribute('type', 'password');
  fireEvent.click(screen.getByRole('button', { name: 'settings.show' }));
  expect(key).toHaveAttribute('type', 'text');
  expect(key).toHaveValue('fixture-saved-key');
  fireEvent.click(screen.getByRole('button', { name: 'settings.hide' }));
  expect(key).toHaveAttribute('type', 'password');
  expect(key).toHaveValue('fixture-saved-key');
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/lanz/key'))).toHaveLength(1);
  fireEvent.change(screen.getAllByLabelText('modelConnections.modelId')[0]!, { target: { value: 'replacement' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(screen.getAllByLabelText('modelConnections.modelId')[0]).toBeTruthy();
  expect(fixture.save.mock.calls[0]?.[1]).toMatchObject({
    id: 'lanz',
    model: 'replacement',
  });
  expect(fixture.save.mock.calls[0]?.[1]).not.toHaveProperty('apiKey');
  finish();
  await screen.findByRole('button', { name: 'modelConnections.configure' });
  // The editor disappears only after persistence resolves.
  await vi.waitFor(() =>
    expect(screen.queryAllByLabelText('modelConnections.modelId')[0] ?? null).toBeNull(),
  );
});

it('puts Custom provider last and supports a keyless custom endpoint', async () => {
  fixture.save.mockResolvedValue(undefined);
  render(<ModelConnectionCards />);
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.add' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'modelConnections.provider' }));
  const custom = screen.getByRole('option', { name: 'modelConnections.customProvider' });
  expect(screen.getAllByRole('option').at(-1)).toBe(custom);
  for (const option of [custom, screen.getByRole('option', { name: 'Atlas Cloud' })]) {
    expect(option.querySelector('img')).toHaveAttribute('src', '/model-icons/model-service.svg');
  }
  fireEvent.click(custom);
  const protocol = screen.getByRole('combobox', { name: 'settings.protocolAria' });
  expect(protocol).toHaveTextContent('OpenAI API');
  fireEvent.click(protocol);
  expect(screen.getByRole('option', { name: 'Azure OpenAI' }).querySelector('img')).toHaveAttribute('src', '/model-icons/azure.svg');
  fireEvent.keyDown(protocol, { key: 'Escape' });
  const requiresKey = screen.getByRole('switch', { name: 'modelConnections.requiresApiKey' });
  expect(requiresKey).toBeChecked();
  expect(protocol.closest('label')?.nextElementSibling).toContainElement(requiresKey);
  fireEvent.click(screen.getByText('modelConnections.requiresApiKey'));
  expect(requiresKey).toBeChecked();
  fireEvent.change(screen.getByLabelText('modelConnections.name'), { target: { value: 'Custom' } });
  fireEvent.change(screen.getByLabelText('settings.baseUrl'), { target: { value: 'http://127.0.0.1:9000/v1' } });
  fireEvent.click(requiresKey);
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.addModel' }));
  fireEvent.change(screen.getByLabelText('modelConnections.modelId'), { target: { value: 'local-model' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(fixture.save).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    baseUrl: 'http://127.0.0.1:9000/v1', protocol: 'openai', requiresApiKey: false, model: 'local-model',
  }));
});

it('reopens a saved custom connection using the Lanz preset URL as a custom provider', async () => {
  fixture.save.mockResolvedValue(undefined);
  fixture.connections.push({ ...fixture.connections[0]!, id: 'lanz-alt', name: 'Lanz-alt' });
  try {
    render(<ModelConnectionCards />);
    expect(screen.getByText('Lanz-alt').parentElement?.querySelector('img')).toHaveAttribute('src', '/model-icons/model-service.svg');
    fireEvent.click(screen.getAllByRole('button', { name: 'modelConnections.configure' })[1]!);
    expect(screen.getByRole('combobox', { name: 'modelConnections.provider' })).toHaveTextContent('modelConnections.customProvider');
    expect(screen.getByRole('combobox', { name: 'settings.protocolAria' })).toHaveTextContent('OpenAI API');
    expect(screen.getByRole('switch', { name: 'modelConnections.requiresApiKey' })).toBeChecked();
    expect(screen.getByLabelText('settings.baseUrl')).toHaveValue(LANZ_OPENAI_BASE_URL);
    expect(screen.queryByRole('link', { name: 'settings.apiKeyGetLink' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(fixture.save).toHaveBeenCalledWith('lanz-alt', expect.objectContaining({
      name: 'Lanz-alt', protocol: 'openai', baseUrl: LANZ_OPENAI_BASE_URL, requiresApiKey: true,
    }));
    expect(fixture.save.mock.calls[0]?.[1]).not.toHaveProperty('apiKey');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull());
  } finally {
    fixture.connections.pop();
  }
});

it('changes protocol-specific fields when switching provider presets and saves Azure deployment settings', async () => {
  fixture.save.mockResolvedValue(undefined);
  render(
    <ModelConnectionForm
      initial={{
        id: 'new',
        name: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: '',
      }}
      onClose={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByRole('combobox', { name: 'modelConnections.provider' }),
  );
  fireEvent.click(screen.getByRole('option', { name: 'Azure OpenAI' }));
  expect(
    screen.queryByRole('combobox', { name: 'inlineSwitcher.modelLabel' }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText('settings.baseUrl'), {
    target: { value: 'https://resource.openai.azure.com' },
  });
  fireEvent.change(screen.getByLabelText('settings.apiKey'), {
    target: { value: 'test-key' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.addModel' }));
  fireEvent.change(screen.getAllByLabelText('modelConnections.modelId').at(-1)!, {
    target: { value: 'deployment-one' },
  });
  fireEvent.change(screen.getByLabelText('settings.apiVersion'), {
    target: { value: '2024-10-21' },
  });
  expect(screen.getByRole('button', { name: 'modelConnections.defaultModel', pressed: true })).toBe(
    screen.getAllByRole('button', { name: 'modelConnections.defaultModel' }).at(-1),
  );
  const limits = screen.getAllByRole('button', { name: 'modelConnections.modelLimits' }).at(-1)!;
  const save = screen.getByRole('button', { name: 'common.save' });
  fireEvent.click(limits);
  expect(screen.getByLabelText('modelConnections.contextWindow')).toHaveAccessibleDescription('modelConnections.tokenCountHint');
  fireEvent.change(screen.getByLabelText('modelConnections.contextWindow'), {
    target: { value: '1M' },
  });
  fireEvent.change(screen.getByLabelText('modelConnections.maxOutputTokens'), {
    target: { value: '128G' },
  });
  expect(save).toBeDisabled();
  fireEvent.click(limits);
  fireEvent.click(limits);
  const output = screen.getByLabelText('modelConnections.maxOutputTokens');
  expect(output).toHaveValue('128G');
  expect(output).toHaveAttribute('aria-invalid', 'true');
  expect(output).toHaveAccessibleDescription('modelConnections.invalidTokenCount');
  fireEvent.change(output, { target: { value: '128K' } });
  const imageInput = screen.getByRole('combobox', { name: 'modelConnections.imageInput' });
  expect(imageInput).toHaveTextContent('modelConnections.imageInputAuto');
  fireEvent.click(imageInput);
  fireEvent.click(screen.getByRole('option', { name: 'modelConnections.imageInputEnabled' }));
  fireEvent.click(save);
  expect(fixture.save).toHaveBeenCalledWith(
    'new',
    expect.objectContaining({
      protocol: 'azure',
      model: 'deployment-one',
      apiVersion: '2024-10-21',
      models: expect.arrayContaining([expect.objectContaining({ id: 'deployment-one', contextWindow: 1_000_000, maxOutputTokens: 128_000, imageInput: true })]),
    }),
  );
});

it('preselects the first preset model and persists it without a separate selection click', () => {
  fixture.save.mockResolvedValue(undefined);
  render(
    <ModelConnectionForm
      initial={{
        id: 'new-openai',
        name: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'fixture-key',
        model: '',
      }}
      onClose={() => {}}
    />,
  );
  const firstId = (screen.getAllByLabelText('modelConnections.modelId')[0] as HTMLInputElement).value;
  expect(firstId).not.toBe('');
  expect(screen.getByRole('button', { name: 'modelConnections.defaultModel', pressed: true })).toBe(
    screen.getAllByRole('button', { name: 'modelConnections.defaultModel' })[0],
  );
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(fixture.save).toHaveBeenCalledWith('new-openai', expect.objectContaining({ model: firstId }));
});

it('refreshes a new preset from the public catalog without requiring an API key', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => new Response(JSON.stringify(
    String(input).endsWith('preset-models?provider=openai')
      ? { models: [{ id: 'latest-online-model', label: 'Latest online model' }] }
      : { extraction: null, connectionModels: {} },
  )));
  render(<ModelConnectionCards />);
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.add' }));
  await screen.findByDisplayValue('latest-online-model');
  expect(screen.queryByDisplayValue('gpt-6.2-sol')).toBeNull();
  expect(screen.getByRole('button', { name: 'modelConnections.defaultModel', pressed: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();
});

it('restores gateway media fields and retains independent defaults in the saved connection', () => {
  fixture.save.mockResolvedValue(undefined);
  render(
    <ModelConnectionForm
      initial={{
        id: 'gateway',
        name: 'AIHubMix',
        protocol: 'aihubmix',
        baseUrl: 'https://aihubmix.com/v1',
        model: 'chat-a',
        apiKey: 'test-key',
        byokVideoModel: 'video-a',
      }}
      onClose={() => {}}
    />,
  );
  expect(screen.queryByLabelText('settings.baseUrl')).toBeNull();
  expect(
    screen.getByRole('combobox', { name: 'settings.byokImageModel' }),
  ).toBeTruthy();
  expect(
    screen.getByRole('combobox', { name: 'settings.byokVideoModel' })
      .textContent,
  ).toContain('Video A');
  fireEvent.click(
    screen.getByRole('combobox', { name: 'settings.byokSpeechVoice' }),
  );
  fireEvent.click(screen.getByRole('option', { name: 'nova' }));
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(fixture.save).toHaveBeenCalledWith(
    'gateway',
    expect.objectContaining({
      byokVideoModel: 'video-a',
      byokSpeechVoice: 'nova',
    }),
  );
});

it('keeps failed edits open and shows a persistence error', async () => {
  fixture.save.mockRejectedValue(new Error('Cannot save connection'));
  render(<ModelConnectionCards />);
  fireEvent.click(
    screen.getByRole('button', { name: 'modelConnections.configure' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Cannot save connection',
  );
  expect(
    screen.getAllByLabelText('modelConnections.modelId')[0],
  ).toBeTruthy();
});

it('shows availability rather than credential configuration', () => {
  render(<ModelConnectionCards />);
  expect(screen.getByText('modelConnections.available')).toHaveAttribute(
    'data-availability',
    'available',
  );
  expect(screen.queryByText('modelConnections.configured')).toBeNull();
  expect(screen.getByText('modelConnections.available').querySelector('[aria-hidden="true"]')).toBeTruthy();
  expect(screen.getByText('Lanz').nextElementSibling).toBe(screen.getByText('modelConnections.available'));
});

it('pins Lanz above subsequently configured providers regardless of storage order', () => {
  const original = [...fixture.connections];
  fixture.connections.unshift({ ...original[0]!, id: 'other', name: 'Other' });
  try {
    const { container } = render(<ModelConnectionCards />);
    expect([...container.querySelectorAll('section strong')].map((node) => node.textContent))
      .toEqual(['Lanz', 'Other']);
  } finally {
    fixture.connections.splice(0, fixture.connections.length, ...original);
  }
});

it('cannot save an incomplete provider until a model and required credentials are entered', () => {
  fixture.save.mockResolvedValue(undefined);
  render(
    <ModelConnectionForm
      initial={{
        id: 'new',
        name: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: '',
        models: [],
      }}
      onClose={() => {}}
    />,
  );
  const save = screen.getByRole('button', { name: 'common.save' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('settings.apiKey'), {
    target: { value: 'test-key' },
  });
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'modelConnections.addModel' }));
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('modelConnections.modelId'), {
    target: { value: 'custom-model' },
  });
  expect(save).toBeEnabled();
  fireEvent.change(screen.getByLabelText('settings.apiKey'), {
    target: { value: '' },
  });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(fixture.save).not.toHaveBeenCalled();
});

it('drags a model row while preserving its token limits and the default selection', () => {
  const models = [{ id: 'a', label: 'A', maxOutputTokens: 8192 }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }];
  const change = vi.fn();
  render(<ModelCatalogEditor models={models} selectedModel="a" onChange={change} onReset={() => {}} fetching={false} canFetch={false} />);
  vi.stubGlobal('PointerEvent', MouseEvent);
  const handle = screen.getAllByLabelText('modelConnections.reorderModel')[0]!;
  const destination = screen.getAllByLabelText('modelConnections.modelId')[2]!.parentElement!.parentElement!;
  destination.getBoundingClientRect = () => ({ left: 0, right: 500, top: 100, bottom: 150 } as DOMRect);
  fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(handle, { clientX: 10, clientY: 120 });
  fireEvent.pointerUp(handle, { clientX: 10, clientY: 120 });
  expect(change).toHaveBeenCalledWith([models[1], models[2], models[0]], 'a');
});
