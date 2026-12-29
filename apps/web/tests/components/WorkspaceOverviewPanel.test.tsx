// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeScrollbars } from '@open-design/components';
import { previewCommentSourceRevision, type PreviewComment, type PreviewCommentUpsertRequest } from '@open-design/contracts';
import { fetchPreviewComments, upsertPreviewComment } from '../../src/providers/registry';
import { OverviewContent, WorkspaceOverviewPanel } from '../../src/components/WorkspaceOverviewPanel';
import { WorkspaceOverviewShare } from '../../src/components/WorkspaceOverviewShare';
import { en } from '../../src/i18n/locales/en';
import { createOverviewDemo } from './fixtures/workspace-overview-demo';
import { I18nProvider } from '../../src/i18n';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import type { OverviewSession } from '../../src/components/workspace-overview-model';
import { workspaceContextFixture } from '../helpers/workspace-context';

const identity = vi.hoisted(() => ({ account: 'overview-user' }));
vi.mock('../../src/auth/auth', async original => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => identity.account }));
let sequence = 0;
let workspaceId: string;
const sessions = new Map<string, OverviewSession>();
function view(id = workspaceId) {
  const key = JSON.stringify([identity.account, id]);
  const data = sessions.get(key) ?? createOverviewDemo(name => en[name]);
  return <I18nProvider initial="en"><OverviewContent key={key} workspaceId={id} workspaceName="Product workspace"
    data={data} canEdit onCommit={next => { sessions.set(key, next); }} /></I18nProvider>;
}
function select(name: string) { fireEvent.click(within(screen.getByRole('treeitem', { name })).getByText(name)); }
function menu(name: string, action: string) {
  fireEvent.click(within(screen.getByRole('treeitem', { name })).getByRole('button', { name: `More actions for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}
function row(name: string) { return screen.getByRole('treeitem', { name }).querySelector('[data-tree-row]')!; }
function expectTreePath(path: string) {
  const names = path.split(' / ');
  let item: Element | null = screen.getByRole('treeitem', { name: names.at(-1)! });
  const actual: string[] = [];
  while (item) { actual.unshift(item.getAttribute('aria-label')!); item = item.parentElement?.closest('[role="treeitem"]') ?? null; }
  expect(actual).toEqual(names);
}
function beginDrag(name: string) {
  const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
  fireEvent.dragStart(row(name), { dataTransfer: transfer });
  return transfer;
}
function drag(name: string, target: Element) {
  const transfer = beginDrag(name);
  fireEvent.dragOver(target, { dataTransfer: transfer });
  fireEvent.drop(target, { dataTransfer: transfer });
}
function dragAt(type: 'dragover' | 'drop', target: Element, transfer: ReturnType<typeof beginDrag>, clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  fireEvent(target, event);
}
function save() { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })); }
function fileChoices() { return within(within(screen.getByRole('dialog')).getByRole('group', { name: 'Select deliverable' })); }
function chooseSourceLocation(name: string) {
  const tree = within(within(screen.getByRole('dialog')).getByRole('tree', { name: 'Project folders and tasks' }));
  fireEvent.click(within(tree.getByRole('treeitem', { name })).getByText(name));
}
function chooseDesktopTask() {
  fireEvent.click(within(screen.getByRole('list', { name: 'Choose a task' })).getByRole('button', { name: /Redesign workspace home and project list/ }));
}


beforeEach(() => {
  sessions.clear();
  workspaceId = `overview-${++sequence}`;
  identity.account = 'overview-user';
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Overview must not call a backend'); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('project overview frontend', () => {
  it('puts the owner’s revoke action next to the preview link and confirms before revoking', async () => {
    const url = 'https://example.com/shared-overview';
    const requests = vi.fn(async (input: string, init?: RequestInit) => {
      if (input === '/api/hdw/runtime-config') return Response.json({ sharePublicBase: 'https://example.com' });
      if (init?.method === 'POST') return Response.json({ code: 0, data: { token: 'test-overview', url } });
      if (init?.method === 'DELETE') return Response.json({ code: 0, data: { deleted: true } });
      return Response.json({ code: 0, data: null });
    });
    vi.stubGlobal('fetch', requests);
    render(<I18nProvider initial="en"><WorkspaceOverviewShare workspaceId={workspaceId} workspaceName="Product workspace" role="owner" /></I18nProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = within(screen.getByRole('dialog'));
    await waitFor(() => expect(dialog.queryByRole('status')).toBeNull());
    expect(dialog.queryByText('Generate a link to share this overview.')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: en['share.generateLink'] }));

    const preview = await dialog.findByRole('link', { name: 'Open preview' });
    const revoke = dialog.getByRole('button', { name: 'Revoke link' });
    expect(preview.getAttribute('href')).toBe(url);
    expect(preview.nextElementSibling).toBe(revoke);
    expect(revoke.querySelector('svg')).toBeTruthy();
    fireEvent.click(revoke);
    expect(requests.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(requests.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Open preview' })).toBeNull();
  });

  it('keeps the last deliverable preview while a folder is selected', () => {
    const demo = createOverviewDemo(name => en[name]);
    sessions.set(JSON.stringify([identity.account, workspaceId]), {
      ...demo,
      items: [...demo.items, { id: 'unsupported-ref', name: 'Unpreviewable file', kind: 'reference', parentId: null, sourceId: 'unsupported', linkedAt: 0 }],
      sources: [...demo.sources, { ...demo.sources[0]!, id: 'unsupported', preview: 'unsupported' }],
    });
    render(view());
    const preview = within(screen.getByRole('region', { name: 'Deliverable preview' }));
    select('Mobile interaction design');
    const frame = preview.getByTitle('project-details.html');
    fireEvent.load(frame);

    select('Desktop');
    expect(screen.getByRole('treeitem', { name: 'Desktop' }).getAttribute('aria-selected')).toBe('true');
    expect(preview.getByRole('heading', { name: 'Mobile interaction design' })).toBeTruthy();
    expect(preview.getByTitle('project-details.html')).toBe(frame);
    expect(preview.queryByText('Organize your deliverables')).toBeNull();

    select('Design guidelines');
    select('Unpreviewable file');
    select('Desktop');
    expect(preview.getByRole('heading', { name: 'Design guidelines' })).toBeTruthy();
    expect(preview.getByRole('heading', { name: 'design-guidelines.md' })).toBeTruthy();
  });

  it('leaves the preview blank when selecting a folder before any deliverable is available', () => {
    const demo = createOverviewDemo(name => en[name]);
    sessions.set(JSON.stringify([identity.account, workspaceId]), { ...demo, items: demo.items.filter(item => item.kind === 'folder') });
    render(view());

    select('Desktop');
    const preview = within(screen.getByRole('region', { name: 'Deliverable preview' }));
    expect(preview.queryByRole('heading')).toBeNull();
    expect(preview.queryByRole('button')).toBeNull();
  });

  it('shows loading and reuses native scrollbar styles in isolated previews after switching files', () => {
    const { container } = render(<>{view()}<NativeScrollbars /></>);
    const globalStyles = document.head.querySelector('[data-od-native-scrollbars-style]')!.textContent;
    for (const name of ['Project workspace', 'Mobile interaction design']) {
      select(name);
      const frame = container.querySelector('iframe')!;
      const preview = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html');
      expect(preview.documentElement.hasAttribute('data-od-native-scrollbars')).toBe(true);
      expect(preview.head.querySelector('[data-od-native-scrollbars-style]')?.textContent).toBe(globalStyles);
      expect(preview.querySelector('h1')).not.toBeNull();
      expect(preview.querySelector('script')).toBeNull();
      expect(frame.getAttribute('sandbox')).toBe('');
      expect(screen.getByRole('status', { name: 'Loading…' })).toBeTruthy();
      fireEvent.load(frame);
      expect(screen.queryByRole('status')).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { authoredPolicy: false, inlineSource: true },
    { authoredPolicy: false, inlineSource: false },
    { authoredPolicy: true, inlineSource: true },
  ])('builds published preloads behind CSP (authored CSP=$authoredPolicy, inline=$inlineSource)', async ({ authoredPolicy, inlineSource }) => {
    const taskId = 'preview-task';
    const scope = `/api/projects/${taskId}/preview/verified-scope`;
    const previewUrl = scope + '/index.html';
    const html = '<!doctype html><html><head>'
      + (authoredPolicy ? `<meta http-equiv="Content-Security-Policy" content="script-src 'none'">` : '')
      + '<script type="importmap">{"imports":{"hui":"./hui.js"}}</script></head>'
      + '<body><script type="module" src="./app.js"></script></body></html>';
    const previewFetch = vi.fn(async (request: RequestInfo | URL) => {
      const url = new URL(String(request), window.location.href);
      if (url.pathname.endsWith('/preview-url') && url.searchParams.get('publishedVersion') === '3') {
        return Response.json({
          url: previewUrl, file: 'index.html', iframeSandbox: 'allow-scripts', expiresAt: Date.now() + 60_000,
          csp: "script-src 'self' 'unsafe-inline'; sandbox allow-scripts",
          publishedEntryRevision: { mtime: 100, size: html.length },
          modulePreloadDependencies: [{ module: scope + '/hui.js', imports: [scope + '/locale.js'] }],
          ...(inlineSource && url.searchParams.get('document') === 'source' ? { publishedSource: html } : {}),
        });
      }
      if (url.pathname === previewUrl && url.searchParams.get('document') === 'source') {
        return new Response(html, { headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', previewFetch);
    const { container } = render(<I18nProvider initial="en"><OverviewContent
      workspaceId={workspaceId} workspaceName="Product workspace"
      workspaceContext={workspaceContextFixture({ workspaceId, workspaceMemberId: 'preview-member' })}
      data={{
        items: [{ id: 'reference', name: 'Published page', parentId: null, kind: 'reference', sourceId: 'file', linkedAt: 100 }],
        sources: [{ id: 'file', name: 'index.html', taskId, path: 'index.html', kind: 'hidesign',
          conversation: 'Published task', conversationId: taskId, fileKind: 'html', updatedAt: 100, publishedVersion: 3, preview: 'html' }],
        sourceNodes: [],
      }}
      canEdit={false} onCommit={vi.fn()} />
    </I18nProvider>);
    await waitFor(() => expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('hui.js'));
    const frame = container.querySelector('iframe')!;
    const doc = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html');
    const first = doc.head.firstElementChild;
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(first?.getAttribute('content')).toContain('base-uri');
    const hints = Array.from(doc.querySelectorAll('link[data-od-preview-module-preload]'), link =>
      new URL(link.getAttribute('href')!).pathname);
    expect(hints).toEqual(authoredPolicy ? [] : [scope + '/app.js', scope + '/hui.js', scope + '/locale.js']);
    expect(previewFetch.mock.calls.filter(([request]) => String(request).startsWith(previewUrl))).toHaveLength(inlineSource ? 0 : 1);
    if (authoredPolicy) {
      expect(doc.querySelector(`meta[content="script-src 'none'"]`)).not.toBeNull();
    }
  });

  it('restores an updated sample and requires a file before adding a reference', () => {
    const { container } = render(view());
    expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBe('');
    const preview = within(screen.getByRole('region', { name: 'Deliverable preview' }));
    const badge = preview.getByText('Updated');
    const time = preview.getByText(/^: \d{4}/);
    expect(time.parentElement).toBe(badge);
    expect(time?.tagName).toBe('TIME');
    expect(time?.textContent).toMatch(/^: \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(preview.queryByText('Hi Design')).toBeNull();
    expect(screen.queryByText('Pending')).toBeNull();
    select('Interaction notes');
    expect(preview.getByRole('heading', { name: 'interaction.md' })).toBeTruthy();
    select('Module 2 · Design delivery');
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Save' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(dialog);
    expect(screen.getByText('4 deliverable references')).toBeTruthy();
    chooseDesktopTask();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /index.html/ }));
    save();
    expect(container.querySelector('iframe')?.getAttribute('title')).toBe('index.html');
    expect(screen.getByText('5 deliverable references')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows shared hover tooltips on both directory actions', () => {
    render(<>{view()}<TooltipLayer /></>);
    for (const name of ['New folder', 'New reference']) {
      const button = screen.getByRole('button', { name });
      fireEvent.pointerOver(button);
      expect(screen.getByRole('tooltip').textContent).toBe(name);
      expect(screen.getByRole('tooltip').className).toBe('od-tooltip-layer');
      fireEvent.pointerOut(button);
    }
  });

  it.each(['Desktop', 'Project workspace'])('shows a shared tooltip on the %s row menu button', async name => {
    render(<>{view()}<TooltipLayer /></>);
    const button = within(screen.getByRole('treeitem', { name })).getByRole('button', { name: `More actions for ${name}` });
    fireEvent.pointerOver(button);
    expect(screen.getByRole('tooltip').textContent).toBe('More');
    fireEvent.click(button);
    fireEvent.pointerOver(button);
    expect(screen.getByRole('menu', { name })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  });

  it('keeps project folders separate from overview aliases and shows All types only for one task', () => {
    sessions.set(JSON.stringify([identity.account, `${workspaceId}-other`]), { items: [], sourceNodes: [
      { id: 'outside-task', parentId: null, name: 'Outside task', kind: 'conversation' },
    ], sources: [
      { id: 'outside', name: 'Other project file.html', conversationId: 'outside-task', conversation: 'Outside task', kind: 'hidesign', fileKind: 'html', updatedAt: 1 },
    ] });
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    const tree = within(dialog.getByRole('tree', { name: 'Project folders and tasks' }));
    expect(dialog.queryByText('Current project · Product workspace')).toBeNull();
    expect(tree.queryByRole('treeitem', { name: 'Module 1 · Product design' })).toBeNull();
    expect(tree.queryByRole('treeitem', { name: 'Module 2 · Design delivery' })).toBeNull();
    expect(tree.queryByRole('treeitem', { name: 'Project workspace' })).toBeNull();
    expect(tree.queryByRole('treeitem', { name: 'Outside task' })).toBeNull();
    chooseDesktopTask();
    expect(tree.getByRole('treeitem', { name: 'Redesign workspace home and project list' }).getAttribute('aria-selected')).toBe('true');
    expect(tree.getByRole('treeitem', { name: 'Redesign workspace home and project list' }).querySelector('img')?.getAttribute('src')).toBe('/community-templates/dashboard.webp');
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(10);
    expect(dialog.getByRole('button', { name: 'All types 10' }).getAttribute('aria-pressed')).toBe('true');
    expect(dialog.queryByRole('checkbox', { name: /project-details|design-guidelines/ })).toBeNull();
    expect(dialog.queryByRole('button', { name: /Pixso/ })).toBeNull();
    const filters = within(dialog.getByRole('group', { name: 'Design file categories' }));
    expect(filters.getAllByRole('button').map(button => button.textContent)).toEqual([
      'All types 10', 'Pages 2', 'Images 2', 'Documents 1', 'Code 4', 'Other 1',
    ]);
    fireEvent.click(filters.getByRole('button', { name: 'Code 4' }));
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(4);
    fireEvent.click(dialog.getByRole('checkbox', { name: /styles.css Stylesheet/ }));
    expect(dialog.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'unknown' } });
    expect(dialog.getByText(/No results/)).toBeTruthy();
    chooseSourceLocation('November 2026 sprint');
    expect(dialog.queryByRole('group', { name: 'Select deliverable' })).toBeNull();
    expect(dialog.queryByRole('group', { name: 'Design file categories' })).toBeNull();
    expect(dialog.getByRole('list', { name: 'Choose a task' })).toBeTruthy();
    expect(dialog.getAllByRole('listitem')).toHaveLength(2);
    expect(dialog.getByRole('button', { name: /Adapt project details for mobile/ }).querySelector('img')?.getAttribute('src')).toBe(tree.getByRole('treeitem', { name: 'Adapt project details for mobile' }).querySelector('img')?.getAttribute('src'));
    expect((dialog.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    fireEvent.click(dialog.getByRole('button', { name: /Adapt project details for mobile/ }));
    expect(document.activeElement).toBe(dialog.getByRole('searchbox'));
    expect(dialog.getByRole('combobox', { name: 'Reference location: Module 1 · Product design / Desktop' })).toBeTruthy();
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(3);
    expect(dialog.getByRole('button', { name: 'All types 3' }).getAttribute('aria-pressed')).toBe('true');
    expect(dialog.queryByRole('checkbox', { name: /index.html|workspace.ts|README/ })).toBeNull();
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    chooseSourceLocation('December 2026 backlog');
    expect(dialog.getByText('No tasks in this folder')).toBeTruthy();
    expect(dialog.queryByRole('group', { name: 'Select deliverable' })).toBeNull();
    save();
    expect(screen.getByRole('treeitem', { name: 'styles.css' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'styles.css', level: 3 })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('omits path, select-all and name controls, then creates a named file reference that can be renamed in the directory', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(document.activeElement).toBe(dialog.getByRole('searchbox'));
    expect(dialog.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(dialog.queryByRole('checkbox', { name: 'Select current list' })).toBeNull();
    expect(dialog.queryByText(/^Product workspace \/ /)).toBeNull();
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    chooseDesktopTask();
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'src/styles/' } });
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'README' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: /README.md Text/ }));
    chooseSourceLocation('Adapt project details for mobile');
    expect((dialog.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(3);
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    chooseSourceLocation('Redesign workspace home and project list');
    expect((dialog.getByRole('checkbox', { name: /README.md Text/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByRole('checkbox', { name: /README.md Text/ }));
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    chooseSourceLocation('Adapt project details for mobile');
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-details.html HTML page/ }));
    save();
    expect(screen.getByRole('treeitem', { name: 'project-details.html' })).toBeTruthy();
    fireEvent.doubleClick(row('project-details.html'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Mobile project details' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    expect(screen.getByRole('treeitem', { name: 'Mobile project details' })).toBeTruthy();
    expect(screen.getByTitle('project-details.html')).toBeTruthy();
  });

  it('locates the existing source task and category, while project roots only list tasks', () => {
    render(view());
    const trigger = within(screen.getByRole('treeitem', { name: 'Project workspace' })).getByRole('button', { name: 'More actions for Project workspace' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace deliverable' }));
    const dialog = within(screen.getByRole('dialog'));
    const task = within(dialog.getByRole('tree')).getByRole('treeitem', { name: 'Redesign workspace home and project list' });
    expect(task.getAttribute('aria-selected')).toBe('true');
    expect(dialog.getByRole('button', { name: 'Pages 2' }).getAttribute('aria-pressed')).toBe('true');
    expect((dialog.getByRole('radio', { name: /index.html HTML page/ }) as HTMLInputElement).checked).toBe(true);
    chooseSourceLocation('Product workspace');
    expect(dialog.queryByRole('radiogroup')).toBeNull();
    expect(dialog.queryByRole('group', { name: 'Design file categories' })).toBeNull();
    expect(dialog.getAllByRole('listitem')).toHaveLength(3);
    expect(dialog.queryByText('Selected: index.html')).toBeNull();
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'guidelines' } });
    expect(dialog.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(dialog.getByRole('button', { name: /Define base components and guidelines/ }));
    expect(dialog.getAllByRole('radio')).toHaveLength(3);
    expect(dialog.queryByRole('radio', { name: /index.html/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('links a missing source using design file subtypes and reopens its section on replacement', () => {
    const demo = createOverviewDemo(key => en[key]);
    const original = demo.sources.find(source => source.id === 'dashboard')!;
    demo.sources = demo.sources.filter(source => source !== original);
    for (const name of ['card.vue', 'tokens.json', 'draft.sketch.json', 'photo.png', 'brief.pdf']) {
      const fileKind = name === 'photo.png' ? 'image' : name === 'brief.pdf' ? 'pdf' : 'code';
      demo.sources.push({ ...original, id: name, name, path: `assets/${name}`, fileKind, html: undefined });
    }
    sessions.set(JSON.stringify([identity.account, workspaceId]), demo);
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'Link deliverable' }));
    chooseDesktopTask();
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Sketches 1' }));
    expect(dialog.getByRole('radio', { name: /draft.sketch.json Sketch/ })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Documents 2' }));
    expect(dialog.getByRole('radio', { name: /brief.pdf PDF/ })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Images 3' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Raster 1' }));
    expect(dialog.getAllByRole('radio')).toHaveLength(1);
    expect(dialog.getByRole('radio', { name: /photo.png Image/ })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Code 6' }));
    const code = within(dialog.getByRole('group', { name: 'Code' }));
    expect(code.getAllByRole('button').map(button => button.textContent)).toEqual([
      'All 6', 'Scripts 2', 'Vue 1', 'Stylesheet 2', 'JSON 1',
    ]);
    fireEvent.click(code.getByRole('button', { name: 'JSON 1' }));
    expect(dialog.getAllByRole('radio')).toHaveLength(1);
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'assets/' } });
    expect(dialog.getByRole('button', { name: 'Code 2', pressed: true })).toBeTruthy();
    expect(code.getByRole('button', { name: 'Scripts 0' })).toBeTruthy();
    expect(code.getByRole('button', { name: 'JSON 1', pressed: true })).toBeTruthy();
    fireEvent.click(dialog.getByRole('radio', { name: /tokens.json JSON · assets\/tokens.json/ }));
    save();
    menu('Project workspace', 'Replace deliverable');
    expect(screen.getByRole('button', { name: 'Code 6', pressed: true })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /tokens.json JSON/, checked: true })).toBeTruthy();
  });

  it('selects files individually across tasks and categories and creates one reference per file', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('(Selected: 0)')).toBeTruthy();
    expect(dialog.getByRole('group', { name: 'Select deliverable (Selected: 0)' })).toBeTruthy();
    chooseDesktopTask();
    fireEvent.click(dialog.getByRole('button', { name: 'Code 4' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Stylesheet 2' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /styles.css Stylesheet/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /tokens.css Stylesheet/ }));
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    expect(dialog.getByText('(Selected: 2)')).toBeTruthy();
    expect(dialog.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Pages 2' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html HTML page/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html HTML page/ }));
    expect(dialog.getByText('(Selected: 4)')).toBeTruthy();
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'project-list' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html HTML page/ }));
    expect((dialog.getByRole('checkbox', { name: /project-list.html HTML page/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Clear search' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html HTML page/ }));
    expect(dialog.getByText('(Selected: 2)')).toBeTruthy();
    chooseSourceLocation('Adapt project details for mobile');
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-details.html HTML page/ }));
    expect(dialog.getByText('(Selected: 3)')).toBeTruthy();
    expect((dialog.getByRole('checkbox', { name: /project-details.html HTML page/ }) as HTMLInputElement).checked).toBe(true);
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    save();
    for (const name of ['styles.css', 'tokens.css', 'project-details.html']) expect(screen.getByRole('treeitem', { name }).getAttribute('aria-level')).toBe('3');
    expect(screen.getByText('7 deliverable references')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adds multiple files to a folder without replacing its existing references', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    fireEvent.click(screen.getByRole('combobox', { name: /Reference location/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Module 2 · Design delivery' }));
    chooseDesktopTask();
    fireEvent.click(screen.getByRole('checkbox', { name: /index.html HTML page/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /project-list.html HTML page/ }));
    save();
    expect(screen.getByTitle('index.html')).toBeTruthy();
    expectTreePath('Module 2 · Design delivery / project-list.html');
    expect(screen.getByRole('treeitem', { name: 'Project workspace' })).toBeTruthy();
    expect(screen.getByText('6 deliverable references')).toBeTruthy();
  });

  it('unchecks or cancels selected files without creating references', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    chooseDesktopTask();
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html HTML page/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html HTML page/ }));
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html HTML page/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html HTML page/ }));
    expect(fileChoices().getAllByRole('checkbox').some(input => (input as HTMLInputElement).checked)).toBe(false);
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html HTML page/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('4 deliverable references')).toBeTruthy();
    expect(screen.queryByRole('treeitem', { name: 'index.html' })).toBeNull();
  });

  it.each(['Desktop', 'Project workspace'])('opens the %s menu by right click without a Move entry', name => {
    render(view());
    select('Design guidelines');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 222, clientY: 180 });
    fireEvent(row(name), event);
    expect(event.defaultPrevented).toBe(true);
    const panel = screen.getByRole('menu', { name });
    expect(panel.style.left).toBe('222px');
    expect(panel.style.top).toBe('180px');
    expect(screen.getByRole('treeitem', { name }).getAttribute('aria-selected')).toBe('true');
    expect(within(panel).queryByRole('menuitem', { name: 'Move' })).toBeNull();
    if (name === 'Desktop') {
      expect(within(panel).getByRole('menuitem', { name: 'Ungroup folder' })).toBeTruthy();
      expect(within(panel).getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
    } else expect(within(panel).queryByRole('menuitem', { name: 'Ungroup folder' })).toBeNull();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('treeitem', { name }));
  });

  it('ungroups nested and root folders while keeping descendant files and references', () => {
    render(view());
    menu('Desktop', 'Ungroup folder');
    expect(screen.queryByRole('treeitem', { name: 'Desktop' })).toBeNull();
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Project workspace');
    expect(screen.getByTitle('index.html')).toBeTruthy();
    menu('Module 1 · Product design', 'Ungroup folder');
    expect(screen.queryByRole('treeitem', { name: 'Module 1 · Product design' })).toBeNull();
    expect(screen.getAllByRole('treeitem').filter(item => item.getAttribute('aria-level') === '1').map(item => item.getAttribute('aria-label'))).toEqual(['Project workspace', 'Mobile', 'Module 2 · Design delivery']);
    select('Mobile interaction design');
    expectTreePath('Mobile / Mobile interaction design');
    expect(screen.getByText('4 deliverable references')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the folder and all its contents when ungrouping would create duplicate names', () => {
    render(view());
    menu('Module 2 · Design delivery', 'Rename');
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Mobile' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    menu('Module 1 · Product design', 'Ungroup folder');
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    expect(screen.getByRole('treeitem', { name: 'Module 1 · Product design' })).toBeTruthy();
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Desktop / Project workspace');
    expect(screen.getByText('4 deliverable references')).toBeTruthy();
  });

  it('labels folder deletion as Delete and retains the source deliverables', () => {
    render(view());
    menu('Module 1 · Product design', 'Delete');
    expect(screen.getByRole('heading', { name: 'Delete' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('treeitem', { name: 'Module 1 · Product design' })).toBeNull();
    expect(screen.getByText('2 deliverable references')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    chooseDesktopTask();
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(10);
  });

  it('wraps the selected folder or reference in a numbered folder at its original position', () => {
    render(view());
    expect(screen.queryByText(/Frontend demo/)).toBeNull();
    select('Module 2 · Design delivery');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('treeitem', { name: 'Folder 1' }).getAttribute('aria-level')).toBe('1');
    expect(screen.getByRole('treeitem', { name: 'Module 2 · Design delivery' }).getAttribute('aria-level')).toBe('2');
    expect(screen.getAllByRole('treeitem').filter(item => item.getAttribute('aria-level') === '1').map(item => item.getAttribute('aria-label'))).toEqual(['Module 1 · Product design', 'Folder 1']);
    select('Design guidelines');
    expectTreePath('Folder 1 / Module 2 · Design delivery / Design guidelines');
    select('Folder 1');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    select('Design guidelines');
    expectTreePath('Folder 2 / Folder 1 / Module 2 · Design delivery / Design guidelines');
    select('Project workspace');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    expect(screen.getByRole('treeitem', { name: 'Folder 3' }).getAttribute('aria-selected')).toBe('true');
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Desktop / Folder 3 / Project workspace');
    expect(screen.getByTitle('index.html').getAttribute('sandbox')).toBe('');
    expect(screen.getByText('4 deliverable references')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('also wraps the folder targeted by its menu while retaining its complete subtree', () => {
    render(view());
    select('Design guidelines');
    menu('Desktop', 'New folder');
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Folder 1 / Desktop / Project workspace');
    select('Mobile interaction design');
    expectTreePath('Module 1 · Product design / Mobile / Mobile interaction design');
  });

  it('renames folders and references inline on double click, saving on Enter or blur', () => {
    render(view());
    fireEvent.doubleClick(row('Desktop'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const editor = screen.getByRole('textbox', { name: 'Rename' });
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: '  Web app  ' } });
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
    expect(screen.getByRole('textbox', { name: 'Rename' })).toBe(editor);
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: 'Rename' })).toBeNull();
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Web app / Project workspace');
    fireEvent.doubleClick(row('Project workspace'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Home screen' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Rename' }));
    expect(screen.getByRole('treeitem', { name: 'Home screen' })).toBeTruthy();
    expectTreePath('Module 1 · Product design / Web app / Home screen');
  });

  it('retains invalid rename input, cancels with Escape, and skips occupied automatic names', () => {
    render(view());
    fireEvent.doubleClick(row('Design guidelines'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Interaction notes' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Rename' }));
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    expect((screen.getByRole('textbox', { name: 'Rename' }) as HTMLInputElement).value).toBe('Interaction notes');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Escape' });
    expect(screen.getByRole('treeitem', { name: 'Design guidelines' })).toBeTruthy();
    select('Module 2 · Design delivery');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    menu('Folder 1', 'Rename');
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Folder 3' } });
    // A new-folder click must also retain the pending rename if blur has not fired yet.
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    select('Design guidelines');
    expectTreePath('Folder 2 / Folder 3 / Module 2 · Design delivery / Design guidelines');
    const transfer = beginDrag('Folder 3');
    const root = screen.getByText('Drop here to move to root');
    fireEvent.dragOver(root, { dataTransfer: transfer });
    fireEvent.drop(root, { dataTransfer: transfer });
    select('Module 1 · Product design');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    expect(screen.getByRole('treeitem', { name: 'Folder 4' })).toBeTruthy();
    select('Project workspace');
    expectTreePath('Folder 4 / Module 1 · Product design / Desktop / Project workspace');
  });

  it('moves references and complete folder subtrees by drag, including back to root', () => {
    render(view());
    drag('Project workspace', row('Module 2 · Design delivery'));
    expectTreePath('Module 2 · Design delivery / Project workspace');
    drag('Module 1 · Product design', row('Module 2 · Design delivery'));
    select('Mobile interaction design');
    expectTreePath('Module 2 · Design delivery / Module 1 · Product design / Mobile / Mobile interaction design');
    const transfer = beginDrag('Module 1 · Product design');
    const root = screen.getByText('Drop here to move to root');
    fireEvent.dragOver(root, { dataTransfer: transfer });
    fireEvent.drop(root, { dataTransfer: transfer });
    select('Mobile interaction design');
    expectTreePath('Module 1 · Product design / Mobile / Mobile interaction design');
    // Dropping onto a reference moves into its containing directory.
    drag('Design guidelines', row('Mobile interaction design'));
    expectTreePath('Module 1 · Product design / Mobile / Design guidelines');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects drag cycles and same-name collisions without changing the source hierarchy', () => {
    render(view());
    const cycle = beginDrag('Module 1 · Product design');
    fireEvent.dragOver(row('Desktop'), { dataTransfer: cycle });
    expect(cycle.dropEffect).toBe('none');
    fireEvent.drop(row('Desktop'), { dataTransfer: cycle });
    expect(screen.getByRole('alert').textContent).toContain('descendants');
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Desktop / Project workspace');
    select('Module 2 · Design delivery');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    fireEvent.doubleClick(row('Folder 1'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Desktop' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    const original = screen.getAllByRole('treeitem', { name: 'Desktop' })[0]!.querySelector('[data-tree-row]')!;
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(original, { dataTransfer: transfer });
    const root = screen.getByText('Drop here to move to root');
    fireEvent.dragOver(root, { dataTransfer: transfer });
    fireEvent.drop(root, { dataTransfer: transfer });
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    select('Project workspace');
    expectTreePath('Module 1 · Product design / Desktop / Project workspace');
  });

  it('marks before/after insertion positions and reorders at the displayed line', () => {
    render(view());
    const target = row('Interaction notes');
    target.getBoundingClientRect = () => ({ top: 100, bottom: 140, left: 0, right: 260, width: 260, height: 40, x: 0, y: 100, toJSON: () => ({}) });
    const before = beginDrag('Design guidelines');
    dragAt('dragover', target, before, 102);
    expect(target.getAttribute('data-drop-position')).toBe('before');
    expect(target.hasAttribute('data-drop-target')).toBe(false);
    dragAt('drop', target, before, 102);
    let group = screen.getByRole('treeitem', { name: 'Module 2 · Design delivery' }).querySelector<HTMLElement>('[role="group"]')!;
    expect(within(group).getAllByRole('treeitem').map(item => item.getAttribute('aria-label'))).toEqual(['Design guidelines', 'Interaction notes']);
    const after = beginDrag('Design guidelines');
    dragAt('dragover', target, after, 138);
    expect(target.getAttribute('data-drop-position')).toBe('after');
    dragAt('drop', target, after, 138);
    group = screen.getByRole('treeitem', { name: 'Module 2 · Design delivery' }).querySelector<HTMLElement>('[role="group"]')!;
    expect(within(group).getAllByRole('treeitem').map(item => item.getAttribute('aria-label'))).toEqual(['Interaction notes', 'Design guidelines']);
    expect(target.hasAttribute('data-drop-position')).toBe(false);
  });

  it('keeps folder-center highlighting separate from folder-edge insertion', () => {
    render(view());
    const target = row('Module 2 · Design delivery');
    target.getBoundingClientRect = () => ({ top: 100, bottom: 140, left: 0, right: 260, width: 260, height: 40, x: 0, y: 100, toJSON: () => ({}) });
    const transfer = beginDrag('Project workspace');
    dragAt('dragover', target, transfer, 102);
    expect(target.getAttribute('data-drop-position')).toBe('before');
    dragAt('dragover', target, transfer, 120);
    expect(target.hasAttribute('data-drop-position')).toBe(false);
    expect(target.getAttribute('data-drop-target')).toBe('true');
    dragAt('drop', target, transfer, 120);
    expectTreePath('Module 2 · Design delivery / Project workspace');
    expect(target.hasAttribute('data-drop-target')).toBe(false);
  });

  it.each(['Desktop', 'Project workspace'])('shows the complete %s name in the shared action tooltip', name => {
    render(<>{view()}<TooltipLayer /></>);
    const fullName = `${name} — A complete name that exceeds the width of the directory column`;
    fireEvent.doubleClick(row(name));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: fullName } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    const label = within(screen.getByRole('treeitem', { name: fullName })).getByText(fullName);
    Object.defineProperties(label, { scrollWidth: { configurable: true, value: 600 }, clientWidth: { configurable: true, value: 120 } });
    fireEvent.pointerOver(label);
    expect(screen.getByRole('tooltip').textContent).toBe(fullName);
    expect(screen.getByRole('tooltip').className).toBe('od-tooltip-layer');
    fireEvent.pointerOut(label);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each(['Desktop', 'Project workspace'])('only shows a tooltip for %s when its rendered width overflows', name => {
    render(<>{view()}<TooltipLayer /></>);
    const label = within(screen.getByRole('treeitem', { name })).getByText(name);
    Object.defineProperties(label, { scrollWidth: { configurable: true, value: 120 }, clientWidth: { configurable: true, value: 120 } });
    fireEvent.pointerOver(label);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerOut(label);
    Object.defineProperty(label, 'clientWidth', { configurable: true, value: 80 });
    fireEvent.pointerOver(label);
    expect(screen.getByRole('tooltip').textContent).toBe(name);
    fireEvent.pointerOut(label);
    Object.defineProperty(label, 'clientWidth', { configurable: true, value: 160 });
    fireEvent.pointerOver(label);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('replaces and deletes only a reference, retaining all available source deliverables', () => {
    const { container } = render(view());
    menu('Project workspace', 'Replace deliverable');
    chooseSourceLocation('Design system');
    chooseSourceLocation('Define base components and guidelines');
    fireEvent.click(screen.getByRole('radio', { name: /design-guidelines.md/ }));
    save();
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('heading', { name: 'design-guidelines.md' })).toBeTruthy();
    menu('Project workspace', 'Remove reference');
    expect(screen.getByText(/source deliverable is preserved/i)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('treeitem', { name: 'Project workspace' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    chooseDesktopTask();
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(10);
    expect(screen.getByRole('checkbox', { name: /index.html/ })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('omits the source filter and keeps ancestor directories visible while searching', () => {
    render(view());
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search files or folders' }), { target: { value: 'unknown' } });
    expect(screen.getByText('No matching files or folders.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Mobile' } });
    expect(screen.getAllByRole('treeitem')).toHaveLength(5);
    expect(screen.getByRole('treeitem', { name: 'Module 1 · Product design' })).toBeTruthy();
    expect(screen.getByRole('treeitem', { name: 'Module 2 · Design delivery' })).toBeTruthy();
    expect(screen.getByRole('treeitem', { name: 'Interaction notes' })).toBeTruthy();
  });

  it('keeps task and original file navigation entries after alias renaming, deferring navigation without mock dialogs or requests', () => {
    const { container } = render(view());
    const preview = within(screen.getByRole('region', { name: 'Deliverable preview' }));
    expect(preview.getByText('Original file name:')).toBeTruthy();
    expect(preview.getByRole('button', { name: 'index.html' })).toBeTruthy();
    expect(preview.queryByText('Module 1 · Product design / Desktop / Project workspace')).toBeNull();
    expect(preview.queryByRole('button', { name: 'Replace deliverable' })).toBeNull();
    const html = container.querySelector('iframe')?.getAttribute('srcdoc');
    menu('Project workspace', 'Rename');
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Homepage preview' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    expect(preview.getByRole('heading', { name: 'Homepage preview' })).toBeTruthy();
    expect(preview.getByRole('button', { name: 'index.html' })).toBeTruthy();
    const trigger = preview.getByRole('button', { name: 'Redesign workspace home and project list' });
    fireEvent.click(trigger);
    fireEvent.click(preview.getByRole('button', { name: 'index.html' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toBe(html);
    select('Mobile interaction design');
    fireEvent.click(preview.getByRole('button', { name: 'Adapt project details for mobile' }));
    expect(preview.getByRole('button', { name: 'project-details.html' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    select('Homepage preview');
    fireEvent.click(preview.getByRole('button', { name: 'Redesign workspace home and project list' }));
    expect(preview.getByRole('button', { name: 'index.html' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

});


describe('connected project overview', () => {
  const url = '/api/hdw/api/workspaces/overview-live/overview';
  const item = { id: 'ref', kind: 'reference', parentId: null, name: 'Home page', sourceId: 'source', linkedAt: 1 };
  const source = { id: 'source', taskId: 'task', conversation: 'Homepage task', name: 'index.html',
    path: 'pages/index.html', updated: true, updatedAt: 10000, fileKind: 'html', preview: 'html' };
  function connected(onOpenSource = vi.fn()) {
    return <I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="overview-live" onOpenSource={onOpenSource} /></I18nProvider>;
  }

  it('uses the task comment panel and shares the referenced file comments in both directions', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'overview-member' });
    const commentsUrl = '/api/projects/task/conversations/local-conversation/comments';
    const html = '<html><head><link rel="stylesheet" href="../styles.css">'
      + '<link rel="stylesheet" href="https://example.test/external.css">'
      + '<link rel="stylesheet" href="./authored.css" crossorigin="use-credentials"></head>'
      + '<body><h1 data-od-id="hero">Home</h1></body></html>';
    const comments: PreviewComment[] = [];
    const target = {
      filePath: source.path, elementId: 'hero', selector: 'h1', label: 'Home', text: 'Home', htmlHint: '<h1>',
      position: { x: 40, y: 30, width: 200, height: 100 },
    };
    const streams = new Set<EventTarget>();
    class CommentEventSource extends EventTarget {
      constructor() { super(); streams.add(this); }
      close() { streams.delete(this); }
    }
    vi.stubGlobal('EventSource', CommentEventSource);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const pathname = new URL(String(input), window.location.origin).pathname;
      if (pathname === url) return Response.json({
        items: [item], revision: 1, role: 'member', canEdit: false, folderSequence: 0,
        sources: [{ ...source, publishedVersion: 3 }],
      });
      if (pathname === '/api/projects/task') return Response.json({ project: { id: 'task', name: source.conversation } });
      if (pathname === '/api/projects/task/conversations') return Response.json({ conversations: [{ id: 'local-conversation' }] });
      if (pathname === '/api/projects/task/files') return Response.json({
        files: [{ name: source.path, kind: 'html', mime: 'text/html', size: html.length, mtime: source.updatedAt }],
      });
      if (pathname === '/api/projects/task/preview-url') return Response.json({
        url: '/api/projects/task/preview/comment-scope/pages/index.html', file: source.path,
        iframeSandbox: 'allow-scripts', expiresAt: Date.now() + 60_000,
        csp: "script-src 'self' 'unsafe-inline'; sandbox allow-scripts",
        publishedEntryRevision: { mtime: source.updatedAt, size: html.length }, publishedSource: html,
      });
      if (pathname.endsWith('/raw/pages/index.html') || pathname.endsWith('/files/pages/index.html')) return new Response(html);
      if (pathname === commentsUrl) {
        if (init?.method !== 'POST') return Response.json({ comments });
        const body = JSON.parse(String(init.body)) as PreviewCommentUpsertRequest;
        const comment = {
          ...body.target, id: `comment-${comments.length + 1}`, projectId: 'task', conversationId: 'local-conversation',
          note: body.note, status: 'open' as const, createdAt: Date.now(), updatedAt: Date.now(),
          authorMemberId: context.workspaceMemberId, parentId: body.parentId,
        };
        comments.push(comment);
        for (const stream of streams) stream.dispatchEvent(new MessageEvent('comment-changed', {
          data: JSON.stringify({ type: 'comment-changed', projectId: 'task' }),
        }));
        return Response.json({ comment });
      }
      return new Response(null, { status: 404 });
    });

    await upsertPreviewComment('task', 'local-conversation', { target, note: 'Existing task comment' }, context);
    await upsertPreviewComment('task', 'local-conversation', {
      target: { ...target, filePath: 'other.html' }, note: 'Other file comment',
    }, context);
    comments.push({ ...comments[0]!, id: 'resolved-comment', status: 'resolved' });
    await upsertPreviewComment('task', 'local-conversation', {
      target, note: 'Reply', parentId: comments[0]!.id,
    }, context);
    const actions = document.createElement('div');
    const { container } = render(<I18nProvider initial="en">
      <WorkspaceOverviewPanel workspaceId={context.workspaceId} workspaceContext={context} commentActionsTarget={actions} />
    </I18nProvider>);
    const toolbar = within(actions);
    const open = await toolbar.findByRole('button', { name: 'Open comments (1)' });
    expect(open.textContent).toBe('1');
    expect(screen.queryByTestId('comment-side-panel')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input) === '/api/projects/task/files')).toBe(true);
    await act(async () => {
      await upsertPreviewComment('task', 'local-conversation', { target, note: 'Comment before opening' }, context);
    });
    await toolbar.findByRole('button', { name: 'Open comments (2)' });
    const initialFrame = await waitFor(() => {
      const frame = container.querySelector('iframe');
      expect(frame?.getAttribute('srcdoc')).toContain('data-od-id="hero"');
      return frame!;
    });
    const { src, srcdoc } = initialFrame;
    expect(srcdoc.includes(`var artifactSourceRevision = "${previewCommentSourceRevision(html)}"`)).toBe(true);
    fireEvent.load(initialFrame);
    fireEvent.click(open);
    const panel = within(await screen.findByTestId('comment-side-panel'));
    expect(await panel.findByText('Existing task comment')).toBeTruthy();
    expect(panel.queryByText('Other file comment')).toBeNull();

    await act(async () => {
      await upsertPreviewComment('task', 'local-conversation', { target, note: 'New task comment' }, context);
    });
    expect(await panel.findByText('New task comment')).toBeTruthy();

    const frame = await waitFor(() => {
      const preview = container.querySelector<HTMLIFrameElement>('[data-testid="artifact-preview-frame"]');
      expect(preview?.getAttribute('srcdoc')).toContain('data-od-id="hero"');
      return preview!;
    });
    expect(frame).toBe(initialFrame);
    expect(frame.src).toBe(src);
    expect(frame.srcdoc).toBe(srcdoc);
    const previewDocument = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
    expect(previewDocument.querySelector('link[href="../styles.css"]')?.getAttribute('crossorigin')).toBe('anonymous');
    expect(previewDocument.querySelector('link[href="https://example.test/external.css"]')?.hasAttribute('crossorigin')).toBe(false);
    expect(previewDocument.querySelector('link[href="./authored.css"]')?.getAttribute('crossorigin')).toBe('use-credentials');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.click(panel.getByText('Existing task comment'));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
      type: 'od:comment-focus', commentId: comments[0]!.id,
    }), '*'));
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { ...target, type: 'od:comment-target', style: {}, selectionKind: 'element' },
      }));
    });
    fireEvent.change(await screen.findByTestId('comment-popover-input'), { target: { value: 'From overview' } });
    fireEvent.click(screen.getByTestId('comment-popover-save'));
    expect(await panel.findByText('From overview')).toBeTruthy();
    expect(await fetchPreviewComments('task', 'local-conversation', context)).toEqual(expect.arrayContaining([
      expect.objectContaining({ filePath: source.path, elementId: 'hero', note: 'From overview' }),
    ]));

    fireEvent.click(toolbar.getByRole('button', { name: 'Close comments (4)' }));
    expect(screen.queryByTestId('comment-side-panel')).toBeNull();
    expect(toolbar.getByRole('button', { name: 'Open comments (4)' }).textContent).toBe('4');
    expect(screen.getByTestId('artifact-preview-frame')).toBe(initialFrame);
    expect(frame.src).toBe(src);
    expect(frame.srcdoc).toBe(srcdoc);

    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od:preview-open-file', fileName: 'pages/details.html', search: '?view=1', hash: '#details' },
      }));
    });
    const linkedFrame = screen.getByTestId('artifact-preview-frame');
    expect(linkedFrame).toHaveAttribute('src', `${window.location.origin}/api/projects/task/preview/comment-scope/pages/details.html?view=1#details`);
    fireEvent.click(toolbar.getByRole('button', { name: 'Open comments (4)' }));
    expect(screen.getByTestId('artifact-preview-frame')).toBe(linkedFrame);
  });

  it('keeps comments closed when returning to a retained fullscreen preview', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'overview-member' });
    const details = { ...item, id: 'details', name: 'Details', sourceId: 'details-source' };
    const detailsSource = { ...source, id: details.sourceId, name: 'details.html', path: 'pages/details.html' };
    const html = '<html><body><h1>Home</h1></body></html>';
    vi.mocked(fetch).mockImplementation(async input => {
      const pathname = new URL(String(input), window.location.origin).pathname;
      if (pathname === url) return Response.json({
        items: [item, details], revision: 1, role: 'member', canEdit: false, folderSequence: 0,
        sources: [{ ...source, publishedVersion: 3 }, detailsSource],
      });
      if (pathname === '/api/projects/task') return Response.json({ project: { id: 'task', name: source.conversation } });
      if (pathname === '/api/projects/task/conversations') return Response.json({ conversations: [{ id: 'local-conversation' }] });
      if (pathname === '/api/projects/task/files') return Response.json({
        files: [{ name: source.path, kind: 'html', mime: 'text/html', size: html.length, mtime: source.updatedAt }],
      });
      if (pathname === '/api/projects/task/preview-url') return Response.json({
        url: '/api/projects/task/preview/fullscreen-comment-scope/pages/index.html', file: source.path,
        iframeSandbox: 'allow-scripts', expiresAt: Date.now() + 60_000,
        csp: "script-src 'self' 'unsafe-inline'; sandbox allow-scripts",
        publishedEntryRevision: { mtime: source.updatedAt, size: html.length }, publishedSource: html,
      });
      if (pathname.endsWith('/comments')) return Response.json({ comments: [] });
      if (pathname.endsWith('.html')) return new Response(html);
      return new Response(null, { status: 404 });
    });

    const header = document.createElement('header');
    header.setAttribute('data-preview-header', '');
    const actions = header.appendChild(document.createElement('div'));
    render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId={context.workspaceId} workspaceContext={context}
      fullscreen commentActionsTarget={actions} /></I18nProvider>);
    const toolbar = within(actions);
    const frame = await waitFor(() => {
      const frame = screen.getByTestId('artifact-preview-frame');
      expect(frame.getAttribute('srcdoc')).toContain('>Home</h1>');
      return frame;
    });
    fireEvent.load(frame);
    const initialToggle = toolbar.getByRole('button', { name: 'Open comments' });
    const initialClassName = initialToggle.className;
    fireEvent.click(initialToggle);
    await screen.findByTestId('comment-side-panel');
    expect(toolbar.getByRole('button', { name: 'Close comments' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toolbar.getByRole('button', { name: 'Close comments' }));

    select('Details');
    expect(toolbar.getByRole('button', { name: 'Open comments' })).toHaveAttribute('aria-pressed', 'false');
    select('Home page');
    const returnedToggle = toolbar.getByRole('button', { name: 'Open comments' });
    expect(returnedToggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('comment-side-panel')).toBeNull();
    expect(returnedToggle.className).toBe(initialClassName);

    fireEvent.click(returnedToggle);
    expect(await screen.findByTestId('comment-side-panel')).toBeVisible();
  });

  it('loads source content, uses the referenced file base, and persists a rename across remount', async () => {
    let items = [item];
    let revision = 1;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === url && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        expect(body.revision).toBe(revision);
        items = body.items;
        revision++;
      }
      if (input === url) return Response.json({ items, revision, role: 'admin', canEdit: true, folderSequence: 0, sources: [source] });
      if (input === `${url}/references/ref/content/pages/index.html`) return new Response('<base href="https://invalid.test/"><link href="layout.css" rel="stylesheet"><main>Live preview</main>');
      throw new Error(String(input));
    });
    const open = vi.fn();
    const first = render(connected(open));
    await screen.findByRole('treeitem', { name: 'Home page' });
    const frame = await screen.findByTitle('index.html');
    await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('/references/ref/content/pages/index.html'));
    expect(frame.getAttribute('srcdoc')).not.toContain('invalid.test');
    expect(frame.getAttribute('sandbox')).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'index.html' }));
    expect(open).toHaveBeenCalledWith('task', 'Homepage task', 'pages/index.html');
    fireEvent.doubleClick(row('Home page'));
    const input = screen.getByRole('textbox', { name: 'Rename' });
    fireEvent.change(input, { target: { value: 'Renamed reference' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(revision).toBe(2));
    first.unmount();
    render(connected());
    await screen.findByRole('treeitem', { name: 'Renamed reference' });
  });

  it('runs a published script-based page when the local snapshot is unavailable', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'overview-member', role: 'member' });
    vi.mocked(fetch).mockImplementation(async input => {
      const request = String(input);
      if (request === url) return Response.json({
        items: [item], revision: 1, role: 'member', canEdit: false, folderSequence: 0,
        sources: [{ ...source, path: 'custom-output/index.html', publishedVersion: 3 }],
      });
      if (request.startsWith('/api/projects/task/preview-url?')) return new Response(null, { status: 409 });
      if (request === `${url}/references/ref/content/custom-output/index.html`) {
        return new Response('<main id="app"></main><script>document.querySelector("#app").textContent = "Built app";</script>');
      }
      throw new Error(request);
    });
    render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="overview-live" workspaceContext={context} /></I18nProvider>);

    const frame = await screen.findByTitle('index.html');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const document = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html');
    expect(document.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(document.head.querySelector('[data-od-sandbox-shim]')).not.toBeNull();
    expect(document.body.querySelector('script')?.textContent).toContain('Built app');
    expect(document.head.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("script-src 'unsafe-inline'");
  });

  it('reloads the directory and preview when switching projects or accounts', async () => {
    const otherUrl = '/api/hdw/api/workspaces/overview-other/overview';
    const contentPath = '/references/ref/content/pages/index.html';
    const overview = { items: [item], revision: 2, role: 'admin', canEdit: true, folderSequence: 0, sources: [source] };
    const fetcher = vi.mocked(fetch).mockImplementation(async input => {
      const scope = String(input).startsWith(otherUrl) ? 'other project'
        : identity.account === 'another-account' ? 'other account' : 'original project';
      if (input === url || input === otherUrl) return Response.json({
        ...overview, revision: scope === 'original project' ? 2 : 1, items: [{ ...item, name: scope }],
      });
      if (input === url + contentPath || input === otherUrl + contentPath) return new Response(`<main>${scope} preview</main>`);
      throw new Error(String(input));
    });
    const panel = (id = 'overview-live') => <I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId={id} /></I18nProvider>;
    const { rerender } = render(panel());

    async function expectOverview(scope: string, endpoint: string) {
      expect(await screen.findByRole('treeitem', { name: scope })).toBeTruthy();
      await waitFor(() => expect(screen.getByTitle('index.html').getAttribute('srcdoc')).toContain(`<main>${scope} preview</main>`));
      expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ signal: expect.any(AbortSignal) }));
      expect(fetcher).toHaveBeenCalledWith(endpoint + contentPath, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    }

    await expectOverview('original project', url);
    fetcher.mockClear();
    rerender(panel('overview-other'));
    expect(screen.queryByRole('treeitem', { name: 'original project' })).toBeNull();
    expect(screen.queryByTitle('index.html')).toBeNull();
    await expectOverview('other project', otherUrl);

    rerender(panel());
    await expectOverview('original project', url);
    fetcher.mockClear();
    identity.account = 'another-account';
    rerender(panel());
    expect(screen.queryByRole('treeitem', { name: 'original project' })).toBeNull();
    expect(screen.queryByTitle('index.html')).toBeNull();
    await expectOverview('other account', url);
  });

  it('shows the stored task thumbnail and uses a default cover for missing or broken thumbnails', async () => {
    const coverDigest = 'a'.repeat(64);
    vi.mocked(fetch).mockImplementation(async input => {
      if (input === url) return Response.json({ items: [item], revision: 1, role: 'admin', canEdit: true, folderSequence: 0, sources: [source] });
      if (input === `${url}/sources`) return Response.json({ nodes: [
        { id: 'task', name: 'Homepage task', kind: 'conversation', parentId: null, coverDigest },
        { id: 'notes', name: 'Notes task', kind: 'conversation', parentId: null, coverDigest: null },
      ] });
      if (input === `${url}/sources/task`) return Response.json({ sources: [source] });
      if (input === `${url}/references/ref/content/pages/index.html`) return new Response('<main>Homepage</main>');
      throw new Error(String(input));
    });

    render(connected());
    await screen.findByRole('treeitem', { name: 'Home page' });
    menu('Home page', 'Replace deliverable');
    await screen.findByRole('radio', { name: /index.html/ });
    const tree = within(screen.getByRole('tree', { name: 'Project folders and tasks' }));
    const task = tree.getByRole('treeitem', { name: 'Homepage task' });
    const cover = task.querySelector('img');
    expect(cover?.getAttribute('src')).toBe(`/api/hdw/api/community/cover/${coverDigest}?variant=thumbnail`);
    const notes = tree.getByRole('treeitem', { name: 'Notes task' });
    expect(notes.querySelector('img')).toBeNull();
    expect(within(notes).getByText('N')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.error(cover!);
    expect(task.querySelector('img')).toBeNull();
    expect(within(task).getByText('H')).toHaveAttribute('aria-hidden', 'true');
  });

  it('matches page covers by task and full path in All types and Pages', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'overview-member', role: 'admin' });
    const thumbnails = { 'pages/index.html': 'data:image/png;base64,AA==', 'person-detail/index.html': 'data:image/png;base64,AQ==' };
    vi.mocked(fetch).mockImplementation(async input => {
      if (input === url) return Response.json({ items: [], sources: [], revision: 1, role: 'admin', canEdit: true, folderSequence: 0 });
      if (input === `${url}/sources`) return Response.json({ nodes: [
        { id: 'task', name: 'Homepage task', kind: 'conversation', parentId: null },
      ] });
      if (input === `${url}/sources/task`) return Response.json({ sources: [
        source, { ...source, id: 'detail', path: 'person-detail/index.html' },
        { ...source, id: 'notes', name: 'notes.md', path: 'notes.md', fileKind: 'text', preview: 'text' },
      ] });
      if (String(input).startsWith('/api/projects/task/files/html-thumbnails?')) return Response.json({ thumbnails });
      throw new Error(String(input));
    });
    render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="overview-live" workspaceContext={context} /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'New reference' }));
    fireEvent.click(await screen.findByRole('button', { name: /Homepage task/ }));
    const cover = (path: string) => screen.getByText(`HTML page · ${path}`).closest('label')!.querySelector('img');
    await waitFor(() => expect(cover(source.path)).toHaveAttribute('src', thumbnails['pages/index.html']));
    expect(fetch).toHaveBeenCalledWith('/api/projects/task/files/html-thumbnails?files=pages%2Findex.html&files=person-detail%2Findex.html',
      expect.objectContaining({ headers: expect.objectContaining({ 'x-od-workspace-id': 'overview-live' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Pages 2' }));
    const detail = cover('person-detail/index.html');
    expect(detail).toHaveAttribute('src', thumbnails['person-detail/index.html']);
    fireEvent.error(detail!);
    expect(cover('person-detail/index.html')).toBeNull();
    expect(cover(source.path)).toHaveAttribute('src', thumbnails['pages/index.html']);
  });

  it('previews a newly linked HTML file after the reference is saved', async () => {
    const state = { items: [], revision: 0, role: 'admin', canEdit: true, folderSequence: 0, sources: [] };
    let finishSave!: (response: Response) => void;
    const saving = new Promise<Response>(resolve => { finishSave = resolve; });
    let savedItems: unknown[] = [];
    let persisted = false;
    const preview = vi.fn(() => persisted
      ? new Response('<main>Linked page</main>')
      : Response.json({ error: 'NOT_FOUND' }, { status: 404 }));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === url && init?.method === 'PUT') {
        savedItems = JSON.parse(String(init.body)).items;
        return saving;
      }
      if (input === url) return Response.json(state);
      if (input === `${url}/sources`) return Response.json({ nodes: [{ id: 'task', name: 'Homepage task', kind: 'conversation', parentId: null }] });
      if (input === `${url}/sources/task`) return Response.json({ sources: [source] });
      if (String(input).endsWith('/content/pages/index.html')) return preview();
      throw new Error(String(input));
    });

    render(connected());
    fireEvent.click(await screen.findByRole('button', { name: 'New reference' }));
    fireEvent.click(await screen.findByRole('button', { name: /Homepage task/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /index.html/ }));
    await act(async () => { save(); });
    expect(within(screen.getByRole('region', { name: 'Deliverable preview' })).getByRole('status', { name: 'Loading…' })).toBeTruthy();
    await act(async () => {
      persisted = true;
      finishSave(Response.json({ ...state, items: savedItems, revision: 1, sources: [source] }));
    });

    const frame = screen.getByTitle('index.html');
    expect(frame.getAttribute('srcdoc')).toContain('Linked page');
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it('prepares a shared module until sync finishes and automatically opens the published preview', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'sync-member' });
    const previewUrl = '/api/projects/task/preview/synced-scope/pages/index.html';
    let sync = 'placeholder';
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const request = String(input);
      if (request === url) return Response.json({
        items: [item], revision: 1, role: 'member', canEdit: false, folderSequence: 0,
        sources: [{ ...source, publishedVersion: 3 }],
      });
      if (request === `${url}/references/ref/content/pages/index.html`) {
        return new Response('<script type="module" src="./app.js"></script>');
      }
      if (request === '/api/projects/task/collab/status'
        && new Headers(init?.headers).get('x-od-workspace-member-id') === context.workspaceMemberId) {
        return Response.json({
          awaitingFirstMaterialization: sync === 'placeholder', syncState: 'synced',
          publishedVersion: 3, materializedVersion: sync === 'idle' ? 3 : null,
          contentTransferState: sync === 'placeholder' ? null : { status: sync, startedAt: 1, updatedAt: 2 },
        });
      }
      if (request.includes('/preview-url?') && request.includes('publishedVersion=3') && sync === 'idle') {
        return Response.json({ url: previewUrl, file: source.path, iframeSandbox: 'allow-scripts', expiresAt: Date.now() + 60_000 });
      }
      return Response.json({ error: { code: 'PROJECT_NOT_FOUND' } }, { status: 404 });
    });
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<I18nProvider initial="zh-CN"><WorkspaceOverviewPanel workspaceId="overview-live" workspaceContext={context} /></I18nProvider>);
      });
      expect(screen.getByText('正在准备预览')).toBeTruthy();
      sync = 'downloading';
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      expect(screen.getByText('正在准备预览')).toBeTruthy();
      expect(screen.queryByText('暂时无法加载此页面的运行依赖')).toBeNull();
      sync = 'idle';
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(screen.getByTitle('index.html').getAttribute('src')).toBe(previewUrl);
      expect(screen.queryByText('正在准备预览')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the pending sync check when switching deliverables', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'switch-member' });
    const details = { ...item, id: 'details', name: 'Details', sourceId: 'details-source' };
    const detailsSource = { ...source, id: details.sourceId, name: 'details.html', path: 'details.html' };
    let pending: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (input === url) return Response.json({
        items: [item, details], revision: 1, role: 'member', canEdit: false, folderSequence: 0, sources: [source, detailsSource],
      });
      if (input === `${url}/references/ref/content/pages/index.html`) return new Response('<script type="module" src="./app.js"></script>');
      if (input === `${url}/references/details/content/details.html`) return new Response('<main>Details</main>');
      if (input === '/api/projects/task/collab/status') {
        pending = init?.signal;
        return Response.json({ awaitingFirstMaterialization: true, syncState: 'synced' });
      }
      return Response.json({ error: { code: 'FILE_NOT_FOUND' } }, { status: 404 });
    });
    render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="overview-live" workspaceContext={context} /></I18nProvider>);
    expect(await screen.findByText('Preparing preview')).toBeTruthy();
    expect(pending?.aborted).toBe(false);
    select('Details');
    expect(await screen.findByTitle('details.html')).toBeTruthy();
    expect(pending?.aborted).toBe(true);
    expect(screen.queryByText('Preparing preview')).toBeNull();
  });

  it('does not retry denied module previews as pending syncs', async () => {
    const context = workspaceContextFixture({ workspaceId: 'overview-live', workspaceMemberId: 'denied-member' });
    vi.mocked(fetch).mockImplementation(async input => {
      if (input === url) return Response.json({
        items: [item], revision: 1, role: 'member', canEdit: false, folderSequence: 0, sources: [source],
      });
      if (input === `${url}/references/ref/content/pages/index.html`) return new Response('<script type="module" src="./app.js"></script>');
      if (input === '/api/projects/task/collab/status') return Response.json({ awaitingFirstMaterialization: false, syncState: 'synced' });
      return Response.json({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } }, { status: 403 });
    });
    render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="overview-live" workspaceContext={context} /></I18nProvider>);
    expect(await screen.findByText('Could not load the dependencies for this page.')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/preview-url?'))).toHaveLength(1);
  });

  it.each([true, false])('previews an HTML module with a scoped task URL when available (%s)', async available => {
    const scopedUrl = '/api/projects/task/preview/test-scope/pages/index.html';
    vi.mocked(fetch).mockImplementation(async input => {
      if (input === url) return Response.json({ items: [item], revision: 1, role: 'admin', canEdit: true, folderSequence: 0, sources: [source] });
      if (input === `${url}/references/ref/content/pages/index.html`) {
        return new Response('<div id="app" v-cloak></div><script type="module" src="./app.js"></script>');
      }
      if (input === '/api/projects/task/preview-url?file=pages%2Findex.html') {
        return available ? Response.json({ url: scopedUrl }) : new Response(null, { status: 404 });
      }
      throw new Error(String(input));
    });

    render(connected());
    if (available) {
      const frame = await screen.findByTitle('index.html');
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
      expect(new URL(frame.getAttribute('src')!, window.location.href).pathname).toBe(scopedUrl);
      expect(screen.getByRole('status', { name: 'Loading…' })).toBeTruthy();
      fireEvent.load(frame);
      expect(screen.queryByRole('status')).toBeNull();
    } else {
      expect(await screen.findByText('Could not load the dependencies for this page.')).toBeTruthy();
      expect(screen.queryByTitle('index.html')).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    }
  });

  it('reuses a loaded runtime preview when switching back and reloads it after a task file change', async () => {
    const events = new EventTarget();
    vi.stubGlobal('EventSource', class {
      addEventListener = events.addEventListener.bind(events);
      close() {}
    });
    const details = { ...item, id: 'details', name: 'Details', sourceId: 'details-source' };
    const detailsSource = { ...source, id: details.sourceId, name: 'details.html', path: 'pages/details.html' };
    const loadScope = vi.fn(() => Response.json({ url: '/api/projects/task/preview/test-scope/pages/index.html' }));
    vi.mocked(fetch).mockImplementation(async input => {
      if (input === url) return Response.json({ items: [item, details], revision: 1, role: 'admin', canEdit: true, folderSequence: 0, sources: [source, detailsSource] });
      if (input === `${url}/references/ref/content/pages/index.html`) return new Response('<script type="module" src="./app.js"></script>');
      if (input === `${url}/references/details/content/pages/details.html`) return new Response('<main>Details</main>');
      if (input === '/api/projects/task/preview-url?file=pages%2Findex.html') return loadScope();
      throw new Error(String(input));
    });

    render(connected());
    const frame = await screen.findByTitle('index.html');
    fireEvent.load(frame);
    select('Details');
    await screen.findByTitle('details.html');
    expect(frame.isConnected).toBe(true);
    expect(frame.closest('[hidden]')).not.toBeNull();
    select('Home page');
    expect(screen.getByTitle('index.html')).toBe(frame);
    expect(screen.queryByRole('status')).toBeNull();
    expect(loadScope).toHaveBeenCalledTimes(1);

    act(() => { events.dispatchEvent(new MessageEvent('file-changed', {
      data: JSON.stringify({ type: 'file-changed', path: 'pages/app.js', kind: 'change' }),
    })); });
    expect(await screen.findByTitle('index.html')).not.toBe(frame);
    expect(loadScope).toHaveBeenCalledTimes(2);
  });

  it.each(['member', 'guest'])('shows disabled management controls for a %s without writing', async role => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [], revision: 0, role, canEdit: false, folderSequence: 0, sources: [] }));
    render(connected());
    const folder = await screen.findByRole('button', { name: 'New folder' });
    expect(screen.getByText('This directory is empty.')).toBeTruthy();
    expect(screen.queryByText(/No results/)).toBeNull();
    expect(folder.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(folder);
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
});

it('opens on the project, keeps its task order, and saves references from two tasks together', async () => {
  const url = '/api/hdw/api/workspaces/multi-task/overview';
  const state = { items: [], sources: [], role: 'admin', canEdit: true, folderSequence: 0, revision: 0 };
  const saves: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (input === url && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      saves.push(body);
      return Response.json({ ...state, items: body.items, revision: 1 });
    }
    if (input === url) return Response.json(state);
    if (input === `${url}/sources`) return Response.json({ nodes: ['Desktop', 'Mobile'].map((name, index) => ({
      id: `task-${index}`, name, kind: 'conversation', parentId: null,
    })) });
    for (const [task, name] of [['task-0', 'desktop.css'], ['task-1', 'mobile.css']]) {
      if (input === `${url}/sources/${task}`) return Response.json({ sources: [{
        id: `source-${task}`, taskId: task, name, path: name, fileKind: 'stylesheet', updated: false, updatedAt: 1000, preview: 'text',
      }] });
    }
    throw new Error(String(input));
  });
  render(<I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId="multi-task" workspaceName="Product workspace" /></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'New reference' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByRole('treeitem', { name: 'Product workspace', selected: true })).toBeTruthy();
  const tasks = within(dialog.getByRole('list', { name: 'Choose a task' }));
  expect(tasks.getAllByRole('listitem').map(item => item.querySelector('strong')?.textContent)).toEqual(['Desktop', 'Mobile']);
  expect(within(tasks.getByRole('button', { name: /Desktop/ })).getByText('D')).toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(tasks.getByRole('button', { name: /Desktop/ }));
  const desktop = await screen.findByRole('checkbox', { name: /desktop.css/ });
  fireEvent.click(desktop);
  chooseSourceLocation('Mobile');
  expect(screen.queryByRole('checkbox', { name: /desktop.css/ })).toBeNull();
  fireEvent.click(await screen.findByRole('checkbox', { name: /mobile.css/ }));
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({ revision: 0, items: [
    { name: 'desktop.css', sourceId: 'source-task-0' },
    { name: 'mobile.css', sourceId: 'source-task-1' },
  ] });
});
