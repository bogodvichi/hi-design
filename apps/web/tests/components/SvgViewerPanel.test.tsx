// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SvgViewerPanel } from '../../src/components/svg-editor/SvgViewerPanel';
import { fetchProjectFileText, writeProjectTextFileDetailed } from '../../src/providers/registry';

vi.mock('../../src/providers/registry', () => ({
  projectFileUrl: () => '/sample.svg',
  writeProjectTextFileDetailed: vi.fn(),
  fetchProjectFileText: vi.fn(),
}));

const file = { name: 'sample.svg', kind: 'image' as const, mime: 'image/svg+xml', mtime: 1, size: 64 };
const source = '<svg xmlns="http://www.w3.org/2000/svg"><text>Hello</text></svg>';
const props = { projectId: 'task', file, initialSource: source, initialMode: 'source' as const, actions: null };
const button = (name: string) => screen.getByRole('button', { name });
const tab = (name: string) => screen.getByRole('tab', { name });
const code = () => screen.getByRole('textbox') as HTMLTextAreaElement;

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe('SVG edit session', () => {
  it('shares edits between modes, undoes changes and saves against the loaded revision', async () => {
    const saved = vi.fn();
    vi.mocked(writeProjectTextFileDetailed).mockResolvedValue({ ok: true, file });
    render(<SvgViewerPanel {...props} onFileSaved={saved}/>);
    for (const name of ['Undo', 'Redo']) {
      expect(button(name).textContent).toBe('');
      expect(button(name).querySelector('svg')).toBeTruthy();
      expect(button(name).getAttribute('title')).toBe(name);
    }
    const next = source.replace('Hello', 'Hi');
    fireEvent.change(code(), { target: { value: next } });
    fireEvent.click(tab('Preview'));
    expect(decodeURIComponent(screen.getByRole('img').getAttribute('src')!)).toContain(next);
    fireEvent.click(button('Undo'));
    fireEvent.click(tab('Code'));
    expect(code().value).toBe(source);
    fireEvent.click(button('Redo'));
    expect(code().value).toBe(next);
    fireEvent.keyDown(code(), { key: 's', ctrlKey: true });
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(vi.mocked(writeProjectTextFileDetailed).mock.calls[0]?.slice(0, 4)).toEqual(['task', file.name, next, expect.objectContaining({ baseSource: source })]);
    expect(button('Save').hasAttribute('disabled')).toBe(true);
    fireEvent.click(button('Undo'));
    expect(code().value).toBe(source);
    expect(button('Save').hasAttribute('disabled')).toBe(false);
  });

  it('keeps the editing session for a save echo but loads the next external revision', async () => {
    const savedFile = { ...file, mtime: 2 };
    const local = source.replace('Hello', 'Local');
    const external = source.replace('Hello', 'External');
    vi.mocked(writeProjectTextFileDetailed).mockResolvedValue({ ok: true, file: savedFile });
    vi.mocked(fetchProjectFileText).mockResolvedValue(external);
    const { rerender } = render(<SvgViewerPanel {...props} />);
    fireEvent.change(code(), { target: { value: local } });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Saved'));
    rerender(<SvgViewerPanel {...props} file={savedFile} />);
    expect(fetchProjectFileText).not.toHaveBeenCalled();
    expect(code().value).toBe(local);
    expect(button('Undo').hasAttribute('disabled')).toBe(false);
    rerender(<SvgViewerPanel {...props} file={{ ...file, mtime: 3 }} />);
    await waitFor(() => expect(code().value).toBe(external));
    expect(fetchProjectFileText).toHaveBeenCalledOnce();
  });

  it('keeps malformed source recoverable and protects edits when the file changes on disk', async () => {
    vi.mocked(writeProjectTextFileDetailed).mockResolvedValue({ ok: false, code: 'FILE_EDIT_CONFLICT', message: 'conflict' });
    const { rerender } = render(<SvgViewerPanel {...props} />);
    fireEvent.change(code(), { target: { value: '<svg' } });
    expect(button('Save').hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Invalid SVG');
    const draft = source.replace('Hello', 'Local');
    fireEvent.change(code(), { target: { value: draft } });
    rerender(<SvgViewerPanel {...props} file={{ ...file, mtime: 2 }} />);
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toContain('changed elsewhere');
    expect(code().value).toBe(draft);
    expect(writeProjectTextFileDetailed).toHaveBeenCalledOnce();
    fireEvent.click(button('Reload file'));
    fireEvent.click(button('Cancel'));
    expect(code().value).toBe(draft);
    expect(fetchProjectFileText).not.toHaveBeenCalled();
    vi.mocked(fetchProjectFileText).mockResolvedValue(source);
    fireEvent.click(button('Reload file'));
    fireEvent.click(button('Discard changes'));
    await waitFor(() => expect(code().value).toBe(source));
  });

  it('guards unsaved edits when leaving a file and releases the guard on discard', async () => {
    const register = vi.fn();
    const retain = vi.fn();
    render(<SvgViewerPanel {...props} onManualEditExitHandlerChange={register} onRetainActivityChange={retain} />);
    const draft = source.replace('Hello', 'Changed');
    fireEvent.change(code(), { target: { value: draft } });
    expect(retain).toHaveBeenLastCalledWith(file.name, true);
    const leave = register.mock.calls[0]![1] as () => Promise<boolean>;
    let result: Promise<boolean>;
    act(() => { result = leave(); });
    const dialog = screen.getByRole('alertdialog', { name: 'Discard unsaved SVG changes?' });
    expect(dialog.textContent).toContain(file.name);
    expect(document.activeElement).toBe(button('Cancel'));
    fireEvent.keyDown(button('Cancel'), { key: 's', ctrlKey: true });
    expect(writeProjectTextFileDetailed).not.toHaveBeenCalled();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(await result!).toBe(false);
    expect(code().value).toBe(draft);
    act(() => { result = leave(); });
    await act(async () => {
      fireEvent.click(button('Discard changes'));
      expect(await result).toBe(true);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(code().value).toBe(source);
    expect(retain).toHaveBeenLastCalledWith(file.name, false);
    expect(register).toHaveBeenLastCalledWith(file.name, null);
  });

  it('cancels a pending exit if the editor unmounts', async () => {
    const register = vi.fn();
    const { unmount } = render(<SvgViewerPanel {...props} onManualEditExitHandlerChange={register} />);
    fireEvent.change(code(), { target: { value: source.replace('Hello', 'Draft') } });
    let result: Promise<boolean>;
    act(() => { result = register.mock.calls[0]![1](); });
    unmount();
    expect(await result!).toBe(false);
  });

  it('blocks both visual and source mutations for viewers', () => {
    render(<SvgViewerPanel {...props} viewerOnly />);
    expect(tab('Edit').hasAttribute('disabled')).toBe(true);
    expect(code().readOnly).toBe(true);
    fireEvent.keyDown(code(), { key: 's', ctrlKey: true });
    expect(writeProjectTextFileDetailed).not.toHaveBeenCalled();
  });
});
