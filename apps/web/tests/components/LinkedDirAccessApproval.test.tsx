// @vitest-environment jsdom

// The card is the only place a write-access request is answered. It shows the
// exact directory, sends the user's answer to the daemon, and re-reads the
// pending list when the event stream says a new question appeared.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LinkedDirAccessApproval } from '../../src/components/LinkedDirAccessApproval';
import { I18nProvider } from '../../src/i18n';
import type { Locale } from '../../src/i18n/types';
import type { LinkedDirAccessRequest, Project } from '@open-design/contracts';

const PROJECT_ID = 'project-1';
const LIST_URL = `/api/projects/${PROJECT_ID}/linked-dir-access-requests`;

function makeRequest(overrides: Partial<LinkedDirAccessRequest> = {}): LinkedDirAccessRequest {
  return {
    requestId: 'request-1',
    projectId: PROJECT_ID,
    dir: '/Users/me/outside',
    canonicalDir: '/Users/me/outside',
    reason: null,
    source: 'agent',
    status: 'pending',
    requestedAt: 1,
    expiresAt: 2,
    ...overrides,
  };
}

function okResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
  };
}

function errorResponse(status: number, message: string) {
  return {
    ok: false,
    status,
    statusText: 'Error',
    json: async () => ({ error: { code: 'CONFLICT', message } }),
  };
}

const PROJECT = { id: PROJECT_ID, name: 'Project' } as Project;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  private readonly listeners = new Map<string, Set<(evt: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (evt: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close(): void {}

  emit(type: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent;
    for (const listener of this.listeners.get(type) ?? []) listener(event as unknown as Event);
  }
}

let pending: LinkedDirAccessRequest[];
let resolveResponse: () => { ok: boolean; status: number; statusText: string; json: () => Promise<unknown> };
let resolveCalls: Array<{ url: string; body: unknown }>;
let listCalls: number;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  FakeEventSource.instances = [];
  pending = [];
  resolveCalls = [];
  listCalls = 0;
  resolveResponse = () => okResponse({ request: makeRequest({ status: 'approved' }), project: PROJECT });
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === LIST_URL) {
      listCalls += 1;
      return okResponse({ requests: pending });
    }
    if (url.endsWith('/resolve') && init?.method === 'POST') {
      resolveCalls.push({ url, body: JSON.parse(String(init.body ?? '{}')) });
      return resolveResponse();
    }
    return okResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCard(onResolved = vi.fn()) {
  render(
    <I18nProvider initial={'en' as Locale}>
      <LinkedDirAccessApproval projectId={PROJECT_ID} onResolved={onResolved} />
    </I18nProvider>,
  );
  return { onResolved };
}

describe('LinkedDirAccessApproval', () => {
  it('renders nothing while no request is waiting', async () => {
    renderCard();
    await waitFor(() => expect(listCalls).toBe(1));
    expect(screen.queryByTestId('linked-dir-access-requests')).toBeNull();
  });

  it('shows the directory and the reason an agent gave, and approves it', async () => {
    pending = [makeRequest({ reason: 'fix the failing test' })];
    const { onResolved } = renderCard();

    const card = await screen.findByTestId('linked-dir-access-request');
    expect(card).toHaveTextContent('The agent asks to write in this folder');
    expect(card).toHaveTextContent('/Users/me/outside');
    expect(card).toHaveTextContent('Reason: fix the failing test');

    fireEvent.click(screen.getByTestId('linked-dir-access-approve'));

    await waitFor(() => {
      expect(resolveCalls).toEqual([
        { url: `${LIST_URL}/request-1/resolve`, body: { approve: true } },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('linked-dir-access-request')).toBeNull();
    });
    expect(onResolved).toHaveBeenCalledWith(PROJECT);
  });

  it('names a command line requester and denies without granting', async () => {
    pending = [makeRequest({ source: 'cli' })];
    renderCard();

    const card = await screen.findByTestId('linked-dir-access-request');
    expect(card).toHaveTextContent('A command line request asks to write in this folder');
    expect(card).not.toHaveTextContent('Reason:');

    fireEvent.click(screen.getByTestId('linked-dir-access-deny'));

    await waitFor(() => {
      expect(resolveCalls).toEqual([
        { url: `${LIST_URL}/request-1/resolve`, body: { approve: false } },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('linked-dir-access-request')).toBeNull();
    });
  });

  it('picks up a request that arrives over the event stream', async () => {
    renderCard();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(screen.queryByTestId('linked-dir-access-request')).toBeNull();

    pending = [makeRequest({ requestId: 'request-2', dir: '/Users/me/other' })];
    await act(async () => {
      FakeEventSource.instances[0]!.emit('linked-dir-access-request', {
        type: 'linked-dir-access-request',
        projectId: PROJECT_ID,
        requestId: 'request-2',
      });
    });

    const card = await screen.findByTestId('linked-dir-access-request');
    expect(card).toHaveTextContent('/Users/me/other');
    expect(listCalls).toBe(2);
  });

  it('ignores a signal for another project', async () => {
    renderCard();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    await act(async () => {
      FakeEventSource.instances[0]!.emit('linked-dir-access-request', {
        type: 'linked-dir-access-request',
        projectId: 'other-project',
        requestId: 'request-9',
      });
    });
    expect(listCalls).toBe(1);
  });

  it('keeps the question and reports a failure when the answer does not land', async () => {
    pending = [makeRequest()];
    resolveResponse = () => errorResponse(409, 'This request is no longer pending');
    renderCard();

    await screen.findByTestId('linked-dir-access-request');
    fireEvent.click(screen.getByTestId('linked-dir-access-approve'));

    const alert = await screen.findByTestId('linked-dir-access-failed');
    expect(alert).toHaveTextContent('Couldn\'t send your answer — try again');
    // The answer may have been lost, so the card stays and the list is re-read.
    expect(screen.getByTestId('linked-dir-access-request')).toBeTruthy();
    await waitFor(() => expect(listCalls).toBe(2));
  });
});
