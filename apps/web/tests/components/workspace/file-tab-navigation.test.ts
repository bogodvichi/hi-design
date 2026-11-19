import { describe, expect, it } from 'vitest';
import { FileTabNavigation } from '../../../src/components/workspace/file-tab-navigation';

describe('file tab close selection', () => {
  it('chooses right then left then the root when no opener relationship exists', () => {
    const tabs = new FileTabNavigation();
    expect(tabs.afterClose(['a', 'b', 'c'], 'b', 'root')).toBe('c');
    expect(tabs.afterClose(['a', 'b', 'c'], 'c', 'root')).toBe('b');
    expect(tabs.afterClose(['a'], 'a', 'root')).toBe('root');
  });
  it('returns to an active opener before the adjacent file', () => {
    const tabs = new FileTabNavigation();
    tabs.selectedTab('a');
    tabs.opened('b', 'a');
    tabs.selectedTab('b');
    expect(tabs.afterClose(['a', 'b', 'c'], 'b', 'root')).toBe('a');
  });
  it('invalidates opener selection after unrelated manual navigation or reordering', () => {
    const tabs = new FileTabNavigation();
    tabs.opened('b', 'a');
    tabs.selectedTab('b');
    tabs.selectedTab('c');
    tabs.selectedTab('b');
    expect(tabs.afterClose(['a', 'b', 'c'], 'b', 'root')).toBe('c');
    tabs.opened('b', 'a');
    tabs.selectedTab('b');
    tabs.moved();
    expect(tabs.afterClose(['a', 'b', 'c'], 'b', 'root')).toBe('c');
  });
  it('does not reuse relationships from a closed and reopened file', () => {
    const tabs = new FileTabNavigation();
    tabs.opened('b', 'a');
    tabs.opened('c', 'b');
    tabs.closed('b');
    expect(tabs.afterClose(['a', 'b', 'c'], 'c', 'root')).toBe('b');
  });
});
