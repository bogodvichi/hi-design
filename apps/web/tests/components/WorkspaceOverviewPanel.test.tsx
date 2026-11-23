// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeScrollbars } from '@open-design/components';
import { WorkspaceOverviewPanel } from '../../src/components/WorkspaceOverviewPanel';
import { I18nProvider } from '../../src/i18n';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import { OVERVIEW_DEMO_REVISION, writeOverviewSession } from '../../src/components/workspace-overview-model';

const identity = vi.hoisted(() => ({ account: 'overview-user' }));
vi.mock('../../src/auth/auth', async original => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => identity.account }));
let sequence = 0;
let workspaceId: string;
function view(id = workspaceId) { return <I18nProvider initial="en"><WorkspaceOverviewPanel workspaceId={id} workspaceName="Product workspace" /></I18nProvider>; }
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


beforeEach(() => {
  workspaceId = `overview-${++sequence}`;
  identity.account = 'overview-user';
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Overview must not call a backend'); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('project overview frontend', () => {
  it('reuses global native scrollbar styles inside isolated previews after switching files', () => {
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
    }
    expect(fetch).not.toHaveBeenCalled();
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

  it('keeps project folders separate from overview aliases and shows All types only for one task', () => {
    writeOverviewSession(JSON.stringify([identity.account, `${workspaceId}-other`, OVERVIEW_DEMO_REVISION]), { items: [], sourceNodes: [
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
    expect(tree.getByRole('treeitem', { name: 'Redesign workspace home and project list' }).getAttribute('aria-selected')).toBe('true');
    expect(tree.getByRole('treeitem', { name: 'Redesign workspace home and project list' }).querySelector('img')?.getAttribute('src')).toBe('/community-templates/dashboard.webp');
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(10);
    expect(dialog.getByRole('button', { name: 'All types 10' }).getAttribute('aria-pressed')).toBe('true');
    expect(dialog.queryByRole('checkbox', { name: /project-details|design-guidelines/ })).toBeNull();
    expect(dialog.queryByRole('button', { name: /Pixso/ })).toBeNull();
    for (const name of ['Pages 2', 'Stylesheets 2', 'Scripts 2', 'Text 1', 'Images 2', 'Sketches 1']) expect(dialog.getByRole('button', { name })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Stylesheets 2' }));
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.click(dialog.getByRole('checkbox', { name: /styles.css Stylesheets/ }));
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
    expect(dialog.getByRole('combobox', { name: 'Reference location' })).toBeTruthy();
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
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-details.html Pages/ }));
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
    expect((dialog.getByRole('radio', { name: /index.html Pages/ }) as HTMLInputElement).checked).toBe(true);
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

  it('selects files individually across tasks and categories and creates one reference per file', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('(Selected: 0)')).toBeTruthy();
    expect(dialog.getByRole('group', { name: 'Select deliverable (Selected: 0)' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Stylesheets 2' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /styles.css Stylesheets/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /tokens.css Stylesheets/ }));
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    expect(dialog.getByText('(Selected: 2)')).toBeTruthy();
    expect(dialog.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Pages 2' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html Pages/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html Pages/ }));
    expect(dialog.getByText('(Selected: 4)')).toBeTruthy();
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'project-list' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html Pages/ }));
    expect((dialog.getByRole('checkbox', { name: /project-list.html Pages/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Clear search' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html Pages/ }));
    expect(dialog.getByText('(Selected: 2)')).toBeTruthy();
    chooseSourceLocation('Adapt project details for mobile');
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-details.html Pages/ }));
    expect(dialog.getByText('(Selected: 3)')).toBeTruthy();
    expect((dialog.getByRole('checkbox', { name: /project-details.html Pages/ }) as HTMLInputElement).checked).toBe(true);
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    save();
    for (const name of ['styles.css', 'tokens.css', 'project-details.html']) expect(screen.getByRole('treeitem', { name }).getAttribute('aria-level')).toBe('3');
    expect(screen.getByText('7 deliverable references')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adds multiple files to a folder without replacing its existing references', () => {
    render(view());
    select('Module 2 · Design delivery');
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /index.html Pages/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /project-list.html Pages/ }));
    save();
    expect(screen.getByTitle('index.html')).toBeTruthy();
    expect(screen.getByRole('treeitem', { name: 'project-list.html' }).getAttribute('aria-level')).toBe('2');
    expect(screen.getByRole('treeitem', { name: 'Project workspace' })).toBeTruthy();
    expect(screen.getByText('6 deliverable references')).toBeTruthy();
  });

  it('unchecks or cancels selected files without creating references', () => {
    render(view());
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html Pages/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html Pages/ }));
    expect(fileChoices().getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(2);
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html Pages/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /project-list.html Pages/ }));
    expect(fileChoices().getAllByRole('checkbox').some(input => (input as HTMLInputElement).checked)).toBe(false);
    expect(dialog.queryByRole('group', { name: 'Selected files' })).toBeNull();
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole('checkbox', { name: /index.html Pages/ }));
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
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('treeitem', { name: 'Module 1 · Product design' })).toBeNull();
    expect(screen.getByText('2 deliverable references')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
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
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('treeitem', { name: 'Project workspace' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    expect(fileChoices().getAllByRole('checkbox')).toHaveLength(10);
    expect(screen.getByRole('checkbox', { name: /index.html/ })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('omits the source filter and keeps ancestor directories visible while searching', () => {
    render(view());
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search files or folders' }), { target: { value: 'unknown' } });
    expect(screen.getByText(/No results/)).toBeTruthy();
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

  it('keeps edits when reopening a project and isolates other projects and accounts', () => {
    const { rerender } = render(view());
    menu('Project workspace', 'Rename');
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Only in this project' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    rerender(view(`${workspaceId}-other`));
    expect(screen.queryByRole('treeitem', { name: 'Only in this project' })).toBeNull();
    rerender(view());
    expect(screen.getByRole('treeitem', { name: 'Only in this project' })).toBeTruthy();
    identity.account = 'another-account';
    rerender(view());
    expect(screen.queryByRole('treeitem', { name: 'Only in this project' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
