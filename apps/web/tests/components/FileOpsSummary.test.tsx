// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileOpsSummary, type TurnFile } from '../../src/components/FileOpsSummary';
import type { FileOpEntry } from '../../src/runtime/file-ops';
import type { ProjectFile } from '../../src/types';

function entry(partial: Partial<FileOpEntry> & { path: string }): TurnFile {
  return {
    operation: {
      fullPath: `/repo/${partial.path}`,
      ops: ['write'],
      opCounts: { read: 0, write: 1, edit: 0, delete: 0 },
      total: 1,
      status: 'done',
      ...partial,
    },
  };
}

describe('FileOpsSummary', () => {
  afterEach(() => cleanup());

  it('renders nothing when there are no entries', () => {
    const { container } = render(
      <FileOpsSummary entries={[]} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it.each([
    ['Edited', ['result.html']],
    ['Generated', []],
  ] as const)('renders one file in a title row labeled %s', (title, preTurnFileNames) => {
    const onRequestOpenFile = vi.fn();
    render(
      <FileOpsSummary
        entries={[{ file: { name: 'result.html', size: 1, mtime: 1, kind: 'html', mime: 'text/html' } }]}
        preTurnFileNames={preTurnFileNames}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const heading = screen.getByRole('button', { name: 'result.html' });
    expect(heading).toHaveClass('file-ops-head');
    expect(within(heading).getByText(title)).toBeVisible();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByTestId('file-ops-toggle')).toBeNull();
    fireEvent.click(heading);
    expect(onRequestOpenFile).toHaveBeenCalledWith('result.html');
  });

  it('shows the turn title and file total without operation counts', () => {
    const { container } = render(
      <FileOpsSummary
        entries={[
          entry({ path: 'a.ts', ops: ['read', 'edit'], opCounts: { read: 2, write: 0, edit: 1, delete: 0 }, total: 3 }),
          entry({ path: 'b.ts', ops: ['write'], opCounts: { read: 0, write: 1, edit: 0, delete: 0 } }),
          entry({ path: 'c.ts', ops: ['edit'], opCounts: { read: 0, write: 0, edit: 3, delete: 0 }, total: 3 }),
          entry({ path: 'd.ts', ops: ['write'], opCounts: { read: 0, write: 1, edit: 0, delete: 0 } }),
        ]}
      />,
    );

    expect(screen.getByText('Files edited this turn')).toBeTruthy();
    expect(screen.queryByText(/Write \d/)).toBeNull();
    expect(screen.queryByText(/Edit \d/)).toBeNull();
    expect(screen.queryByText(/Delete/)).toBeNull();
    expect(screen.queryByText(/Read/)).toBeNull();
    expect(screen.getByTestId('file-ops-row-a.ts')).toBeTruthy();
    expect(screen.getByTestId('file-ops-row-b.ts')).toBeTruthy();
    expect(container.querySelector('.file-ops')).not.toHaveClass('is-streaming');
    expect(container.querySelector('.file-ops-head .file-ops-count')?.textContent).toBe('4');
  });

  it('shows small completed result sets without a disclosure click', () => {
    render(
      <FileOpsSummary
        entries={[
          entry({ path: 'a.ts', ops: ['read', 'edit'], opCounts: { read: 1, write: 0, edit: 1, delete: 0 }, total: 2 }),
          entry({ path: 'b.ts', ops: ['write'], opCounts: { read: 0, write: 1, edit: 0, delete: 0 } }),
        ]}
      />,
    );

    expect(screen.getByTestId('file-ops-row-a.ts')).toBeTruthy();
    expect(screen.getByTestId('file-ops-row-b.ts')).toBeTruthy();
    expect(screen.queryByTestId('file-ops-toggle')).toBeNull();
  });

  it('keeps a small result set visible across rerenders', () => {
    const { rerender } = render(
      <FileOpsSummary
        entries={[entry({ path: 'a.ts' })]}
      />,
    );
    expect(screen.getByTestId('file-ops-row-a.ts')).toBeTruthy();

    rerender(
      <FileOpsSummary
        entries={[entry({ path: 'a.ts' })]}
      />,
    );
    expect(screen.getByTestId('file-ops-row-a.ts')).toBeTruthy();
  });

  it('puts the disclosure after the three visible files and toggles the rest', () => {
    render(
      <FileOpsSummary
        entries={[
          entry({ path: 'a.ts' }),
          entry({ path: 'b.ts' }),
          entry({ path: 'c.ts' }),
          entry({ path: 'd.ts' }),
          entry({ path: 'e.ts' }),
        ]}
      />,
    );

    const toggle = screen.getByTestId('file-ops-toggle');
    const list = screen.getByRole('list');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(list.nextElementSibling).toBe(toggle);
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(toggle).toHaveTextContent('Show 2 more');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('file-ops-row-e.ts')).toBeTruthy();
    expect(toggle).toHaveTextContent('Show less');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('puts recorded new files first within their format group for older turns', () => {
    const oldOutput: ProjectFile = { name: 'old.html', kind: 'html', size: 1, mtime: 1, mime: 'text/html' };
    const scriptOutput: ProjectFile = { ...oldOutput, name: 'generated.HTM', traceObjectReason: 'new' };
    render(<FileOpsSummary
      entries={[{ file: oldOutput }, entry({ path: 'page.html', ops: ['edit'] }), { file: scriptOutput }]}
      traceObjectFiles={[scriptOutput]}
    />);

    expect(screen.getAllByRole('listitem').map((row) => row.querySelector('code')?.textContent)).toEqual([
      'generated.HTM', 'old.html', 'page.html',
    ]);
  });

  it('shows the open button only for files that are present in the project file set', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <FileOpsSummary
        entries={[
          entry({ path: 'a.ts' }),
          entry({ path: 'missing.ts' }),
        ]}
        projectFileNames={new Set(['a.ts'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    expect(screen.getByTestId('file-ops-row-open-a.ts')).toBeTruthy();
    expect(screen.queryByTestId('file-ops-row-open-missing.ts')).toBeNull();

    fireEvent.click(screen.getByTestId('file-ops-row-open-a.ts'));
    expect(onRequestOpenFile).toHaveBeenCalledWith('a.ts');
  });

  it('keeps the header free of a redundant open action', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <FileOpsSummary
        entries={[
          entry({ path: 'input.ts' }),
          entry({ path: 'result.ts', ops: ['write'], opCounts: { read: 0, write: 1, edit: 0, delete: 0 } }),
          entry({ path: 'third.ts' }),
          entry({ path: 'fourth.ts' }),
          entry({ path: 'fifth.ts' }),
        ]}
        projectFileNames={new Set(['input.ts', 'result.ts', 'third.ts', 'fourth.ts', 'fifth.ts'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    expect(screen.queryByTestId('file-ops-primary-open-result.ts')).toBeNull();
    fireEvent.click(screen.getByTestId('file-ops-row-open-result.ts'));
    expect(onRequestOpenFile).toHaveBeenCalledWith('result.ts');
    expect(screen.getByTestId('file-ops-toggle').getAttribute('aria-expanded')).toBe('false');
  });

  it('does not show the open button for deleted files', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <FileOpsSummary
        entries={[
          entry({ path: 'gone.ts', ops: ['delete'], opCounts: { read: 0, write: 0, edit: 0, delete: 1 } }),
        ]}
        projectFileNames={new Set(['gone.ts'])}
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    expect(screen.getByTestId('file-ops-row-gone.ts')).toBeTruthy();
    expect(screen.queryByTestId('file-ops-row-open-gone.ts')).toBeNull();
  });

  it('keeps execution history and run state out of a multi-file list', () => {
    render(
      <FileOpsSummary
        entries={[
          entry({
            path: 'index.html',
            ops: ['read', 'edit'],
            opCounts: { read: 1, write: 0, edit: 1, delete: 0 },
            total: 2,
            status: 'running',
          }),
          entry({ path: 'theme.css' }),
        ]}
      />,
    );
    const row = screen.getByTestId('file-ops-row-index.html');
    expect(row.className).not.toContain('file-ops-row--running');
    expect(row.querySelector('.file-ops-badge svg')).toBeTruthy();
    expect(within(row).getByText('Edit')).toBeTruthy();
    expect(row.querySelector('.file-ops-row-status')).toBeNull();
    expect(screen.queryByText('running…')).toBeNull();
  });

  it('uses the current state for an unfinished single edit', () => {
    render(<FileOpsSummary entries={[entry({ path: 'index.html', ops: ['edit'], status: 'running' })]} />);
    const row = screen.getByTestId('file-ops-row-index.html');
    expect(row.querySelector('.file-ops-head')).toHaveTextContent('running…');
    expect(within(row).queryByText('Edited')).toBeNull();
  });
});
