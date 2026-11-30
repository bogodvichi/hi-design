import type { ChatCommentAttachment, WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceIdentityCacheKey } from '../collab/workspace-identity';
import type { CommentSendResult } from './comment-send-result';

const rejected: CommentSendResult = { status: 'rejected', commentIds: [] };
const pending = new Map<string, {
  attachments: ChatCommentAttachment[];
  finish(result: CommentSendResult): void;
}>();

function key(taskId: string, conversationId: string, context: WorkspaceCollabContext) {
  return JSON.stringify([taskId, conversationId, workspaceIdentityCacheKey(context)]);
}

export function sendOverviewComments(
  taskId: string,
  conversationId: string,
  context: WorkspaceCollabContext,
  attachments: ChatCommentAttachment[],
  openTask: () => void | boolean | Promise<void | boolean>,
): Promise<CommentSendResult> {
  const scope = key(taskId, conversationId, context);
  if (pending.has(scope)) return Promise.resolve(rejected);
  return new Promise(resolve => {
    const finish = (result: CommentSendResult) => {
      clearTimeout(timeout);
      if (pending.get(scope)?.finish === finish) pending.delete(scope);
      resolve(result);
    };
    const timeout = setTimeout(() => finish(rejected), 30_000);
    pending.set(scope, { attachments, finish });
    void Promise.resolve().then(openTask).then(opened => {
      if (opened === false) finish(rejected);
    }).catch(() => finish(rejected));
  });
}

export function takeOverviewCommentSend(
  taskId: string,
  conversationId: string,
  context: WorkspaceCollabContext,
) {
  const scope = key(taskId, conversationId, context);
  const send = pending.get(scope);
  if (send) pending.delete(scope);
  return send;
}
