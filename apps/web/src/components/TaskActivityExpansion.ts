import { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';

export function createTaskActivityExpansion() {
  // Only expanded replies need a record. The App owns the store so changing
  // task tabs or unmounting a virtualized message keeps its current choice.
  const expandedByTask = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    isExpanded(taskId: string, replyKey: string) {
      return expandedByTask.get(taskId)?.has(replyKey) ?? false;
    },
    toggle(taskId: string, replyKey: string) {
      const expanded = expandedByTask.get(taskId) ?? new Set<string>();
      if (!expanded.delete(replyKey)) expanded.add(replyKey);
      if (expanded.size) expandedByTask.set(taskId, expanded);
      else expandedByTask.delete(taskId);
      notify();
    },
    clearTask(taskId: string) {
      if (expandedByTask.delete(taskId)) notify();
    },
  };
}

export const TaskActivityExpansionContext = createContext<ReturnType<typeof createTaskActivityExpansion> | null>(null);

function subscribeLocally() { return () => {}; }
function initiallyCollapsed() { return false; }

export function useTaskActivityExpansion(taskId: string | null, conversationId: string | null, messageId: string) {
  const store = useContext(TaskActivityExpansionContext);
  const [localOpen, setLocalOpen] = useState(false);
  const replyKey = JSON.stringify([conversationId, messageId]);
  const getSnapshot = useCallback(() => (
    store && taskId ? store.isExpanded(taskId, replyKey) : localOpen
  ), [store, taskId, replyKey, localOpen]);
  const open = useSyncExternalStore(store?.subscribe ?? subscribeLocally, getSnapshot, initiallyCollapsed);

  const toggle = () => {
    if (store && taskId) store.toggle(taskId, replyKey);
    else setLocalOpen(value => !value);
  };
  return { open, toggle };
}
