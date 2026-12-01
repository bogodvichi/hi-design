// @vitest-environment jsdom

// Acceptance regressions for the #5517 扩展 marketplace port:
//
//   #131 — a skill card carried `action: { kind: 'none' }`, so there was no
//          affordance anywhere in the app to actually run a skill from 扩展.
//   #109 — the daemon-side lockfile write is now serialized per-path
//          (apps/daemon/src/plugins/lockfile.ts), so distinct plugins can
//          install at the same time without racing; each card only tracks
//          its own pending state and no longer blocks its neighbors.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ExtensionsMarketplace } from '../../src/components/PluginsView';
import { I18nProvider } from '../../src/i18n';

const analyticsTrack = vi.hoisted(() => vi.fn());

vi.mock('../../src/analytics/provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/analytics/provider')>();
  return { ...actual, useAnalytics: () => ({ track: analyticsTrack }) };
});

// Spread the real module — see the note in ExtensionsMarketplace.team-scope.test.tsx.
vi.mock('../../src/collab/useWorkspaceContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collab/useWorkspaceContext')>()),
  useWorkspaceContext: () => ({ context: null, loading: false, refresh: vi.fn() }),
  useWorkspaceBilling: () => null,
}));

const USER_SKILL = {
  id: 'deck-polish',
  name: 'deck-polish',
  description: 'Tidy up a slide deck.',
  triggers: [],
  mode: 'prototype',
  surface: 'web',
  source: 'user',
  category: null,
  examplePrompt: 'Polish this deck',
};

const OFFICIAL_SKILL = { ...USER_SKILL, id: 'brand-kit', name: 'brand-kit', source: 'builtin' };

const MARKETPLACE = {
  id: 'official',
  url: 'https://example.com/marketplace.json',
  trust: 'official',
  manifest: {
    name: 'Official',
    plugins: [
      { name: 'alpha-plugin', version: '1.0.0', description: 'First plugin' },
      { name: 'beta-plugin', version: '1.0.0', description: 'Second plugin' },
    ],
  },
};

const IMPORT_URL = 'https://example.com/imported-plugin';
const SKILL_MARKDOWN = [
  '# Heading',
  '',
  '```md',
  '# code',
  '```',
  '',
  '## Child heading',
].join('\n');

const skills = [USER_SKILL, OFFICIAL_SKILL];
let installResolvers: Array<() => void>;
let skillDetailFailuresRemaining: number;
let skillDetailRequests: number;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** installPluginSource consumes an SSE stream, not a JSON body. */
function installSuccessStream(id: string): Response {
  const plugin = { id, title: id, version: '1.0.0', sourceKind: 'local', source: IMPORT_URL };
  const payload = `event: success\ndata: ${JSON.stringify({ kind: 'success', plugin })}\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

beforeEach(() => {
  installResolvers = [];
  skillDetailFailuresRemaining = 0;
  skillDetailRequests = 0;
  analyticsTrack.mockClear();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/skills') return jsonResponse({ skills });
    if (url.startsWith('/api/skills/')) {
      skillDetailRequests += 1;
      if (skillDetailFailuresRemaining > 0) {
        skillDetailFailuresRemaining -= 1;
        return jsonResponse({}, 503);
      }
      const id = decodeURIComponent(url.slice('/api/skills/'.length));
      const skill = skills.find((row) => row.id === id);
      return skill ? jsonResponse({ ...skill, body: SKILL_MARKDOWN }) : jsonResponse({}, 404);
    }
    if (url.startsWith('/api/plugins/install')) {
      return new Promise<Response>((resolve) => {
        installResolvers.push(() => resolve(installSuccessStream('alpha-plugin')));
      });
    }
    if (url.startsWith('/api/plugins')) return jsonResponse({ plugins: [] });
    if (url.startsWith('/api/marketplaces')) return jsonResponse({ marketplaces: [MARKETPLACE] });
    if (url.includes('/api/workspace/')) return jsonResponse({ ids: [], resources: [] });
    return jsonResponse({});
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderMarketplace(props: Partial<Parameters<typeof ExtensionsMarketplace>[0]> = {}) {
  return render(
    <I18nProvider initial="en">
      <ExtensionsMarketplace onUsePlugin={vi.fn()} {...props} />
    </I18nProvider>,
  );
}

/** Switches the catalog to 技能 / 个人的, where a user skill lives. */
async function showPersonalSkills(container: HTMLElement) {
  const modeButtons = container.querySelectorAll('.plugin-marketplace__switch button');
  fireEvent.click(modeButtons[modeButtons.length - 1]!);
  await waitFor(() => {
    const filters = container.querySelectorAll('.plugin-marketplace__filters button');
    expect(filters.length).toBeGreaterThan(0);
  });
  const filters = [...container.querySelectorAll('.plugin-marketplace__filters button')];
  const personal = filters.find((button) => /personal|mine|个人/i.test(button.textContent ?? ''));
  if (personal) fireEvent.click(personal);
}

describe('ExtensionsMarketplace card affordances', () => {
  it('#5517 — a skill card opens the demo-aligned full-page detail and returns to the same list', async () => {
    const { container } = renderMarketplace();
    await showPersonalSkills(container);

    const findSkillCard = async () => waitFor(() => {
      const found = container.querySelector('.plugin-marketplace__item--skill');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const card = await findSkillCard();
    expect(card.classList.contains('is-clickable')).toBe(true);
    const pathnameBeforeDetail = window.location.pathname;

    fireEvent.click(card);
    await waitFor(() => {
      expect(screen.getByTestId('skill-detail')).toBeTruthy();
    });
    expect(screen.queryByTestId('skill-details-modal')).toBeNull();
    expect(window.location.pathname).toBe(pathnameBeforeDetail);
    expect(screen.getByRole('heading', { level: 1, name: USER_SKILL.name })).toBeTruthy();
    expect(screen.getByText('provided by You')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Heading' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Child heading' })).toBeTruthy();
    expect(screen.getByText('# code').tagName).toBe('CODE');

    fireEvent.click(screen.getByTestId('skill-detail-back'));
    expect(screen.queryByTestId('skill-detail')).toBeNull();
    const cardAfterBack = await findSkillCard();
    await waitFor(() => expect(document.activeElement).toBe(cardAfterBack));
    expect(window.location.pathname).toBe(pathnameBeforeDetail);

    fireEvent.click(await findSkillCard());
    await waitFor(() => {
      expect(screen.getByTestId('skill-detail')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('skill-detail-close'));
    expect(screen.queryByTestId('skill-detail')).toBeNull();
    const cardAfterClose = await findSkillCard();
    await waitFor(() => expect(document.activeElement).toBe(cardAfterClose));
    expect(window.location.pathname).toBe(pathnameBeforeDetail);
  });

  it('#5517 — the full-page skill detail preserves retry after a load failure', async () => {
    skillDetailFailuresRemaining = 1;
    const { container } = renderMarketplace();
    await showPersonalSkills(container);

    const card = await waitFor(() => {
      const found = container.querySelector('.plugin-marketplace__item--skill');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    fireEvent.click(card);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load this skill’s SKILL.md.',
    );
    expect(skillDetailRequests).toBe(1);
    fireEvent.click(screen.getByTestId('skill-detail-retry'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'Heading' })).toBeTruthy();
    });
    expect(skillDetailRequests).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('#5517 — the full-page skill Use action runs the selected skill and returns to the list', async () => {
    const onUseSkill = vi.fn();
    const { container } = renderMarketplace({ onUseSkill });
    await showPersonalSkills(container);

    const card = await waitFor(() => {
      const found = container.querySelector('.plugin-marketplace__item--skill');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    fireEvent.click(card);
    await waitFor(() => {
      expect(screen.getByTestId('skill-detail')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('skill-detail-use'));
    expect(onUseSkill).toHaveBeenCalledTimes(1);
    expect(onUseSkill.mock.calls[0]![0]).toMatchObject({ id: USER_SKILL.id });
    expect(screen.queryByTestId('skill-detail')).toBeNull();
    expect(screen.queryByTestId('skill-details-modal')).toBeNull();
    expect(container.querySelector('.plugin-marketplace__item--skill')).toBeTruthy();
  });

  it('#131 — a skill card runs the skill instead of offering nothing', async () => {
    const onUseSkill = vi.fn();
    const { container } = renderMarketplace({ onUseSkill });
    await showPersonalSkills(container);

    const useButton = await waitFor(() =>
      screen.getByTestId(`plugins-card-use-skill-${USER_SKILL.id}`),
    );
    fireEvent.click(useButton);

    expect(onUseSkill).toHaveBeenCalledTimes(1);
    expect(onUseSkill.mock.calls[0]![0]).toMatchObject({ id: USER_SKILL.id });
  });

  it('#131 — running a skill from its row does not also open the detail modal', async () => {
    const onUseSkill = vi.fn();
    const { container } = renderMarketplace({ onUseSkill });
    await showPersonalSkills(container);

    const useButton = await waitFor(() =>
      screen.getByTestId(`plugins-card-use-skill-${USER_SKILL.id}`),
    );
    fireEvent.click(useButton);

    expect(onUseSkill).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('skill-details-modal')).toBeNull();
    expect(container).toBeTruthy();
  });

  it('#109 — installing one plugin does not block installing another', async () => {
    const { container } = renderMarketplace();
    await waitFor(() => {
      expect(container.querySelectorAll('.plugin-marketplace__item').length).toBe(2);
    });

    const installButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('.plugin-marketplace__row-action'),
    ];
    expect(installButtons.length).toBe(2);
    expect(installButtons.every((button) => !button.disabled)).toBe(true);

    fireEvent.click(installButtons[0]!);

    await waitFor(() => {
      const buttons = [
        ...container.querySelectorAll<HTMLButtonElement>('.plugin-marketplace__row-action'),
      ];
      // The card that was clicked is busy (own pending state)...
      expect(buttons[0]!.disabled).toBe(true);
      // ...but its neighbor is still live: two distinct plugins install
      // concurrently now that the daemon-side write is serialized, not raced.
      expect(buttons[1]!.disabled).toBe(false);
    });

    // Clicking the still-live second button starts its own install in parallel.
    fireEvent.click(
      container.querySelectorAll<HTMLButtonElement>('.plugin-marketplace__row-action')[1]!,
    );
    await waitFor(() => {
      const buttons = [
        ...container.querySelectorAll<HTMLButtonElement>('.plugin-marketplace__row-action'),
      ];
      expect(buttons.every((button) => button.disabled)).toBe(true);
    });

    installResolvers.forEach((resolve) => resolve());
  });
});
