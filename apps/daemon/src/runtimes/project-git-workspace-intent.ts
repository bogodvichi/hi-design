import { DEVELOPMENT_PREVIEW_TAB_ID, isExplicitPreviewStartRequest, parseFormAnswers } from '@open-design/contracts';
import { isLoopbackHostname } from '../http/local-daemon-request.js';
import { validateProjectPath } from '../projects.js';
import {
  detectProjectGitWorkspaceIntent,
  extractUserAuthoredSignalText,
  isPageCreationTurn,
  isProjectGitConversationOnly,
  userTurnBodies,
} from '../prompts/system.js';
import { normalizeRunContextSelection } from './chat-run-context.js';

const EDIT_QUESTION_ZH =
  /^(?:请问[，,\s]*)?(?:(?:为什么|为何|怎么|如何|怎样)[^。！？\n]*(?:改|编辑|更新)|(?:继续)?(?:修改|改|编辑|更新)(?:好|完)?了?吗|我?(?:想|希望)(?:知道|了解))/;
const EDIT_QUESTION_EN = /^(?:why\s|how\s+(?:can|do|should)\s+(?:i|we)\b|did\s+you\s+(?:edit|change|update|fix)\b)/i;
const DEFER_EDIT = /^(?:先\s*)?(?:别|不要|不用|不必)\s*(?:改|编辑|动)/;
const CONTEXTUAL_EDIT_ZH =
  /^(?:(?:请|帮我|麻烦你|现在|直接)\s*)*(?:继续\s*(?:修改|改|编辑|调整|修复|更新)|改成|改一下|调整为|换成|替换成|(?:把|将|我希望|我想让|让)[^。！？\n]{1,120}(?:改成|换成|替换|放在|移到|挪到|调整为))/;
const CONTEXTUAL_EDIT_EN =
  /^(?:please\s+)?(?:(?:continue|keep)\s+(?:editing|modifying|updating|fixing)|(?:apply|make)\s+(?:that|the|those)\s+changes?)\b/i;

function isProjectFile(file: string | undefined): boolean {
  if (!file || file.includes('://')) return false;
  try {
    validateProjectPath(file);
    return true;
  } catch {
    return false;
  }
}

function hasProjectEditTarget(context: unknown): boolean {
  const { currentFile, workspaceItems } = normalizeRunContextSelection(context);
  return isProjectFile(currentFile) || (workspaceItems ?? []).some(item => {
    if (item.kind === 'file') return isProjectFile(item.path);
    if (item.kind !== 'browser' || item.tabId !== DEVELOPMENT_PREVIEW_TAB_ID || !item.url) return false;
    const url = URL.parse(item.url);
    return Boolean(url && (url.protocol === 'http:' || url.protocol === 'https:')
      && !url.username && !url.password && isLoopbackHostname(url.hostname));
  });
}

interface ProjectGitTurn {
  message?: unknown;
  currentPrompt?: unknown;
  context?: unknown;
  titleGeneration?: unknown;
  developmentAction?: unknown;
}

export function shouldPrepareProjectGitWorkspace(input: ProjectGitTurn): boolean {
  if (input.titleGeneration === true) return false;
  if (shouldPrepareProjectGitRuntimeRunner(input)) return true;

  const message = typeof input.message === 'string' ? input.message : undefined;
  const currentPrompt = typeof input.currentPrompt === 'string' ? input.currentPrompt : message;
  if (isPageCreationTurn(message, currentPrompt)) return true;
  const latest = extractUserAuthoredSignalText(currentPrompt, { latestOnly: true }).trim();
  // An explicitly conversational follow-up takes precedence over an earlier edit request.
  if (isProjectGitConversationOnly(latest) || EDIT_QUESTION_ZH.test(latest)
    || EDIT_QUESTION_EN.test(latest) || DEFER_EDIT.test(latest)) return false;

  return detectProjectGitWorkspaceIntent(latest, extractUserAuthoredSignalText(message))
    || ((CONTEXTUAL_EDIT_ZH.test(latest) || CONTEXTUAL_EDIT_EN.test(latest)) && hasProjectEditTarget(input.context));
}

/**
 * A runner is a disposable per-task execution environment. Repository reads
 * and source edits use the shared Git object cache plus the sparse task
 * worktree, so only operations that must execute repository code require the
 * platform to prepare one.
 */
export function shouldPrepareProjectGitRuntimeRunner(input: ProjectGitTurn): boolean {
  if (input.titleGeneration === true) return false;
  if (input.developmentAction) return input.developmentAction === 'preview' || input.developmentAction === 'build';

  // Only the latest user turn can request a preview or confirm an earlier one.
  const prompt = typeof input.currentPrompt === 'string' ? input.currentPrompt : input.message;
  if (typeof prompt !== 'string') return false;
  const latest = userTurnBodies(prompt).at(-1)?.trim();
  if (latest && isExplicitPreviewStartRequest(latest)) return true;
  if (!latest?.startsWith('[form answers') || latest.split('\n').length !== 2) return false;
  const form = parseFormAnswers(latest);
  if (form?.pairs.length !== 1) return false;
  const choice = /\[value: ([^\]]+)\]$/.exec(latest)?.[1];
  if (form.id === 'preview-entry') return /^preview-entry-\d+$/.test(choice ?? '');
  if (form.id === 'preview-confirm' && choice) return choice === 'start-preview';

  // Older prompts generated their own form IDs and used plain text options.
  const { label, value } = form.pairs[0]!;
  return !choice && /启动.*(?:本地服务|预览服务)/.test(label) && value === '确认启动';
}
