// @vitest-environment jsdom

import { $getRoot } from 'lexical';

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef, useLayoutEffect, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const trackChatPanelClickMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/analytics/events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/analytics/events')>();
  return {
    ...actual,
    trackChatPanelClick: trackChatPanelClickMock,
  };
});

import { ChatComposer, STAGE_ATTACHMENT_EVENT, type ChatComposerHandle } from '../../src/components/ChatComposer';
import { I18nProvider } from '../../src/i18n';
import { queueLibraryAttachments } from '../../src/components/workspace-library-handoff';
import { CollabProvider, useProjectCollabContext } from '../../src/collab/collab-context';
import type { Locale } from '../../src/i18n/types';
import type { AppliedPluginSnapshot, ProjectMetadata, WorkspaceCollabContext } from '@open-design/contracts';
import { getComposerEditor, composerText, pressEnter, typeAndSettle, typeInComposer } from '../helpers/lexical-composer';

const COMMUNITY_PLUGIN = {
  id: 'community-deck',
  title: 'Community Deck',
  version: '1.0.0',
  trust: 'restricted' as const,
  sourceKind: 'bundled' as const,
  source: 'bundled/community-deck',
  capabilitiesGranted: [],
  manifest: {
    name: 'community-deck',
    title: 'Community Deck',
    description: 'Official deck starter',
    od: { kind: 'skill' },
  },
  fsPath: '/plugins/community-deck',
  installedAt: 0,
  updatedAt: 0,
};

const USER_PLUGIN = {
  ...COMMUNITY_PLUGIN,
  id: 'my-export',
  title: 'My Export',
  sourceKind: 'local' as const,
  source: '/plugins/my-export',
  manifest: {
    ...COMMUNITY_PLUGIN.manifest,
    name: 'my-export',
    title: 'My Export',
    description: 'Private export workflow',
  },
};

const SKILL = {
  id: 'deck-builder',
  name: 'Deck Builder',
  description: 'Build a polished slide deck.',
  triggers: ['deck'],
  mode: 'deck' as const,
  previewType: 'html',
  designSystemRequired: false,
  defaultFor: [],
  upstream: null,
  hasBody: true,
  examplePrompt: 'Make a deck',
  aggregatesExamples: false,
};

function makeSkill(overrides: Partial<typeof SKILL>): typeof SKILL {
  return {
    ...SKILL,
    id: overrides.id ?? SKILL.id,
    name: overrides.name ?? SKILL.name,
    description: overrides.description ?? SKILL.description,
    triggers: overrides.triggers ?? SKILL.triggers,
    mode: overrides.mode ?? SKILL.mode,
    previewType: overrides.previewType ?? SKILL.previewType,
    designSystemRequired: overrides.designSystemRequired ?? SKILL.designSystemRequired,
    defaultFor: overrides.defaultFor ?? SKILL.defaultFor,
    upstream: overrides.upstream ?? SKILL.upstream,
    hasBody: overrides.hasBody ?? SKILL.hasBody,
    examplePrompt: overrides.examplePrompt ?? SKILL.examplePrompt,
    aggregatesExamples: overrides.aggregatesExamples ?? SKILL.aggregatesExamples,
  };
}

const MCP_SERVER = {
  id: 'slack',
  label: 'Slack MCP',
  transport: 'stdio' as const,
  enabled: true,
  command: 'slack-mcp',
};

const APPLY_RESULT = {
  ok: true,
  query: 'Run plugin.',
  contextItems: [],
  inputs: [],
  assets: [],
  mcpServers: [],
  trust: 'restricted',
  capabilitiesGranted: ['prompt:inject'],
  capabilitiesRequired: ['prompt:inject'],
  appliedPlugin: {
    snapshotId: 'snap-1',
    pluginId: USER_PLUGIN.id,
    pluginVersion: '1.0.0',
    manifestSourceDigest: 'a'.repeat(64),
    inputs: {},
    resolvedContext: { items: [] },
    capabilitiesGranted: ['prompt:inject'],
    capabilitiesRequired: ['prompt:inject'],
    assetsStaged: [],
    taskKind: 'new-generation',
    appliedAt: 0,
    connectorsRequired: [],
    connectorsResolved: [],
    mcpServers: [],
    status: 'fresh',
  },
  projectMetadata: {},
};

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
let plugins = [COMMUNITY_PLUGIN, USER_PLUGIN];
let skills = [SKILL];
let servers = [MCP_SERVER];
let openFolderPaths: string[];
let deferNextProjectPatch = false;
let rejectNextProjectPatch = false;
let resolveDeferredProjectPatch: (() => void) | null = null;
let referenceProjects: Array<{
  id: string;
  name: string;
  skillId: null;
  designSystemId: null;
  createdAt: number;
  updatedAt: number;
  metadata: { kind: 'prototype' };
}>;
let referenceProjectDetails: Record<string, { project: (typeof referenceProjects)[number]; resolvedDir: string | null }>;

function composerElement(
  overrides: Partial<ComponentProps<typeof ChatComposer>> = {},
) {
  return (
    <ChatComposer
      projectId="project-1"
      projectFiles={[]}
      streaming={false}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      onOpenMcpSettings={vi.fn()}
      skills={skills}
      {...overrides}
    />
  );
}

function renderComposer(
  overrides: Partial<ComponentProps<typeof ChatComposer>> = {},
  options: { locale?: Locale } = {},
) {
  const tree = composerElement(overrides);

  return options.locale
    ? render(<I18nProvider initial={options.locale}>{tree}</I18nProvider>)
    : render(tree);
}

function ScopedComposer({
  workspaceType, isDefaultTeam, onSend, workspaceContextLoading = false, inputDisabled = false, writerAuthority = 'allowed',
}: {
  workspaceType: WorkspaceCollabContext['workspaceType'];
  isDefaultTeam?: boolean;
  onSend?: ComponentProps<typeof ChatComposer>['onSend'];
  workspaceContextLoading?: boolean;
  inputDisabled?: boolean;
  writerAuthority?: ReturnType<typeof useProjectCollabContext>['writerAuthority'];
}) {
  const collab = useProjectCollabContext();
  const workspaceContext = {
    workspaceId: 'workspace-1', workspaceMemberId: 'member-1', workspaceType, isDefaultTeam,
    role: 'owner', memberStatus: 'active', lifecycleState: 'active',
    permissions: { canShareProjects: true, canWriteSyncedFiles: true },
  } as WorkspaceCollabContext;
  return (
    <CollabProvider value={{ ...collab, workspaceContext, workspaceContextLoading, writerAuthority }}>
      {composerElement({ inputDisabled, ...(onSend ? { onSend } : {}) })}
    </CollabProvider>
  );
}

// Flush the composer's lazy mount fetches (MCP servers, installed plugins,
// connectors) so the @-picker lists are populated before we drive the editor.
async function flushMounts() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function projectPatchBodies(): Array<{ metadata?: { linkedDirs?: string[] } }> {
  return fetchMock.mock.calls
    .filter(([url, init]) => url === '/api/projects/project-1' && init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init?.body ?? '{}')));
}

// The contenteditable serializes newlines as `<br>`, which jsdom's
// `.textContent` drops — so use the Lexical-aware `composerText()` helper for
// every editor-text assertion (it walks the tree and emits real `\n`s).

beforeEach(() => {
  trackChatPanelClickMock.mockClear();
  plugins = [COMMUNITY_PLUGIN, USER_PLUGIN];
  skills = [SKILL];
  servers = [MCP_SERVER];
  openFolderPaths = ['/Users/me/reference-dir'];
  deferNextProjectPatch = false;
  rejectNextProjectPatch = false;
  resolveDeferredProjectPatch = null;
  referenceProjects = [];
  referenceProjectDetails = {};
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/mcp/servers') {
      return new Response(JSON.stringify({ servers, templates: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/plugins') {
      return new Response(JSON.stringify({ plugins }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (
      url.includes('/api/plugins/')
      && (url.endsWith('/apply') || url.endsWith('/apply-local'))
    ) {
      return new Response(JSON.stringify(APPLY_RESULT), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/skills') {
      return new Response(JSON.stringify({ skills }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/projects') {
      return new Response(JSON.stringify({ projects: referenceProjects }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/dialog/open-folder' && init?.method === 'POST') {
      return new Response(
        JSON.stringify({ path: openFolderPaths.shift() ?? '/Users/me/reference-dir' }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    if (url.startsWith('/api/skills/')) {
      const id = decodeURIComponent(url.split('/').pop() ?? '');
      const skill = skills.find((candidate) => candidate.id === id) ?? makeSkill({ id, name: id });
      return new Response(JSON.stringify({ ...skill, body: `skill body for ${id}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/projects/project-1' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body ?? '{}')) as { metadata?: unknown };
      if (rejectNextProjectPatch) {
        rejectNextProjectPatch = false;
        return new Response(JSON.stringify({
          error: { message: 'directory does not exist or is not accessible' },
        }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (deferNextProjectPatch) {
        deferNextProjectPatch = false;
        await new Promise<void>((resolve) => {
          resolveDeferredProjectPatch = resolve;
        });
        resolveDeferredProjectPatch = null;
      }
      return new Response(JSON.stringify({
        project: {
          id: 'project-1',
          name: 'Project',
          skillId: SKILL.id,
          designSystemId: null,
          createdAt: 1,
          updatedAt: 1,
          metadata: body.metadata ?? { kind: 'prototype' },
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const projectDetailMatch = /^\/api\/projects\/([^/?]+)(?:\?.*)?$/.exec(url);
    if (projectDetailMatch && init?.method !== 'PATCH') {
      const projectId = decodeURIComponent(projectDetailMatch[1]!);
      const detail = referenceProjectDetails[projectId] ?? null;
      return new Response(JSON.stringify(detail ?? {}), {
        status: detail ? 200 : 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    // Any other lazy mount fetch (e.g. /api/connectors) returns an empty-OK
    // body. flushMounts() awaits these, so throwing here would surface as an
    // unhandled rejection during the await; an empty payload keeps the picker
    // lists empty without breaking the render.
    return new Response('[]', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('ChatComposer context pickers', () => {
  it.each([
    { workspaceType: 'personal' },
    { workspaceType: 'team', isDefaultTeam: true },
  ] as const)('keeps local attachment and hides project materials in personal conversations (%j)', async (workspace) => {
    render(<ScopedComposer {...workspace} />);
    await flushMounts();
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    expect(screen.getByRole('menuitem', { name: 'Attach local files' })).toBeInTheDocument();
    expect(screen.queryByTestId('composer-plus-library')).toBeNull();
  });

  it.each([
    { workspaceContextLoading: true },
    { inputDisabled: true, writerAuthority: 'pending' as const },
  ])('shows project materials in the first menu render while authority settles (%j)', async (pending) => {
    const view = render(<ScopedComposer workspaceType="team" {...pending} />);
    await flushMounts();
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    const entry = screen.getByRole('menuitem', { name: 'Attach project materials' });
    expect(entry).toBeDisabled();
    fireEvent.click(entry);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/library?'))).toBe(false);

    view.rerender(<ScopedComposer workspaceType="team" />);
    expect(screen.getByRole('menuitem', { name: 'Attach project materials' })).toBe(entry);
    expect(entry).toBeEnabled();
  });

  it('omits project materials when write access is denied', async () => {
    render(<ScopedComposer workspaceType="team" inputDisabled writerAuthority="denied" />);
    await flushMounts();
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    expect(screen.queryByRole('menuitem', { name: 'Attach project materials' })).toBeNull();
  });

  it('attaches files from the current project library and retries only unsuccessful selections', async () => {
    const baseFetch = fetchMock.getMockImplementation()!;
    const libraryUrl = '/api/hdw/api/workspaces/workspace-1/library?q=';
    const referenceUrl = '/api/projects/project-1/library-references';
    const first = { materialId: 'brief', path: 'Brief.md', name: 'Brief.md' };
    const second = { materialId: 'photo', path: 'Photo.png', name: 'Photo.png' };
    const onSend = vi.fn();
    const requests: string[][] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === libraryUrl) return Response.json({ items: [
        { id: 'folder', name: 'Research', kind: 'folder', parentId: null, updatedAt: 1 },
        { id: 'brief', name: first.name, parentId: 'reviews', kind: 'document', size: 12, updatedAt: 2, permissions: { reference: true } },
        { id: 'photo', name: second.name, parentId: null, kind: 'image', size: 24, updatedAt: 3, permissions: { reference: true } },
        { id: 'reviews', name: 'Reviews', kind: 'folder', parentId: 'folder', updatedAt: 1 },
        { id: 'revision', name: 'Revision.md', parentId: null, kind: 'document', pinned: true, updatedAt: 1, permissions: { reference: true } },
        { id: 'link', name: 'Link', kind: 'website', url: 'https://example.invalid', permissions: { reference: true } },
        { id: 'restricted', name: 'Restricted.md', kind: 'document', permissions: { reference: false } },
      ] });
      if (url === referenceUrl) {
        expect(init?.method).toBe('POST');
        const body = JSON.parse(String(init?.body));
        expect(body.workspaceId).toBe('workspace-1');
        requests.push(body.itemIds);
        return Response.json(requests.length === 1 ? {
          references: [first], results: [{ id: 'brief', ok: true }, { id: 'photo', ok: false }],
        } : { references: [second], results: [{ id: 'photo', ok: true }] });
      }
      return baseFetch(url, init);
    });

    render(<ScopedComposer workspaceType="team" onSend={onSend} />);
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Attach project materials' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Attach project materials' }));
    const briefName = 'Research / Reviews / Brief.md';
    await dialog.findByRole('checkbox', { name: briefName });
    expect(dialog.getAllByRole('checkbox').map(input => input.getAttribute('aria-label'))).toEqual([
      'Revision.md', briefName, 'Photo.png',
    ]);
    const research = dialog.getByRole('button', { name: 'Collapse Research' });
    const reviews = within(research.closest('li')!);
    expect(reviews.getByRole('button', { name: 'Collapse Reviews' }).closest('li')).toContainElement(
      reviews.getByRole('checkbox', { name: briefName }),
    );

    fireEvent.click(research);
    expect(dialog.queryByRole('checkbox', { name: briefName })).toBeNull();
    const search = dialog.getByRole('searchbox', { name: 'Search materials' });
    fireEvent.change(search, { target: { value: 'Brief' } });
    expect(dialog.getByRole('button', { name: 'Collapse Research' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Collapse Reviews' })).toBeInTheDocument();
    expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(search, { target: { value: '' } });

    const brief = dialog.getByRole('checkbox', { name: briefName });
    const photo = dialog.getByRole('checkbox', { name: 'Photo.png' });
    fireEvent.click(brief);
    fireEvent.click(photo);
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Photo.png');
    expect(brief).not.toBeChecked();
    expect(photo).toBeChecked();
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requests).toEqual([['brief', 'photo'], ['photo']]);
    expect(fetchMock).toHaveBeenCalledWith(referenceUrl, expect.objectContaining({
      headers: expect.objectContaining({
        'x-od-workspace-id': 'workspace-1',
        'x-od-workspace-member-id': 'member-1',
      }),
    }));
    const staged = within(screen.getByTestId('staged-outside-contexts'));
    expect(staged.getByLabelText('Remove Brief.md')).toBeInTheDocument();
    expect(staged.getByLabelText('Remove Photo.png')).toBeInTheDocument();
    await typeAndSettle('Use these materials');
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(onSend.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ path: first.path, kind: 'file' }),
      expect.objectContaining({ path: second.path, kind: 'image' }),
    ]);
  });

  it('keeps a removed library file excluded across sends and remounts until manually reopened', async () => {
    const onSend = vi.fn();
    const attachment = { path: 'Dismissed.md', name: 'Dismissed.md', kind: 'file' as const, size: 12 };
    const props = {
      draftStorageKey: 'od:chat-composer:draft:project-1:dismiss-library', onSend,
      activeWorkspaceContext: { id: 'file:Dismissed.md', kind: 'file' as const, label: 'Dismissed.md', path: 'Dismissed.md' },
    };
    queueLibraryAttachments('project-1', 'dismiss-library', [attachment]);
    let view = renderComposer(props);
    fireEvent.click(await screen.findByLabelText('Remove Dismissed.md'));
    expect(screen.queryByTestId('composer-active-file')).toBeNull();
    await typeAndSettle('Hello');
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[1]).toEqual([]);
    expect(onSend.mock.calls[0]?.[3]?.context?.currentFile).toBeUndefined();
    view.unmount();
    view = renderComposer(props);
    expect(screen.queryByTestId('composer-active-file')).toBeNull();
    await typeAndSettle('Continue chatting');
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[1]?.[3]?.context?.currentFile).toBeUndefined();
    view.rerender(composerElement({ ...props, activeWorkspaceContext: null }));
    view.rerender(composerElement(props));
    expect(screen.queryByTestId('composer-active-file')).toBeNull();
    view.rerender(composerElement({ ...props, activeFileContextActivation: { path: 'Other.md', revision: 1 } }));
    expect(screen.queryByTestId('composer-active-file')).toBeNull();
    view.rerender(composerElement({ ...props, activeFileContextActivation: { path: 'Dismissed.md', revision: 2 } }));
    expect(screen.getByTestId('composer-active-file').textContent).toContain('Dismissed.md');
  });

  it('preserves library attachments when the new conversation relocates its composer into a portal', async () => {
    const attachment = { path: 'Portal brief.md', name: 'Portal brief.md', kind: 'file' as const, size: 12 };
    const draftStorageKey = 'od:chat-composer:draft:project-1:portal-library';
    queueLibraryAttachments('project-1', 'portal-library', [attachment]);
    function RelocatingComposer() {
      const [portal, setPortal] = useState(false);
      useLayoutEffect(() => { setPortal(true); }, []);
      const composer = composerElement({ draftStorageKey });
      return portal ? createPortal(<div data-testid="relocated-composer">{composer}</div>, document.body) : composer;
    }
    render(<RelocatingComposer />);
    await waitFor(() => expect(within(screen.getByTestId('relocated-composer')).getByTestId('staged-outside-contexts').textContent).toContain(attachment.name));
  });

  it.each(['design-files', 'file'] as const)('stages library files above the editor without duplicating the inferred %s context', async kind => {
    const onSend = vi.fn();
    const attachment = { path: 'Brief.md', name: 'Brief.md', kind: 'file' as const, size: 12 };
    const draftStorageKey = 'od:chat-composer:draft:project-1:library-turn';
    queueLibraryAttachments('project-1', 'library-turn', [attachment]);
    renderComposer({ draftStorageKey, onSend, activeWorkspaceContext: kind === 'design-files' ? {
      id: 'workspace:design-files', kind, label: 'Design files', tabId: '__design_files__', absolutePath: '/workspace/task',
    } : { id: 'file:Brief.md', kind, label: 'Brief.md', path: 'Brief.md', tabId: 'Brief.md' } });
    await waitFor(() => expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Brief.md'));
    expect(screen.getByTestId('staged-outside-contexts').textContent).not.toContain('Design files');
    expect(screen.queryByTestId('composer-active-file')).toBeNull();
    await typeAndSettle('Hello');
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toBe('Hello');
    expect(onSend.mock.calls[0]?.[1]).toEqual([expect.objectContaining(attachment)]);
    expect(onSend.mock.calls[0]?.[3]?.context?.workspaceItems ?? []).toEqual([]);
    expect(onSend.mock.calls[0]?.[3]?.context?.currentFile).toBeUndefined();
  });

  it.each(['pointer', 'mouse'] as const)('closes the @ picker on an outside %s press without changing the draft', async (input) => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    await flushMounts();
    await typeAndSettle('@deck');
    expect(screen.getByTestId('mention-popover')).toBeInTheDocument();

    // Even controls inside the composer are outside the mention surface.
    const target = screen.getByTestId('chat-plus-trigger');
    if (input === 'pointer') fireEvent.pointerDown(target);
    else fireEvent.mouseDown(target);

    expect(screen.queryByTestId('mention-popover')).toBeNull();
    expect(screen.getByTestId('chat-composer-input')).toHaveAttribute('aria-expanded', 'false');
    expect(composerText()).toBe('@deck');
    expect(onSend).not.toHaveBeenCalled();

    await typeAndSettle('@slack');
    expect(screen.getByTestId('mention-popover')).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('mention-popover')).toBeNull();
  });

  it('keeps the @ picker interactive while editing, switching tabs and choosing a resource', async () => {
    renderComposer();
    await flushMounts();
    await typeAndSettle('@');
    const editor = screen.getByTestId('chat-composer-input');
    fireEvent.pointerDown(editor);
    fireEvent.mouseDown(editor);
    const picker = screen.getByTestId('mention-popover');
    const mcpTab = within(picker).getByRole('tab', { name: /MCP/ });
    fireEvent.pointerDown(mcpTab);
    fireEvent.mouseDown(mcpTab);
    fireEvent.click(mcpTab);
    expect(mcpTab).toHaveAttribute('aria-selected', 'true');
    expect(picker).toBeInTheDocument();

    const option = within(picker).getByRole('option', { name: /Slack MCP/ });
    fireEvent.pointerDown(option);
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    await waitFor(() => expect(composerText()).toBe('@Slack MCP '));
    expect(screen.queryByTestId('mention-popover')).toBeNull();
  });

  it.each(['+', '@'])('offers one parent Skill with three examples through project %s', async (entry) => {
    const parent = { ...SKILL, id: 'ued-requirement-analysis', name: 'ued-requirement-analysis', aggregatesExamples: true };
    const examples = ['Analysis Report', 'Dashboard Analysis Report', 'Single View Analysis Report']
      .map((name) => ({ ...SKILL, id: `${parent.id}:${name.toLowerCase().replaceAll(' ', '-')}`, name, parentSkillId: parent.id }));
    skills = [parent, ...examples];
    renderComposer();
    await flushMounts();
    if (entry === '+') {
      fireEvent.click(screen.getByTestId('chat-plus-trigger'));
      fireEvent.click(await screen.findByTestId('composer-plus-skills'));
    } else {
      await typeAndSettle('@');
    }
    expect(await screen.findByText(parent.name)).toBeTruthy();
    for (const example of examples) expect(screen.queryByText(example.name)).toBeNull();
  });

  it.each(['@', '+'])('preserves uploaded Skill provenance when selected through %s in an old project', async (entry) => {
    const selected = { ...SKILL, id: 'design-review', name: 'design-review',
      workspaceId: 'uploaded-workspace', ownerMemberId: 'uploader' };
    skills = [selected];
    renderComposer({ projectMetadata: { kind: 'prototype', linkedDirs: ['/old-project'] } });
    await flushMounts();
    if (entry === '@') {
      await typeAndSettle('@design-review');
      fireEvent.click(await screen.findByText('design-review'));
    } else {
      fireEvent.click(screen.getByTestId('chat-plus-trigger'));
      fireEvent.click(await screen.findByTestId('composer-plus-skills'));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'design-review' }));
    }
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/projects/project-1' && init?.method === 'PATCH');
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1]?.body))).toEqual({ skillId: 'design-review',
        skillCatalogScope: { workspaceId: 'uploaded-workspace', workspaceMemberId: 'uploader' } });
    });
    if (entry === '@') {
      await waitFor(() => expect(composerText()).toBe('@design-review '));
    } else {
      await waitFor(() => expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('design-review'));
    }
  });

  it.each(['@', '+'])('reports failed Skill selection through %s without staging it', async (entry) => {
    rejectNextProjectPatch = true;
    const onShowToast = vi.fn();
    renderComposer({ onShowToast });
    await flushMounts();
    if (entry === '@') {
      await typeAndSettle('@deck');
      fireEvent.click(await screen.findByText('Deck Builder'));
    } else {
      fireEvent.click(screen.getByTestId('chat-plus-trigger'));
      fireEvent.click(await screen.findByTestId('composer-plus-skills'));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Deck Builder' }));
    }
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith('Could not add this Skill. Refresh the Skill list and try again.'));
    expect(screen.getByTestId('chat-composer-input').querySelector('[data-mention-kind="skill"]')).toBeNull();
    expect(screen.queryByTestId('staged-outside-contexts')?.textContent ?? '').not.toContain('Deck Builder');
  });


  it('reserves plus positions before upload and Skill application finish', async () => {
    const baseFetch = globalThis.fetch;
    let finishUpload: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/projects/project-1/upload' && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { finishUpload = resolve; });
      }
      return baseFetch(url, init);
    }));
    renderComposer();
    await flushMounts();
    fireEvent.change(screen.getByTestId('chat-file-input'), {
      target: { files: [new File(['brief'], 'brief.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(finishUpload).toBeTruthy());
    deferNextProjectPatch = true;
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-skills'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deck Builder' }));
    await waitFor(() => expect(resolveDeferredProjectPatch).toBeTruthy());
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-mcp'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Slack MCP' }));
    await act(async () => { resolveDeferredProjectPatch?.(); });
    await act(async () => {
      finishUpload?.(new Response(JSON.stringify({
        files: [{ name: 'brief.pdf', path: 'uploads/brief.pdf', size: 5 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    await waitFor(() => expect(Array.from(screen.getByTestId('staged-outside-contexts')
      .querySelectorAll('.staged-name')).map((node) => node.textContent))
      .toEqual(['brief.pdf', 'Deck Builder', 'Slack MCP']));
  });

  it('keeps mixed plus resources in selection order across removal and draft restoration', async () => {
    const onSend = vi.fn();
    const props = { draftStorageKey: 'ordered-resource-draft', onSend };
    const first = renderComposer(props);
    await flushMounts();
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-mcp'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Slack MCP' }));
    act(() => window.dispatchEvent(new CustomEvent(STAGE_ATTACHMENT_EVENT, {
      detail: { attachments: [{ path: 'brief.pdf', name: 'brief.pdf', kind: 'file' }] },
    })));
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-skills'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deck Builder' }));
    const chipNames = () => Array.from(screen.getByTestId('staged-outside-contexts')
      .querySelectorAll('.staged-name')).map((node) => node.textContent);
    await waitFor(() => expect(chipNames()).toEqual(['Slack MCP', 'brief.pdf', 'Deck Builder']));
    fireEvent.click(screen.getByLabelText('Remove Slack MCP'));
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-mcp'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Slack MCP' }));
    expect(chipNames()).toEqual(['brief.pdf', 'Deck Builder', 'Slack MCP']);
    first.unmount();
    renderComposer(props);
    await flushMounts();
    expect(chipNames()).toEqual(['brief.pdf', 'Deck Builder', 'Slack MCP']);
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[1]).toEqual([expect.objectContaining({ path: 'brief.pdf' })]);
    expect(onSend.mock.calls[0]?.[3]?.context).toEqual({ skillIds: ['deck-builder'], mcpServerIds: ['slack'] });
  });
  it.each([
    ['skill-first', 'none'], ['mcp-first', 'none'],
    ['skill-first', 'skill'], ['mcp-first', 'mcp'], ['skill-first', 'both'],
  ])('keeps @ resources inline in %s order with %s removed and sends their context', async (order, removed) => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    await flushMounts();
    const picks = order === 'skill-first'
      ? [['@deck', 'Deck Builder'], ['@slack', 'Slack MCP']]
      : [['@slack', 'Slack MCP'], ['@deck', 'Deck Builder']];
    for (const [query, label] of picks) {
      await act(async () => {
        getComposerEditor().update(() => {
          $getRoot().selectEnd().insertText(query!);
        }, { discrete: true });
      });
      fireEvent.click(await screen.findByText(label!));
      await waitFor(() => expect(composerText()).toContain(`@${label} `));
    }
    const editor = screen.getByTestId('chat-composer-input');
    expect(Array.from(editor.querySelectorAll('.composer-inline-mention')).map((node) => node.textContent))
      .toEqual(picks.map(([, label]) => `@${label}`));
    expect(document.querySelector('[data-composer-surface-part="inside"]')).toBeNull();
    if (removed !== 'none') {
      for (const kind of removed === 'both' ? ['skill', 'mcp'] : [removed]) {
        const pill = editor.querySelector(`[data-mention-kind="${kind}"]`)!;
        fireEvent.click(pill.querySelector('button')!);
        await waitFor(() => expect(editor.querySelector(`[data-mention-kind="${kind}"]`)).toBeNull());
      }
      await act(async () => {
        getComposerEditor().update(() => $getRoot().selectEnd().insertText('Continue'), { discrete: true });
      });
      expect(document.querySelector('[data-composer-surface-part="inside"]')).toBeNull();
    }
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context ?? {}).toEqual({
      ...(removed !== 'skill' && removed !== 'both' ? { skillIds: ['deck-builder'] } : {}),
      ...(removed !== 'mcp' && removed !== 'both' ? { mcpServerIds: ['slack'] } : {}),
    });
  });

  it('shows file focus as viewing context and stages other workspace tabs after a tab change', async () => {
    const onSend = vi.fn();
    const fileContext = {
      id: 'file:index.html',
      kind: 'file' as const,
      label: 'index.html',
      path: 'index.html',
      tabId: 'index.html',
    };
    const browserContext = {
      id: 'browser:1',
      kind: 'browser' as const,
      label: 'Dribbble',
      url: 'https://dribbble.com/',
      tabId: '__browser__:1',
    };
    const view = renderComposer({ activeWorkspaceContext: fileContext, onSend });
    await flushMounts();

    expect(screen.getByTestId('composer-active-file').textContent).toContain('index.html');
    expect(screen.getByTestId('composer-active-file').querySelector('.staged-order')).toBeNull();
    fireEvent.click(screen.getByLabelText('Stop referencing current file'));
    await waitFor(() => expect(screen.queryByText('index.html')).toBeNull());

    view.rerender(composerElement({ activeWorkspaceContext: browserContext, onSend }));
    await waitFor(() => expect(screen.getByTestId('staged-contexts').textContent).toContain('Dribbble'));

    await typeAndSettle('Use the current tab.');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalled());
    const meta = onSend.mock.calls[0]?.[3];
    expect(meta?.context?.workspaceItems).toEqual([browserContext]);
  });

  it('refreshes all Skills when project @ opens and reopens without refreshing on query edits', async () => {
    const extra = makeSkill({ id: 'audit-helper', name: 'Audit Helper' });
    const onSkillsRefresh = vi.fn(async () => {
      view.rerender(composerElement({ skills: [SKILL, extra], onSkillsRefresh }));
    });
    const view = renderComposer({ onSkillsRefresh });
    await flushMounts();
    expect(onSkillsRefresh).not.toHaveBeenCalled();
    await typeAndSettle('@');
    expect(await screen.findByRole('option', { name: /Audit Helper/ })).toBeTruthy();
    expect(onSkillsRefresh).toHaveBeenCalledWith(true);
    expect(onSkillsRefresh).toHaveBeenCalledTimes(1);

    await typeAndSettle('@audit');
    expect(screen.getByRole('option', { name: /Audit Helper/ })).toBeTruthy();
    expect(onSkillsRefresh).toHaveBeenCalledTimes(1);
    await typeAndSettle('');
    await typeAndSettle('@');
    await waitFor(() => expect(onSkillsRefresh).toHaveBeenCalledTimes(2));
  });

  it('opens the @ panel even when every source is empty', async () => {
    plugins = [];
    skills = [];
    servers = [];
    renderComposer();
    await flushMounts();

    await typeAndSettle('@');

    await waitFor(() => expect(screen.getByTestId('mention-popover')).toBeTruthy());
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'All',
      'Design files',
      'Skills',
      'MCP',
    ]);
    expect(screen.queryByRole('tab', { name: 'Plugins' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Skills' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'MCP' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Connectors' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Design files' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Tabs' })).toBeNull();
    expect(screen.getByText('Search: Design files · Skills · MCP')).toBeTruthy();
  });

  it('localizes @ panel tabs and empty states in Chinese mode', async () => {
    plugins = [];
    skills = [];
    servers = [];
    renderComposer({}, { locale: 'zh-CN' });
    await flushMounts();

    await typeAndSettle('@');

    await waitFor(() => expect(screen.getByRole('tab', { name: '全部' })).toBeTruthy());
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '全部',
      '设计文件',
      'Skill',
      'MCP',
    ]);
    expect(screen.queryByRole('tab', { name: '插件' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Skill' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'MCP' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: '连接器' })).toBeNull();
    expect(screen.getByRole('tab', { name: '设计文件' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: '标签页' })).toBeNull();
    expect(screen.getByText('搜索: 设计文件 · Skill · MCP')).toBeTruthy();

    await typeAndSettle('@missing');

    await waitFor(() => expect(screen.getByText('没有找到“missing”的结果。')).toBeTruthy());
    expect(screen.queryByText('No results for “missing”.')).toBeNull();
  });

  it('only shows Claude Code commands in the slash palette', async () => {
    renderComposer({ nativeCompactAvailable: true });
    await flushMounts();

    await typeAndSettle('/');

    const popover = await screen.findByTestId('slash-popover');
    expect(within(popover).getAllByRole('option')).toHaveLength(1);
    expect(within(popover).getByText('/compact')).toBeTruthy();
    expect(within(popover).getByText('Claude Code')).toBeTruthy();
    expect(within(popover).queryByText('HiDesign')).toBeNull();
    expect(within(popover).queryByText('/mcp')).toBeNull();
    expect(within(popover).queryByText('/mcp slack')).toBeNull();
    expect(within(popover).queryByText('/search')).toBeNull();

    await typeAndSettle('/mcp');
    expect(screen.queryByTestId('slash-popover')).toBeNull();
  });

  it('lists Design Files first in All and picks the first file with Enter', async () => {
    renderComposer({
      projectFiles: [
        {
          path: 'designs/landing.html',
          name: 'landing.html',
          kind: 'html',
          mime: 'text/html',
          mtime: 1,
          size: 128,
        },
      ],
      workspaceContexts: [
        {
          id: 'browser:__browser__:1',
          kind: 'browser' as const,
          label: 'Dribbble',
          title: 'Dribbble - Discover designers',
          url: 'https://dribbble.com/',
          tabId: '__browser__:1',
        },
      ],
    });
    await flushMounts();

    await typeAndSettle('@');

    await waitFor(() => expect(screen.getByText('designs/landing.html')).toBeTruthy());
    const picker = screen.getByTestId('mention-popover');
    expect(within(picker).getByRole('tab', { name: 'All3' })).toBeTruthy();
    expect(within(picker).getByRole('tab', { name: 'Design files1' })).toBeTruthy();
    expect(within(picker).getByRole('tab', { name: 'Skills1' })).toBeTruthy();
    expect(within(picker).getByRole('tab', { name: 'MCP1' })).toBeTruthy();
    expect(within(picker).queryByRole('tab', { name: 'Connectors' })).toBeNull();
    expect(
      within(picker).getByRole('tab', { name: 'All3' }).querySelector('[data-filter-count]')?.textContent,
    ).toBe('3');
    const labels = Array.from(
      picker.querySelectorAll('.mention-section-label'),
      (node) => node.textContent,
    );
    expect(labels[0]).toBe('Design files');
    expect(labels[1]).toBe('Skills');

    pressEnter();

    await waitFor(() => expect(composerText()).toBe('@designs/landing.html '));
    expect(screen.getByTestId('staged-contexts').textContent).toContain('landing.html');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/apply'))).toBe(false);
  });

  it('excludes connected connectors from @ results, counts, and keyboard selection', async () => {
    const fetchOriginal = fetchMock.getMockImplementation()! as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/connectors') {
        return new Response(JSON.stringify({ connectors: [{
          id: 'notion', name: 'Notion', provider: 'Composio',
          category: 'Productivity', status: 'connected', tools: [],
        }] }), { status: 200 });
      }
      return fetchOriginal(url, init);
    });
    const onSend = vi.fn();
    renderComposer({ onSend });
    await flushMounts();
    await typeAndSettle('@');
    const picker = await screen.findByTestId('mention-popover');
    expect(within(picker).getByRole('tab', { name: 'All2' })).toBeTruthy();
    expect(within(picker).queryByRole('tab', { name: 'Connectors' })).toBeNull();
    expect(within(picker).queryByText('Notion')).toBeNull();

    await typeAndSettle('@notion');
    expect(await screen.findByText('No results for “notion”.')).toBeTruthy();
    expect(within(picker).queryByRole('option')).toBeNull();
    await typeAndSettle('@');
    fireEvent.keyDown(getComposerEditor().getRootElement()!, { key: 'ArrowUp' });
    pressEnter();
    await waitFor(() => expect(composerText()).toBe('@Slack MCP '));
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(onSend.mock.calls[0]?.[3]?.context).toEqual({ mcpServerIds: ['slack'] });
  });

  it('does not surface workspace tabs or plugins in the project @ picker', async () => {
    const browserContext = {
      id: 'browser:__browser__:1',
      kind: 'browser' as const,
      label: 'Dribbble',
      title: 'Dribbble - Discover designers',
      url: 'https://dribbble.com/',
      tabId: '__browser__:1',
    };
    renderComposer({
      workspaceContexts: [browserContext],
    });
    await flushMounts();

    await typeAndSettle('@');

    const picker = await screen.findByTestId('mention-popover');
    expect(within(picker).queryByRole('tab', { name: 'Tabs' })).toBeNull();
    expect(within(picker).queryByRole('tab', { name: 'Plugins' })).toBeNull();
    expect(within(picker).queryByText('Dribbble')).toBeNull();
    expect(within(picker).queryByText('My Export')).toBeNull();
  });

  // Only directory-shaped contexts (`local-code` / `project`) may contribute a
  // linked dir; a `file` context never does, no matter what its `absolutePath`
  // looks like. Drive this through "+" → Link local code:
  // the linked folder deliberately collides with the active FILE context's
  // absolutePath. If a file context were ever counted as a directory owner,
  // `workspaceContextDirStillReferenced` would treat the dir as still in use and
  // swallow the unlink — the second PATCH below would never happen.
  it('never counts an active file context path as a linked dir', async () => {
    openFolderPaths = ['/Users/me/new-work-dir'];
    const onProjectMetadataChange = vi.fn();

    function ControlledComposer() {
      const [metadata, setMetadata] = useState<ProjectMetadata>({
        kind: 'prototype',
        linkedDirs: ['/Users/me/work-dir'],
      });
      return composerElement({
        activeWorkspaceContext: {
          id: 'file:index.html',
          kind: 'file',
          label: 'index.html',
          path: 'index.html',
          absolutePath: '/Users/me/new-work-dir',
          tabId: 'index.html',
        },
        projectMetadata: metadata,
        onProjectMetadataChange: (next) => {
          onProjectMetadataChange(next);
          // main 把回调从 ProjectMetadata 拓宽成整个 Project(#5379 之后的
          // 工作目录流程需要 project 层字段),这里的受控 state 仍只关心 metadata。
          if (next.metadata) setMetadata(next.metadata);
        },
      });
    }

    render(<ControlledComposer />);
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual([
      '/Users/me/work-dir',
      '/Users/me/new-work-dir',
    ]);

    fireEvent.click(screen.getByLabelText('Remove new-work-dir'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(2);
    });
    expect(projectPatchBodies()[1]?.metadata?.linkedDirs).toEqual(['/Users/me/work-dir']);
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: ['/Users/me/work-dir'] }),
      }),
    );
  });

  it('shows the current working-directory binding and visibly resets it when cleared', async () => {
    function ControlledComposer() {
      const [metadata, setMetadata] = useState<ProjectMetadata>({
        kind: 'prototype',
        linkedDirs: ['/Users/me/work-dir'],
      });
      return composerElement({
        projectMetadata: metadata,
        onProjectMetadataChange: (next) => {
          if (next.metadata) setMetadata(next.metadata);
        },
      });
    }

    render(<ControlledComposer />);
    await flushMounts();

    expect(screen.getByTestId('working-dir-trigger').textContent).toContain('work-dir');
    expect(screen.getByTestId('working-dir-trigger').closest('.composer-row')).toBeNull();
    expect(screen.getByTestId('working-dir-trigger').closest('.composer-working-dir-row')).toBeTruthy();
    expect(screen.getByTestId('working-dir-trigger').closest('[data-composer-surface="project"]')).toBeTruthy();
    expect(screen.queryByTestId('composer-mode-trigger')).toBeNull();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    expect(screen.queryByTestId('composer-plus-working-dir')).toBeNull();
    fireEvent.click(screen.getByTestId('chat-plus-trigger'));

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    expect(screen.getByTestId('working-dir-panel')).toHaveAttribute('data-placement', 'up');
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByTestId('working-dir-clear'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
      expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual([]);
      expect(screen.getByTestId('working-dir-trigger').textContent).not.toContain('work-dir');
    });
  });

  it('removes the linked dir added for a local-code context when its chip is cleared', async () => {
    const onProjectMetadataChange = vi.fn();
    renderComposer({
      projectMetadata: { kind: 'prototype' },
      onProjectMetadataChange,
    });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    });
    expect(composerText().trim()).toBe('');
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual(['/Users/me/reference-dir']);

    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(2);
    });
    expect(projectPatchBodies()[1]?.metadata?.linkedDirs).toEqual([]);
    await waitFor(() => {
      expect(screen.queryByText('reference-dir')).toBeNull();
    });
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: [] }),
      }),
    );
  });

  it('stages multiple referenced projects and links all resolved dirs together', async () => {
    const referenceA = {
      id: 'reference-a',
      name: 'Reference A',
      skillId: null,
      designSystemId: null,
      createdAt: 1,
      updatedAt: 1,
      metadata: { kind: 'prototype' as const },
    };
    const referenceB = {
      ...referenceA,
      id: 'reference-b',
      name: 'Reference B',
    };
    referenceProjects = [referenceA, referenceB];
    referenceProjectDetails = {
      'reference-a': {
        project: referenceA,
        resolvedDir: '/tmp/open-design/reference-a',
      },
      'reference-b': {
        project: referenceB,
        resolvedDir: '/tmp/open-design/reference-b',
      },
    };
    const onProjectMetadataChange = vi.fn();
    renderComposer({
      projectMetadata: { kind: 'prototype', linkedDirs: ['/Users/me/work-dir'] },
      onProjectMetadataChange,
    });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-reference-project'));
    await screen.findByText('Reference A');
    fireEvent.click(screen.getByText('Reference B'));
    fireEvent.click(screen.getByRole('button', { name: 'Reference task' }));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual([
      '/Users/me/work-dir',
      '/tmp/open-design/reference-a',
      '/tmp/open-design/reference-b',
    ]);
    await waitFor(() => {
      const stagedText = screen.getByTestId('staged-contexts').textContent ?? '';
      expect(stagedText).toContain('Reference A');
      expect(stagedText).toContain('Reference B');
      expect(stagedText).not.toContain('ProjectReference');
    });
    expect(composerText().trim()).toBe('');
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
        linkedDirs: [
          '/Users/me/work-dir',
          '/tmp/open-design/reference-a',
          '/tmp/open-design/reference-b',
        ],
      }),
      }),
    );
  });

  it('does not stage referenced project context when linking its directory is rejected', async () => {
    const referenceA = {
      id: 'reference-a',
      name: 'Reference A',
      skillId: null,
      designSystemId: null,
      createdAt: 1,
      updatedAt: 1,
      metadata: { kind: 'prototype' as const },
    };
    referenceProjects = [referenceA];
    referenceProjectDetails = {
      'reference-a': {
        project: referenceA,
        resolvedDir: '/tmp/open-design/missing-reference-a',
      },
    };
    rejectNextProjectPatch = true;
    const onSend = vi.fn();
    renderComposer({ onSend });
    await flushMounts();
    await typeAndSettle('Review this');

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-reference-project'));
    await screen.findByText('Reference A');
    fireEvent.click(screen.getByRole('button', { name: 'Reference task' }));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
    expect(composerText()).toBe('Review this');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context?.workspaceItems).toBeUndefined();
  });

  it('keeps sent linked-dir workspace context visible and removable after reset', async () => {
    const onProjectMetadataChange = vi.fn();
    const onSend = vi.fn();

    function ControlledComposer() {
      const [metadata, setMetadata] = useState<ProjectMetadata>({ kind: 'prototype' });
      return composerElement({
        projectMetadata: metadata,
        onProjectMetadataChange: (next) => {
          onProjectMetadataChange(next);
          // main 把回调从 ProjectMetadata 拓宽成整个 Project(#5379 之后的
          // 工作目录流程需要 project 层字段),这里的受控 state 仍只关心 metadata。
          if (next.metadata) setMetadata(next.metadata);
        },
        onSend,
      });
    }

    render(<ControlledComposer />);
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual(['/Users/me/reference-dir']);
    await waitFor(() => {
      expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    });

    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context?.workspaceItems).toEqual([
      expect.objectContaining({
        id: 'local-code:/Users/me/reference-dir',
        absolutePath: '/Users/me/reference-dir',
      }),
    ]);
    await waitFor(() => {
      expect(composerText().trim()).toBe('');
      expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    });
    // The working-dir readout that used to assert "this dir is context-only, not
    // the project's primary folder" is gone from the project composer (#5517).
    // The property itself is still pinned below: a dir promoted to primary would
    // count as still-referenced and the removal would produce no PATCH at all.

    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(2);
    });
    expect(projectPatchBodies()[1]?.metadata?.linkedDirs).toEqual([]);
    expect(screen.queryByTestId('staged-contexts')?.textContent ?? '').not.toContain('reference-dir');
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: [] }),
      }),
    );
  });

  it('does not remove a pre-existing linked dir when a matching workspace chip is cleared', async () => {
    const onProjectMetadataChange = vi.fn();
    renderComposer({
      projectMetadata: { kind: 'prototype', linkedDirs: ['/Users/me/reference-dir'] },
      onProjectMetadataChange,
    });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    });
    expect(projectPatchBodies()).toEqual([]);

    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(screen.queryByTestId('staged-contexts')?.textContent ?? '').not.toContain('reference-dir');
    });
    expect(projectPatchBodies()).toEqual([]);
    expect(onProjectMetadataChange).not.toHaveBeenCalled();
  });

  it('keeps draft text typed while linked-dir removal is pending', async () => {
    renderComposer({ projectMetadata: { kind: 'prototype' } });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });

    deferNextProjectPatch = true;
    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(resolveDeferredProjectPatch).toBeTruthy();
    });
    await typeAndSettle('Keep the typed text after clicking remove');
    await act(async () => {
      resolveDeferredProjectPatch?.();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(2);
    });
    expect(composerText()).toBe('Keep the typed text after clicking remove');
  });

  // The "change / clear the working dir while a local-code chip is staged" half
  // of this case lost its only driver when #5517 removed the in-project
  // working-dir row — nothing re-binds a project's primary folder mid-project
  // anymore. What survives, and is still reachable from the "+" menu, is the
  // other direction of the same invariant: the two kinds of linked dir stay
  // independent, so linking local code appends to the project's existing primary
  // dir instead of replacing it, and clearing the chip unlinks only its own dir.
  it('links a local-code dir alongside the existing working dir and unlinks only that dir', async () => {
    openFolderPaths = ['/Users/me/reference-dir'];
    const onProjectMetadataChange = vi.fn();

    function ControlledComposer() {
      const [metadata, setMetadata] = useState<ProjectMetadata>({
        kind: 'prototype',
        linkedDirs: ['/Users/me/work-dir'],
      });
      return composerElement({
        projectMetadata: metadata,
        onProjectMetadataChange: (next) => {
          onProjectMetadataChange(next);
          // main 把回调从 ProjectMetadata 拓宽成整个 Project(#5379 之后的
          // 工作目录流程需要 project 层字段),这里的受控 state 仍只关心 metadata。
          if (next.metadata) setMetadata(next.metadata);
        },
      });
    }

    render(<ControlledComposer />);
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual([
      '/Users/me/work-dir',
      '/Users/me/reference-dir',
    ]);
    await waitFor(() => {
      expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    });

    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(2);
    });
    expect(projectPatchBodies()[1]?.metadata?.linkedDirs).toEqual(['/Users/me/work-dir']);
    expect(screen.queryByTestId('staged-contexts')?.textContent ?? '').not.toContain('reference-dir');
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: ['/Users/me/work-dir'] }),
      }),
    );
  });

  // A Home-carried dir is already inside `projectMetadata.linkedDirs` before the
  // composer mounts (Home linked it at create time), so ownership has to be
  // reconstructed from `initialWorkspaceContexts`. Context-only means the chip
  // still owns it: removing the chip unlinks it, instead of it hardening into a
  // permanent project working dir. This is the mirror of "does not remove a
  // pre-existing linked dir when a matching workspace chip is cleared" below,
  // where the same path is staged later and is therefore NOT chip-owned.
  // (The working-dir readout that used to also show "not displayed as primary"
  // is gone from the project composer per #5517; the unlink is what pins it now.)
  it('treats Home-carried workspace dirs as context-only after project creation', async () => {
    const onProjectMetadataChange = vi.fn();

    function ControlledComposer() {
      const [metadata, setMetadata] = useState<ProjectMetadata>({
        kind: 'prototype',
        linkedDirs: ['/Users/me/reference-dir'],
      });
      return composerElement({
        initialWorkspaceContexts: [{
          id: 'local-code:/Users/me/reference-dir',
          kind: 'local-code',
          label: 'reference-dir',
          title: 'reference-dir',
          absolutePath: '/Users/me/reference-dir',
        }],
        projectMetadata: metadata,
        onProjectMetadataChange: (next) => {
          onProjectMetadataChange(next);
          // main 把回调从 ProjectMetadata 拓宽成整个 Project(#5379 之后的
          // 工作目录流程需要 project 层字段),这里的受控 state 仍只关心 metadata。
          if (next.metadata) setMetadata(next.metadata);
        },
      });
    }

    render(<ControlledComposer />);
    await flushMounts();

    expect(screen.getByTestId('staged-contexts').textContent).toContain('reference-dir');
    // Mounting alone must not rewrite the project — the dir is already linked.
    expect(projectPatchBodies()).toEqual([]);

    fireEvent.click(screen.getByLabelText('Remove reference-dir'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual([]);
    expect(screen.queryByTestId('staged-contexts')?.textContent ?? '').not.toContain('reference-dir');
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: [] }),
      }),
    );
  });

  // Two cases used to live here — "keeps a promoted context dir as the working
  // dir when its chip is removed" and "preserves a promoted context dir when
  // clearing the working dir while its chip remains". Both existed only to cover
  // *promotion*: picking, as the project's working dir, a folder that a context
  // chip had already linked. Promotion is set exclusively by the in-project
  // working-dir row, which #5517 removed, so `promotedWorkspaceContextDir` can
  // no longer become non-null and the `workingDir === dir` branch of
  // `workspaceContextDirStillReferenced` is unreachable. There is no remaining
  // driver — a context dir is always excluded from `workingDir` — so the cases
  // are deleted rather than re-pointed. The neighbouring "keeps a shared linked
  // dir while another workspace item uses the same path" still covers the other,
  // still-live branch of "this dir is still referenced, don't unlink it".
  it('keeps a shared linked dir while another workspace item uses the same path', async () => {
    openFolderPaths = ['/Users/me/shared'];
    const onProjectMetadataChange = vi.fn();
    renderComposer({
      activeWorkspaceContext: {
        id: 'project:project-a',
        kind: 'project',
        label: 'Project A',
        title: 'Project A',
        path: 'project-a',
        absolutePath: '/Users/me/shared',
      },
      projectMetadata: { kind: 'prototype' },
      onProjectMetadataChange,
    });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByText('Link local code'));

    await waitFor(() => {
      expect(projectPatchBodies()).toHaveLength(1);
    });
    expect(projectPatchBodies()[0]?.metadata?.linkedDirs).toEqual(['/Users/me/shared']);
    expect(screen.getByLabelText('Remove Project A')).toBeTruthy();

    fireEvent.click(screen.getAllByLabelText('Remove shared')[0]!);

    await waitFor(() => {
      expect(screen.queryByLabelText('Remove shared')).toBeNull();
    });
    expect(projectPatchBodies()).toHaveLength(1);
    expect(onProjectMetadataChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ linkedDirs: ['/Users/me/shared'] }),
      }),
    );
  });

  it('selects an MCP server from @ search and keeps the inline token visible', async () => {
    renderComposer();
    await flushMounts();

    await typeAndSettle('@sl');

    await waitFor(() => expect(screen.getByText('Slack MCP')).toBeTruthy());
    fireEvent.click(screen.getByText('Slack MCP'));

    await waitFor(() => expect(composerText()).toBe('@Slack MCP '));
    const pill = screen
      .getByTestId('chat-composer-input')
      .querySelector('.composer-inline-mention');
    expect(pill?.textContent).toBe('@Slack MCP');
    expect(pill?.getAttribute('data-mention-kind')).toBe('mcp');
    expect(screen.queryByTestId('staged-inside-contexts')).toBeNull();

    fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(composerText().trim()).toBe(''));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('stages an MCP server from the plus menu without inserting a duplicate mention', async () => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-mcp'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Slack MCP' }));

    await waitFor(() => {
      expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Slack MCP');
    });
    expect(composerText().trim()).toBe('');

    await typeAndSettle('Use the connected service');
    expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Slack MCP');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context?.mcpServerIds).toEqual(['slack']);
  });

  it('applies a skill from @ search and reports the active project skill', async () => {
    const onProjectSkillChange = vi.fn();
    renderComposer({ onProjectSkillChange });
    await flushMounts();

    await typeAndSettle('@deck');

    await waitFor(() => expect(screen.getByText('Deck Builder')).toBeTruthy());
    fireEvent.click(screen.getByText('Deck Builder'));

    await waitFor(() => expect(onProjectSkillChange).toHaveBeenCalledWith('deck-builder'));
    await waitFor(() => expect(composerText()).toBe('@Deck Builder '));
    const pill = screen
      .getByTestId('chat-composer-input')
      .querySelector('.composer-inline-mention');
    expect(pill?.textContent).toBe('@Deck Builder');
    expect(pill?.getAttribute('data-mention-kind')).toBe('skill');
    expect(screen.queryByTestId('staged-inside-contexts')).toBeNull();

    fireEvent.click(within(pill as HTMLElement).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(composerText().trim()).toBe(''));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('stages multiple skills with one chip style and without duplicate mentions', async () => {
    const secondSkill = {
      ...makeSkill({ id: 'audit-helper', name: 'Audit Helper' }),
      source: 'user' as const,
    };
    skills = [SKILL, secondSkill];
    const onSend = vi.fn();
    const onProjectSkillChange = vi.fn();
    renderComposer({ onSend, onProjectSkillChange });
    await flushMounts();

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-skills'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deck Builder' }));

    fireEvent.click(screen.getByTestId('chat-plus-trigger'));
    fireEvent.click(await screen.findByTestId('composer-plus-skills'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Audit Helper' }));

    await waitFor(() => expect(onProjectSkillChange).toHaveBeenCalledWith('deck-builder'));
    expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Deck Builder');
    expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Audit Helper');
    const skillChips = Array.from(
      screen.getByTestId('staged-outside-contexts').querySelectorAll('.staged-context--skill'),
    );
    expect(skillChips).toHaveLength(2);
    expect(skillChips[0]?.className).toBe(skillChips[1]?.className);

    fireEvent.click(within(screen.getByTestId('staged-outside-contexts')).getByRole('button', { name: 'Deck Builder' }));
    await screen.findByTestId('skill-details-modal');
    expect(screen.getByText('skill body for deck-builder')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(composerText().trim()).toBe('');

    await typeAndSettle('Create the outline');
    expect(screen.getByTestId('staged-outside-contexts').textContent).toContain('Deck Builder');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context?.skillIds).toEqual(['deck-builder', 'audit-helper']);
  });

  it('does not keep a removed @ skill marked active when the mention picker reopens', async () => {
    renderComposer({ currentSkillId: 'deck-builder' });
    await flushMounts();

    await typeAndSettle('@deck');
    await waitFor(() => expect(screen.getByText('Deck Builder')).toBeTruthy());
    fireEvent.click(screen.getByText('Deck Builder'));
    await waitFor(() => expect(composerText()).toBe('@Deck Builder '));

    typeInComposer('');
    await waitFor(() => expect(screen.queryByTestId('staged-contexts')).toBeNull());

    await typeAndSettle('@deck');
    const picker = await screen.findByTestId('mention-popover');
    const skill = within(picker).getByRole('option', { name: /Deck Builder/ });

    expect(skill.textContent).not.toContain('Active');
  });

  it('shows all matching skills and ranks exact prefix matches first', async () => {
    skills = [
      makeSkill({
        id: 'story-brief',
        name: 'Story Brief',
        description: 'Use when planning audit work.',
        triggers: ['writing'],
      }),
      ...Array.from({ length: 9 }, (_, index) =>
        makeSkill({
          id: `audit-helper-${index + 1}`,
          name: `Audit Helper ${index + 1}`,
          description: `Audit support workflow ${index + 1}.`,
          triggers: [`audit-${index + 1}`],
        }),
      ),
      makeSkill({
        id: 'accessibility-review',
        name: 'Accessibility Review',
        description: 'Audit accessible interaction details.',
        triggers: ['a11y-audit'],
      }),
    ];
    renderComposer();
    await flushMounts();

    await typeAndSettle('@audit');

    await waitFor(() => expect(screen.getByText('Audit Helper 9')).toBeTruthy());
    const skillNames = Array.from(
      screen.getByTestId('mention-popover').querySelectorAll('.mention-item strong'),
      (node) => node.textContent,
    );

    expect(skillNames).toContain('Audit Helper 9');
    expect(skillNames.indexOf('Audit Helper 1')).toBeLessThan(skillNames.indexOf('Story Brief'));
    expect(skillNames.indexOf('Audit Helper 9')).toBeLessThan(skillNames.indexOf('Accessibility Review'));
  });

  it('clears restored inline plugin context when the queued draft token is removed', async () => {
    const onSend = vi.fn();
    const composerRef = createRef<ChatComposerHandle>();
    const restoredAppliedPlugin = APPLY_RESULT.appliedPlugin as AppliedPluginSnapshot;
    render(<ChatComposer ref={composerRef} {...composerElement({ onSend }).props} />);
    await flushMounts();

    act(() => {
      composerRef.current?.restoreDraft({
        text: '@My Export queued work',
        meta: {
          appliedPluginSnapshot: restoredAppliedPlugin,
          appliedPluginSnapshotId: restoredAppliedPlugin.snapshotId,
          inlineAppliedPlugin: {
            pluginId: USER_PLUGIN.id,
            label: USER_PLUGIN.title,
          },
          context: { pluginIds: [USER_PLUGIN.id] },
        },
      });
    });

    await waitFor(() => expect(composerText()).toBe('@My Export queued work'));

    await typeAndSettle('queued work');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]?.context?.pluginIds).toBeUndefined();
    expect(onSend.mock.calls[0]?.[3]?.appliedPluginSnapshot).toBeUndefined();
  });

  it('keeps restored non-inline plugin context when matching prompt text is removed', async () => {
    const onSend = vi.fn();
    const composerRef = createRef<ChatComposerHandle>();
    const restoredAppliedPlugin = APPLY_RESULT.appliedPlugin as AppliedPluginSnapshot;
    render(<ChatComposer ref={composerRef} {...composerElement({ onSend }).props} />);
    await flushMounts();

    act(() => {
      composerRef.current?.restoreDraft({
        text: '@My Export queued work',
        meta: {
          appliedPluginSnapshot: restoredAppliedPlugin,
          appliedPluginSnapshotId: restoredAppliedPlugin.snapshotId,
          context: { pluginIds: [USER_PLUGIN.id] },
        },
      });
    });

    await waitFor(() => expect(composerText()).toBe('@My Export queued work'));

    await typeAndSettle('queued work');
    fireEvent.click(screen.getByTestId('chat-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[3]).toMatchObject({
      appliedPluginSnapshotId: restoredAppliedPlugin.snapshotId,
      appliedPluginSnapshot: expect.objectContaining({
        pluginId: USER_PLUGIN.id,
      }),
      context: { pluginIds: [USER_PLUGIN.id] },
    });
  });

  it('removes the inline design file token when its staged chip is removed', async () => {
    renderComposer({
      projectFiles: [
        {
          path: 'designs/landing.html',
          name: 'landing.html',
          kind: 'html',
          mime: 'text/html',
          mtime: 1,
          size: 128,
        },
      ],
    });
    await flushMounts();

    await typeAndSettle('Use @landing');

    await waitFor(() => expect(screen.getByText('designs/landing.html')).toBeTruthy());
    fireEvent.click(screen.getByText('designs/landing.html'));

    await waitFor(() => expect(composerText()).toBe('Use @designs/landing.html '));
    expect(screen.getByTestId('staged-contexts').textContent).toContain('landing.html');

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove landing.html'));
      await Promise.resolve();
    });

    await waitFor(() => expect(composerText()).toBe('Use '));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('preserves surrounding draft formatting when removing a design file token', async () => {
    renderComposer({
      projectFiles: [
        {
          path: 'designs/landing.html',
          name: 'landing.html',
          kind: 'html',
          mime: 'text/html',
          mtime: 1,
          size: 128,
        },
      ],
    });
    await flushMounts();

    // Open the @ picker mid-draft and pick the file — that stages the
    // attachment AND inserts the atomic pill (typing alone never stages). The
    // surrounding `\n\n` runs are preserved as LineBreakNodes.
    await typeAndSettle('Plan:\n\n@landing');

    await waitFor(() => expect(screen.getByText('designs/landing.html')).toBeTruthy());
    fireEvent.click(screen.getByText('designs/landing.html'));

    await waitFor(() =>
      expect(composerText()).toBe('Plan:\n\n@designs/landing.html '),
    );
    expect(screen.getByTestId('staged-contexts').textContent).toContain('landing.html');

    // The user keeps typing after the trailing space; re-seed the full draft to
    // capture that, then remove the staged chip.
    await typeAndSettle('Plan:\n\n@designs/landing.html \n\nKeep spacing');
    await waitFor(() =>
      expect(composerText()).toBe('Plan:\n\n@designs/landing.html \n\nKeep spacing'),
    );

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove landing.html'));
      await Promise.resolve();
    });

    await waitFor(() => expect(composerText()).toBe('Plan:\n\n\n\nKeep spacing'));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('removes a design file token when punctuation follows it', async () => {
    renderComposer({
      projectFiles: [
        {
          path: 'designs/landing.html',
          name: 'landing.html',
          kind: 'html',
          mime: 'text/html',
          mtime: 1,
          size: 128,
        },
      ],
    });
    await flushMounts();

    await typeAndSettle('Use @landing');

    await waitFor(() => expect(screen.getByText('designs/landing.html')).toBeTruthy());
    fireEvent.click(screen.getByText('designs/landing.html'));
    await waitFor(() => expect(composerText()).toBe('Use @designs/landing.html '));

    await typeAndSettle('Use @designs/landing.html, please');

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove landing.html'));
      await Promise.resolve();
    });

    await waitFor(() => expect(composerText()).toBe('Use , please'));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('removes a quoted design file token when its chip is removed', async () => {
    renderComposer({
      projectFiles: [
        {
          path: 'designs/landing.html',
          name: 'landing.html',
          kind: 'html',
          mime: 'text/html',
          mtime: 1,
          size: 128,
        },
      ],
    });
    await flushMounts();

    await typeAndSettle('@landing');

    await waitFor(() => expect(screen.getByText('designs/landing.html')).toBeTruthy());
    fireEvent.click(screen.getByText('designs/landing.html'));
    await waitFor(() => expect(composerText()).toBe('@designs/landing.html '));

    await typeAndSettle('"@designs/landing.html"');

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove landing.html'));
      await Promise.resolve();
    });

    await waitFor(() => expect(composerText()).toBe('""'));
    expect(screen.queryByTestId('staged-contexts')).toBeNull();
  });

  it('clears an attachment upload error after a later retry succeeds', async () => {
    let uploadAttempts = 0;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/mcp/servers') {
        return new Response(JSON.stringify({ servers, templates: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/plugins') {
        return new Response(JSON.stringify({ plugins }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/skills') {
        return new Response(JSON.stringify({ skills }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/projects/project-1/upload' && init?.method === 'POST') {
        uploadAttempts += 1;
        if (uploadAttempts === 1) {
          return new Response(JSON.stringify({ error: 'storage offline' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({
          files: [{ name: 'recovered.txt', path: 'uploads/recovered.txt', size: 24 }],
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderComposer();
    const input = screen.getByTestId('chat-file-input') as HTMLInputElement;

    fireEvent.change(input, {
      target: {
        files: [new File(['first failure'], 'failed.txt', { type: 'text/plain' })],
      },
    });

    await waitFor(() => {
      expect(screen.getByText('Could not upload attachments. Try again.')).toBeTruthy();
    });
    expect(screen.queryByTestId('staged-contexts')).toBeNull();

    fireEvent.change(input, {
      target: {
        files: [new File(['retry works'], 'recovered.txt', { type: 'text/plain' })],
      },
    });

    await waitFor(() => {
      expect(screen.queryByText('Could not upload attachments. Try again.')).toBeNull();
    });
    expect(screen.getByTestId('staged-contexts').textContent).toContain('recovered.txt');
  });

  // The sliders "tools" popover (Official / My plugins switch, plugin search)
  // and the standalone "@" mention trigger button were removed from the
  // composer; plugins/skills/MCP are now reached via typed @-mentions and the
  // "+" menu, so their dedicated click-tracking coverage moved out with them.

  it('does not render the retired pet composer entry', () => {
    renderComposer();

    expect(screen.queryByRole('button', { name: 'Pets — wake, tuck, or pick one' })).toBeNull();
    expect(screen.queryByText('Buddy')).toBeNull();
  });
});
