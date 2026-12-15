import { createContext } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { fetchChatRunStatus } from '../providers/daemon';
import { listConversations, ProjectConversationsHttpError } from '../state/projects';
import type { Conversation } from '../types';
import { dispatchWorkspaceProjectCompleted } from './workspaceTabEvents';

type Run = NonNullable<Conversation['latestRun']>;
type TerminalStatus = 'succeeded' | 'failed' | 'canceled';
type PendingReply = { startedAt?: number; runId?: string };
type CompletedReply = {
  latestRun: Run & { status: TerminalStatus };
  updatedAt: number;
  runId?: string;
};

const emptyReminders = {
  unread: new Set<string>(),
  completed: new Map<string, CompletedReply>(),
};

interface TaskReplies {
  projectId: string;
  workspaceContext: WorkspaceCollabContext | null;
  activeConversationId: string | null;
  pending: Map<string, PendingReply>;
  snapshot: typeof emptyReminders;
}

function terminalStatus(status: Run['status']): status is TerminalStatus {
  return status === 'succeeded' || status === 'failed' || status === 'canceled';
}

export function createTaskReplyReminders() {
  const tasks = new Map<string, TaskReplies>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function settle(task: TaskReplies, id: string, reply: CompletedReply) {
    task.pending.delete(id);
    if (id === task.activeConversationId) return;
    const completed = new Map(task.snapshot.completed).set(id, reply);
    const unread = new Set(task.snapshot.unread);
    if (reply.latestRun.status === 'succeeded') unread.add(id);
    task.snapshot = { completed, unread };
    notify();
    const status = reply.latestRun.status;
    if (status !== 'canceled') {
      dispatchWorkspaceProjectCompleted({
        projectId: task.projectId,
        status,
        completedAt: reply.latestRun.endedAt,
      });
    }
  }

  async function refreshTask(scope: string, task: TaskReplies) {
    const pending = [...task.pending].filter(([id]) => id !== task.activeConversationId);
    if (!pending.length) return;
    let rows: Conversation[];
    try {
      rows = await listConversations(task.projectId, {
        workspaceContext: task.workspaceContext,
        throwOnError: true,
      });
    } catch (error) {
      if (error instanceof ProjectConversationsHttpError && [401, 403, 404].includes(error.status)) {
        if (tasks.get(scope) === task) tasks.delete(scope);
        notify();
      }
      return;
    }

    await Promise.all(pending.map(async ([id, reply]) => {
      const row = rows.find((conversation) => conversation.id === id);
      if (!row) {
        if (task.pending.get(id) === reply) task.pending.delete(id);
        return;
      }
      const latest = row.latestRun;
      let resolved: CompletedReply | undefined;
      if (latest && terminalStatus(latest.status)
        && (latest.endedAt ?? row.updatedAt) >= (reply.startedAt ?? 0)) {
        resolved = {
          latestRun: { ...latest, status: latest.status },
          updatedAt: row.updatedAt,
          runId: reply.runId,
        };
      } else if (reply.runId) {
        // The run can finish without a browser stream attached to write the
        // terminal assistant message that backs the conversation summary.
        const run = await fetchChatRunStatus(reply.runId, task.workspaceContext);
        const taskOutcome = run?.strategyTask?.outcome;
        if (taskOutcome === 'running' || run?.strategyTask?.nextRunId) return;
        const status = taskOutcome === 'blocked' ? 'failed'
          : taskOutcome === 'canceled' ? 'canceled'
          : taskOutcome === 'completed' ? 'succeeded'
          : run?.status;
        if (run && status && terminalStatus(status)
          && (!run.projectId || run.projectId === task.projectId)
          && (!run.conversationId || run.conversationId === id)) {
          const finalRunId = run.strategyTask?.activeRunId;
          const finalRun = finalRunId && finalRunId !== run.id
            ? await fetchChatRunStatus(finalRunId, task.workspaceContext)
            : run;
          const endedAt = finalRun && terminalStatus(finalRun.status) ? finalRun.updatedAt : undefined;
          resolved = {
            latestRun: { status, startedAt: reply.startedAt ?? run.createdAt, endedAt },
            updatedAt: endedAt ?? run.updatedAt,
            runId: reply.runId,
          };
        }
      }
      if (resolved && tasks.get(scope) === task && task.pending.get(id) === reply && id !== task.activeConversationId) {
        settle(task, id, resolved);
      }
    }));
  }

  function schedule(delay = 0) {
    if (timer !== undefined || refreshing) return;
    if (![...tasks.values()].some((task) => [...task.pending.keys()].some((id) => id !== task.activeConversationId))) return;
    timer = setTimeout(() => {
      timer = undefined;
      refreshing = true;
      void Promise.allSettled([...tasks].map(([scope, task]) => refreshTask(scope, task))).then(() => {
        refreshing = false;
        schedule(2_000);
      });
    }, delay);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot(scope: string) {
      return tasks.get(scope)?.snapshot ?? emptyReminders;
    },
    observe(
      scope: string,
      projectId: string,
      workspaceContext: WorkspaceCollabContext | null,
      activeConversationId: string | null,
      conversations: Conversation[],
      activeRunId?: string,
    ) {
      let task = tasks.get(scope);
      if (!task) {
        task = { projectId, workspaceContext, activeConversationId, pending: new Map(), snapshot: emptyReminders };
        tasks.set(scope, task);
      }
      task.activeConversationId = activeConversationId;
      task.workspaceContext = workspaceContext;
      if (activeConversationId && task.snapshot.unread.has(activeConversationId)) {
        const unread = new Set(task.snapshot.unread);
        unread.delete(activeConversationId);
        task.snapshot = { ...task.snapshot, unread };
        notify();
      }

      for (const { id, latestRun, updatedAt } of conversations) {
        if (!latestRun) continue;
        const pending = task.pending.get(id);
        if (terminalStatus(latestRun.status)) {
          if (pending && (latestRun.endedAt ?? updatedAt) >= (pending.startedAt ?? 0)) {
            settle(task, id, {
              latestRun: { ...latestRun, status: latestRun.status },
              updatedAt,
              runId: pending.runId,
            });
          }
          continue;
        }
        const startedAt = latestRun.startedAt;
        const runId = (id === activeConversationId ? activeRunId : undefined)
          ?? (pending?.startedAt === startedAt ? pending?.runId : undefined);
        const completed = task.snapshot.completed.get(id);
        if (completed && (startedAt ?? 0) <= (completed.latestRun.endedAt ?? completed.updatedAt)
          && (!runId || runId === completed.runId)) continue;
        if (!pending || pending.startedAt !== startedAt || pending.runId !== runId) {
          task.pending.set(id, { startedAt, runId });
        }
      }
      schedule();
    },
    leave(scope: string) {
      const task = tasks.get(scope);
      if (!task) return;
      task.activeConversationId = null;
      schedule();
    },
    clearTask(projectId: string) {
      for (const [scope, task] of tasks) {
        if (task.projectId === projectId) tasks.delete(scope);
      }
      notify();
    },
    clear() {
      tasks.clear();
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      notify();
    },
  };
}

export const TaskReplyRemindersContext = createContext<ReturnType<typeof createTaskReplyReminders> | null>(null);
