// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TreeView } from '../src/tree-view';

const items = [
  { id: 'root', parentId: null, label: 'Library' },
  { id: 'research', parentId: 'root', label: 'Research' },
  { id: 'notes', parentId: 'research', label: 'Notes' },
  { id: 'delivery', parentId: 'root', label: 'Delivery' },
];
afterEach(cleanup);
function Example({ onSelect = vi.fn(), onCreate = vi.fn() }) {
  const [expanded, setExpanded] = useState(new Set(['root']));
  return <TreeView label="Location" items={items} value="research" expanded={expanded} onExpandedChange={setExpanded} onSelect={onSelect}
    expandLabel={name => `Expand ${name}`} collapseLabel={name => `Collapse ${name}`}
    renderActions={item => <button onClick={() => onCreate(item.id)}>{`Create in ${item.label}`}</button>} autoFocus />;
}
it('expands branches without selecting and keeps row actions separate from selection', () => {
  const select = vi.fn(); const create = vi.fn();
  render(<Example onSelect={select} onCreate={create} />);
  expect(screen.queryByRole('treeitem', { name: 'Notes' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Expand Research' }));
  expect(screen.getByRole('treeitem', { name: 'Notes' }).getAttribute('aria-level')).toBe('3');
  fireEvent.click(screen.getByRole('button', { name: 'Create in Notes' }));
  expect(create).toHaveBeenCalledWith('notes');
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Notes'));
  expect(select).toHaveBeenCalledWith('notes');
});
it('supports roving focus, parent/child navigation and keyboard selection', () => {
  const select = vi.fn();
  render(<Example onSelect={select} />);
  const research = screen.getByRole('treeitem', { name: 'Research' });
  expect(document.activeElement).toBe(research);
  fireEvent.keyDown(research, { key: 'ArrowRight' });
  fireEvent.keyDown(research, { key: 'ArrowRight' });
  const notes = screen.getByRole('treeitem', { name: 'Notes' });
  expect(document.activeElement).toBe(notes);
  fireEvent.keyDown(notes, { key: 'Enter' });
  expect(select).toHaveBeenCalledWith('notes');
  fireEvent.keyDown(notes, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(research);
  fireEvent.keyDown(research, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('treeitem', { name: 'Delivery' }));
});
