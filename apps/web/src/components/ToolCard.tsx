/**
 * Renders a single tool_use (optionally paired with its tool_result) as an
 * inline card in the assistant message stream. Lookup order:
 *
 *   1. user-registered renderer in `tool-renderers` (the extension point
 *      analogous to CopilotKit's `useCopilotAction({ render })`)
 *   2. hardcoded family card for tools we ship with (TodoWrite / Write /
 *      Edit / Read / Bash / Glob / Grep / WebFetch / WebSearch)
 *   3. generic command/output fallback
 */
import { useState } from 'react';
import { Button } from '@open-design/components';
import { useI18n, useT } from '../i18n';
import type { Dict } from '../i18n/types';
import { isTodoWriteToolName, parseTodoWriteInput } from '../runtime/todos';
import { summarizeShellCommand, type ShellCommandSummary } from '../runtime/shell-command-summary';
import { getToolRenderer, toRenderProps } from '../runtime/tool-renderers';
import type { AgentEvent } from '../types';
import { Icon, type IconName } from './Icon';
import { ChatDisclosure } from './ChatDisclosure';
import styles from './ToolCard.module.css';
import todoStyles from './TodoCard.module.css';

interface Props {
  use: Extract<AgentEvent, { kind: 'tool_use' }>;
  result?: Extract<AgentEvent, { kind: 'tool_result' }> | undefined;
  // True while the parent run is still streaming. Forwarded to registered
  // renderers via `status` so they can show live execution.
  runStreaming?: boolean;
  // True when the parent run reached a successful terminal status. Missing
  // tool results in successful completed turns are rendered as done.
  runSucceeded?: boolean;
  activity?: ToolActivitySummary;
  // Set of file names that exist in the project folder. When the tool's
  // `file_path`/`path` argument's basename appears in this set we surface
  // an "open" button on the card. Pass `undefined` to skip the existence
  // check (the button is then always shown for file-shaped tools).
  projectFileNames?: Set<string>;
  // Lifts a basename up to ProjectView so it can focus the matching tab
  // in FileWorkspace.
  onRequestOpenFile?: (name: string) => void;
}

/** Stable product-level categories for execution details. */
export type ToolCategory =
  | 'todo'
  | 'write'
  | 'edit'
  | 'read'
  | 'run'
  | 'search'
  | 'fetch'
  | 'skill'
  | 'ask'
  | 'other';

export const TOOL_CATEGORY_ICON: Readonly<Record<ToolCategory, IconName>> = {
  todo: 'kanban',
  write: 'file-code',
  edit: 'pencil',
  read: 'eye',
  run: 'terminal',
  search: 'search',
  fetch: 'globe',
  skill: 'puzzle',
  ask: 'help-circle',
  other: 'blocks',
};

function toolCategoryForName(name: string): ToolCategory {
  if (isTodoWriteToolName(name)) return 'todo';
  const normalized = name.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['write', 'write_file', 'create_file'].includes(normalized)) return 'write';
  if (['edit', 'edit_file', 'str_replace_edit', 'multiedit', 'notebookedit'].includes(normalized)) return 'edit';
  if (['read', 'read_file'].includes(normalized)) return 'read';
  if (['bash', 'shell', 'terminal', 'exec', 'exec_command', 'run_command'].includes(normalized)) return 'run';
  if (
    ['glob', 'grep', 'find', 'list_files'].includes(normalized) ||
    normalized.includes('search')
  ) return 'search';
  if (['webfetch', 'web_fetch', 'fetch', 'fetch_url'].includes(normalized)) return 'fetch';
  if (['skill', 'use_skill', 'run_skill'].includes(normalized) || normalized.endsWith('_skill')) return 'skill';
  if (isAskUserQuestionName(name)) return 'ask';
  return 'other';
}

const ACTIVITY_ACTION_LABELS: Record<ToolCategory, keyof Dict> = {
  todo: 'tool.todos',
  write: 'tool.writeFile',
  edit: 'tool.editFile',
  read: 'tool.readFile',
  run: 'tool.runCommand',
  search: 'tool.search',
  fetch: 'tool.fetch',
  skill: 'tool.invokeSkill',
  ask: 'tool.askUser',
  other: 'tool.callTool',
};

type ToolActivitySummary = {
  category: ToolCategory;
  labels: (keyof Dict)[];
  command?: ShellCommandSummary;
};

function commandInput(input: unknown): string {
  if (typeof input === 'string') return input;
  const args = input as { command?: unknown; cmd?: unknown } | null | undefined;
  if (typeof args?.command === 'string') return args.command;
  return typeof args?.cmd === 'string' ? args.cmd : '';
}

function filePathInput(input: unknown): string {
  const args = input as Record<string, unknown> | null | undefined;
  for (const key of ['file_path', 'filePath', 'path', 'target_file', 'targetFile', 'filename']) {
    const value = args?.[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '(unnamed)';
}

export function summarizeToolActivity(name: string, input?: unknown): ToolActivitySummary {
  const category = toolCategoryForName(name);
  if (category !== 'run') return { category, labels: [ACTIVITY_ACTION_LABELS[category]] };
  const command = summarizeShellCommand(commandInput(input));
  const labels = [...new Set(command.operations.map(({ label }) => label))];
  const label = labels.length === 1 ? labels[0] : undefined;
  const inferredCategory = label === 'tool.readFile' ? 'read'
    : label === 'tool.writeFile' ? 'write'
      : label === 'tool.searchCode' || label === 'tool.listFiles' ? 'search'
        : 'run';
  return { category: inferredCategory, labels, command };
}

export function ToolCard({
  use,
  result,
  runStreaming,
  runSucceeded,
  activity,
  projectFileNames,
  onRequestOpenFile,
}: Props) {
  const name = use.name;
  const category = toolCategoryForName(name);
  const isStreaming = runStreaming ?? false;
  const isSucceeded = runSucceeded ?? false;
  const custom = getToolRenderer(name);
  if (custom) {
    // A misbehaving third-party renderer must not take down the whole
    // assistant message — catch synchronous throws and fall through to the
    // built-in family card. (React's own error boundaries still cover
    // throws raised inside the returned tree once it's mounted.)
    try {
      const node = custom(toRenderProps(use, result, isStreaming, isSucceeded));
      if (node !== undefined && node !== null && node !== false) return <>{node}</>;
    } catch (err) {
      console.error(`[ToolCard] custom renderer for "${name}" threw; falling back`, err);
    }
  }
  const ctx: FileToolCtx = { projectFileNames, onRequestOpenFile };
  const tool = { input: use.input, result, runStreaming: isStreaming, runSucceeded: isSucceeded, activity: !!activity };
  if (category === 'todo') return <TodoCard input={use.input} runStreaming={isStreaming} runSucceeded={isSucceeded} />;
  if (category === 'write')
    return <FileWriteCard {...tool} ctx={ctx} />;
  if (category === 'edit')
    return <FileEditCard {...tool} ctx={ctx} />;
  if (category === 'read')
    return <FileReadCard {...tool} ctx={ctx} />;
  if (category === 'run') return <BashCard {...tool} summary={activity} />;
  if (category === 'search') return <SearchCard toolName={name} {...tool} />;
  if (category === 'fetch') return <WebFetchCard {...tool} />;
  if (category === 'ask')
    return <LegacyAskUserQuestionCard {...tool} />;
  return <GenericCard name={name} category={category} {...tool} />;
}

interface ToolCardContentProps {
  input: unknown;
  result?: Props['result'];
  runStreaming: boolean;
  runSucceeded: boolean;
  activity?: boolean;
}

// The interactive `AskUserQuestion` mechanism was retired in favor of the
// unified `<question-form>` flow, but chat history survives app upgrades, so
// existing projects still carry persisted `AskUserQuestion` tool_use events.
// Without a dedicated renderer they fall through to GenericCard and surface
// the raw `{"questions":[...]}` JSON payload under an "AskUserQuestion" title.
// This read-only card renders those historical turns as an inert question
// summary — no submit path, no interactive answer route — so old history stays
// legible after the cleanup.
export function isAskUserQuestionName(name: string): boolean {
  return name === 'AskUserQuestion' || name === 'ask_user_question';
}

type LegacyAuqQuestion = { question: string; header?: string; options: string[] };

// Minimal, defensive parse of the legacy AUQ input shape
// `{ questions: [{ question, header, options: [{ label }] | [string] }] }`.
// Kept inline (the dedicated parser module was deleted with the mechanism);
// this only needs enough to render a read-only summary.
function parseLegacyAskUserQuestion(input: unknown): LegacyAuqQuestion[] {
  const obj = (input ?? {}) as { questions?: unknown };
  if (!Array.isArray(obj.questions)) return [];
  const out: LegacyAuqQuestion[] = [];
  for (const raw of obj.questions) {
    if (!raw || typeof raw !== 'object') continue;
    const q = raw as Record<string, unknown>;
    const question = typeof q.question === 'string' ? q.question : '';
    if (!question) continue;
    const header = typeof q.header === 'string' && q.header.trim() ? q.header.trim() : undefined;
    const options: string[] = [];
    if (Array.isArray(q.options)) {
      for (const opt of q.options) {
        if (typeof opt === 'string') {
          if (opt) options.push(opt);
          continue;
        }
        if (opt && typeof opt === 'object' && typeof (opt as { label?: unknown }).label === 'string') {
          const label = (opt as { label: string }).label;
          if (label) options.push(label);
        }
      }
    }
    out.push(header ? { question, header, options } : { question, options });
  }
  return out;
}

// Recover the user's persisted answer from a completed AUQ `tool_result`. The
// retired interactive card serialized answers as one `${question}\n${answer}`
// block per question, blocks joined by a blank line, with multi-select answers
// written as `- option` bullet lines. Surfacing it keeps old conversations
// auditable — two different answers no longer render identically.
function parseLegacyAuqAnswer(content: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!content) return map;
  for (const block of content.split('\n\n')) {
    const nl = block.indexOf('\n');
    if (nl === -1) continue;
    const q = block.slice(0, nl).trim();
    const a = block
      .slice(nl + 1)
      .split('\n')
      .map((s) => s.replace(/^- /, '').trim())
      .filter(Boolean)
      .join(', ');
    if (q && a) map.set(q, a);
  }
  return map;
}

function LegacyAskUserQuestionCard({
  input,
  result,
  runStreaming,
  runSucceeded,
  activity,
}: ToolCardContentProps) {
  const questions = parseLegacyAskUserQuestion(input);
  const first = questions[0];
  // Unparseable payload → defer to the generic card rather than inventing UI.
  if (!first)
    return <GenericCard name="AskUserQuestion" category="ask" input={input} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} activity={activity} />;
  // Title + summary are model-authored text (already in the user's locale), so
  // no new i18n keys are needed for this historical-only surface.
  const title = first.header ?? truncate(first.question, 60);
  const answers = result && !result.isError ? parseLegacyAuqAnswer(result.content) : new Map<string, string>();
  // Surface the persisted pick(s) so completed history shows the actual answer,
  // not just the prompt. Falls back to the bare prompt when no answer is stored.
  const summary = questions
    .map((q) => {
      const answer = answers.get(q.question);
      return answer ? `${q.question} → ${answer}` : q.question;
    })
    .filter(Boolean)
    .join(' · ');
  if (activity) {
    return <CompactResultCard className="op-generic" category="ask" title={title} summary={summary} inputDetail={summary} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />;
  }
  return (
    <div className="op-card op-generic">
      <div className="op-card-head">
        <ResultBadge category="ask" result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className="op-title">{title}</span>
        {summary ? <span className="op-meta">{truncate(summary, 240)}</span> : null}
      </div>
    </div>
  );
}

interface FileToolCtx {
  projectFileNames?: Set<string> | undefined;
  onRequestOpenFile?: ((name: string) => void) | undefined;
}

function OpenInTabButton({ filePath, ctx }: { filePath: string; ctx: FileToolCtx }) {
  const t = useT();
  if (!ctx.onRequestOpenFile) return null;
  if (!filePath || filePath === '(unnamed)') return null;
  // The agent uses absolute paths; the project-file API keys on basename.
  const baseName = filePath.split(/[\\/]/).pop() ?? filePath;
  if (!baseName) return null;
  if (ctx.projectFileNames && !ctx.projectFileNames.has(baseName)) return null;
  const open = ctx.onRequestOpenFile;
  return (
    <Button
      variant="ghost"
      className={styles.openFile}
      onClick={() => open(baseName)}
      title={t('tool.openInTab', { name: baseName })}
    >
      {t('tool.open')}
    </Button>
  );
}

function FileDetailRow({ filePath, ctx, metadata }: { filePath: string; ctx: FileToolCtx; metadata?: string }) {
  return (
    <div className={styles.fileDetailRow}>
      <code className={`op-path ${styles.filePath}`} title={filePath}>{filePath}</code>
      {metadata ? <span className={styles.fileMetadata}>{metadata}</span> : null}
      <OpenInTabButton filePath={filePath} ctx={ctx} />
    </div>
  );
}

export function TodoCard({
  input,
  runStreaming,
  runSucceeded,
  onContinue,
}: {
  input: unknown;
  runStreaming: boolean;
  runSucceeded: boolean;
  onContinue?: () => void;
}) {
  const t = useT();
  const todos = parseTodoWriteInput(input);
  // Mirror the pattern other agent UIs (Cursor, Codex) use: default the
  // todo list to expanded while there is in-progress work or anything
  // pending, and collapse it to its progress summary when everything is done.
  // The summary always remains a disclosure button, so completed tasks can be
  // reviewed without making every completed turn permanently verbose.
  const hasInProgress = todos.some((todo) => todo.status === 'in_progress');
  const hasPending = todos.some((todo) => todo.status === 'pending' || todo.status === 'in_progress');
  // The counter reads as "active progress / total" — a task that is
  // currently in_progress counts toward the numerator alongside completed
  // ones, matching how Cursor / Codex tally tasks. Without this the user
  // sees 0/4 the entire time the first task is being worked, which is
  // confusing because something is clearly underway.
  const inProgressTodo = todos.find((todo) => todo.status === 'in_progress');
  const completed = todos.filter((todo) => todo.status === 'completed').length;
  const done = todos.filter(
    (todo) => todo.status === 'completed' || todo.status === 'in_progress',
  ).length;
  // All-complete state wins over an in-flight response: an agent may still be
  // writing its final prose after marking every task complete, so the details
  // start collapsed. The summary remains in the conversation as part of the
  // task history and can always be expanded for review.
  const allComplete = todos.length > 0 && completed === todos.length;
  const defaultExpanded = !allComplete && runStreaming && (hasInProgress || hasPending);
  const [overrideExpanded, setOverrideExpanded] = useState<boolean | null>(null);
  const expanded = overrideExpanded ?? defaultExpanded;
  if (todos.length === 0) return <GenericCard name="TodoWrite" category="todo" input={input} runStreaming={runStreaming} runSucceeded={runSucceeded} />;
  const showContinue = !!onContinue && !allComplete && !runStreaming;
  return (
    <div className={`op-card op-todo${expanded ? '' : ' op-todo-collapsed'}`}>
      <div className={`op-todo-head ${todoStyles.header}`}>
        <Button
          type="button"
          className={`op-todo-toggle ${todoStyles.toggle}`}
          aria-expanded={expanded}
          onClick={() => setOverrideExpanded(!expanded)}
          title={expanded ? t('tool.todosCollapse') : t('tool.todosExpand')}
        >
          <span className="op-todo-icon" data-tool-category="todo" aria-hidden>
            <Icon name={TOOL_CATEGORY_ICON.todo} size={14} strokeWidth={2} />
          </span>
          <span className="op-title">{t('tool.todos')}</span>
          <span className="op-meta">
            {done}/{todos.length}
          </span>
          {allComplete ? <span className="op-todo-complete">{t('tool.todosDone')}</span> : null}
          {!expanded && inProgressTodo ? (
            <span className="op-todo-current">
              {inProgressTodo.activeForm || inProgressTodo.content}
            </span>
          ) : null}
          <span className="op-todo-chev" aria-hidden>
            <Icon name="chevron-down" size={14} />
          </span>
        </Button>
        {showContinue ? (
          <Button
            type="button"
            className={`op-todo-continue ${todoStyles.continueButton}`}
            onClick={() => onContinue?.()}
          >
            {t('assistant.continueRemaining')}
          </Button>
        ) : null}
      </div>
      <div className={`accordion-collapsible${expanded ? ' open' : ''}`}>
        <div className="accordion-collapsible-inner">
          <ul className="todo-list">
            {todos.map((todo, i) => (
              <li key={i} className={`todo-item todo-${todo.status}`}>
                <span className="todo-check" aria-hidden>
                  {todo.status === 'completed'
                    ? '✓'
                    : todo.status === 'in_progress'
                      ? '◐'
                      : todo.status === 'stopped'
                        ? '!'
                        : '○'}
                </span>
                <span className="todo-text">
                  {todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function FileWriteCard({
  input,
  result,
  runStreaming,
  runSucceeded,
  ctx,
  activity,
}: ToolCardContentProps & { ctx: FileToolCtx }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const obj = (input ?? {}) as { content?: string };
  const file = filePathInput(input);
  const baseName = file.split(/[\\/]/).pop() ?? file;
  const lines = typeof obj.content === 'string' ? obj.content.split('\n').length : null;
  const lineCount = lines === null ? '' : t('tool.lines', { n: lines });
  const isRunning = runStreaming && !result;
  return (
    <div className="op-card op-file">
      <button type="button" className="op-card-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ResultBadge category="write" result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className={`op-title${isRunning && !activity ? ' shimmer-text' : ''}`}>{t(activity ? 'tool.writeFile' : 'tool.write')}</span>
        {activity ? ' ' : null}
        <span className="op-meta">{baseName}{!activity && lineCount ? ` · ${lineCount}` : ''}</span>
        <span className="op-expand-chev" aria-hidden>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>
      <ChatDisclosure open={open}>
        {() => (
          <div className="op-card-detail">
            <FileDetailRow filePath={file} ctx={ctx} metadata={activity ? lineCount : undefined} />
          </div>
        )}
      </ChatDisclosure>
    </div>
  );
}

function FileEditCard({
  input,
  result,
  runStreaming,
  runSucceeded,
  ctx,
  activity,
}: ToolCardContentProps & { ctx: FileToolCtx }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const obj = (input ?? {}) as {
    old_string?: string;
    new_string?: string;
    edits?: { old_string?: string; new_string?: string }[];
  };
  const file = filePathInput(input);
  const baseName = file.split(/[\\/]/).pop() ?? file;
  const editCount = Array.isArray(obj.edits) ? obj.edits.length : 1;
  const changeCount = `${editCount} ${t(editCount === 1 ? 'tool.changeSingular' : 'tool.changePlural')}`;
  const isRunning = runStreaming && !result;
  return (
    <div className="op-card op-file">
      <button type="button" className="op-card-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ResultBadge category="edit" result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className={`op-title${isRunning && !activity ? ' shimmer-text' : ''}`}>{t(activity ? 'tool.editFile' : 'tool.edit')}</span>
        {activity ? ' ' : null}
        <span className="op-meta">{baseName}{!activity ? ` · ${changeCount}` : ''}</span>
        <span className="op-expand-chev" aria-hidden>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>
      <ChatDisclosure open={open}>
        {() => (
          <div className="op-card-detail">
            <FileDetailRow filePath={file} ctx={ctx} metadata={activity ? changeCount : undefined} />
          </div>
        )}
      </ChatDisclosure>
    </div>
  );
}

function FileReadCard({
  input,
  result,
  runStreaming,
  runSucceeded,
  ctx,
  activity,
}: ToolCardContentProps & { ctx: FileToolCtx }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const file = filePathInput(input);
  const baseName = file.split(/[\\/]/).pop() ?? file;
  const isRunning = runStreaming && !result;
  return (
    <div className="op-card op-file">
      <button type="button" className="op-card-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ResultBadge category="read" result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className={`op-title${isRunning && !activity ? ' shimmer-text' : ''}`}>{t(activity ? 'tool.readFile' : 'tool.read')}</span>
        {activity ? ' ' : null}
        <span className="op-meta">{baseName}</span>
        <span className="op-expand-chev" aria-hidden>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>
      <ChatDisclosure open={open}>
        {() => (
          <div className="op-card-detail">
            <FileDetailRow filePath={file} ctx={ctx} />
            {result?.content && (activity || !result.isError) ? (
              <pre className="op-output">{truncate(result.content, 4000)}</pre>
            ) : null}
          </div>
        )}
      </ChatDisclosure>
    </div>
  );
}

function BashCard({ input, result, runStreaming, runSucceeded, activity, summary }: ToolCardContentProps & { summary: ToolActivitySummary | undefined }) {
  const t = useT();
  const { locale } = useI18n();
  const obj = (input ?? {}) as { description?: string };
  const command = commandInput(input);
  const mediaSummary = activity ? undefined : mediaGenerateCommandSummary(command);
  const action = summary ?? summarizeToolActivity('Bash', input);
  const [first] = action.command?.operations ?? [];
  const multipleTypes = activity && action.labels.length > 1;
  const label = mediaSummary ? 'media generate' : t(
    multipleTypes ? action.command!.scriptLabel : first?.label ?? 'tool.runCommand',
  );
  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  let desc = description || mediaSummary || first?.detail;
  if (activity) {
    const operations = action.command?.operations ?? [];
    const details = multipleTypes
      ? action.labels.map((key) => {
        const target = operations.find(({ label, detail }) => label === key && detail)?.detail;
        return target ? t(key) + ' ' + target : t(key);
      })
      : [...new Set(operations.flatMap(({ detail }) => detail ? [detail] : []))];
    const limit = multipleTypes ? 4 : 2;
    desc = new Intl.ListFormat(locale).format(details.slice(0, limit));
    if (details.length > limit) desc += '…';
  }
  const [open, setOpen] = useState(false);
  const isRunning = runStreaming && !result;
  return (
    <div className="op-card op-bash">
      <button type="button" className="op-card-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ResultBadge category={activity ? action.category : 'run'} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className={`op-title${isRunning && !activity ? ' shimmer-text' : ''}`}>
          {label}
        </span>
        {desc && desc !== label ? <> <span className={activity ? 'op-meta' : 'op-meta op-desc'}>{truncate(desc, 100)}</span></> : null}
        <span className="op-expand-chev" aria-hidden>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>
      <ChatDisclosure open={open}>
        {() => (
          <div className="op-card-detail">
            <pre className="op-command">{activity ? command : truncate(command, 400)}</pre>
            {result?.content && (activity || !result.isError) ? (
              <pre className="op-output">{activity ? result.content : truncate(result.content, 4000)}</pre>
            ) : null}
          </div>
        )}
      </ChatDisclosure>
    </div>
  );
}

function mediaGenerateCommandSummary(command: string): string | undefined {
  if (!/(?:^|\s)media\s+generate(?:\s|$)/.test(command)) return undefined;
  const flag = (name: string): string | undefined => {
    const match = new RegExp(`(?:^|\\s)--${name}\\s+(?:"([^"]+)"|'([^']+)'|([^\\s]+))`).exec(command);
    return match?.[1] ?? match?.[2] ?? match?.[3];
  };
  return [flag('surface'), flag('model'), flag('aspect'), flag('output')]
    .filter((value): value is string => Boolean(value))
    .join(' · ') || undefined;
}

function SearchCard({ toolName, input, result, runStreaming, runSucceeded, activity }: ToolCardContentProps & { toolName: string }) {
  const t = useT();
  const obj = (input ?? {}) as { query?: string; pattern?: string; glob?: string; path?: string };
  const query = obj.query ?? obj.pattern ?? obj.glob ?? '*';
  const isWebSearch = toolName.toLowerCase().includes('web');
  return (
    <CompactResultCard
      className={isWebSearch ? 'op-web' : 'op-search'}
      category="search"
      title={t('tool.search')}
      summary={`${query}${obj.path ? ` in ${obj.path}` : ''}`}
      inputDetail={activity ? formatInputDetail(input) : undefined}
      result={result}
      runStreaming={runStreaming}
      runSucceeded={runSucceeded}
    />
  );
}

function WebFetchCard({ input, result, runStreaming, runSucceeded, activity }: ToolCardContentProps) {
  const t = useT();
  const obj = (input ?? {}) as { url?: string };
  return (
    <CompactResultCard
      className="op-web"
      category="fetch"
      title={t('tool.fetch')}
      summary={obj.url ?? ''}
      inputDetail={activity ? formatInputDetail(input) : undefined}
      result={result}
      runStreaming={runStreaming}
      runSucceeded={runSucceeded}
    />
  );
}

function CompactResultCard({
  className,
  category,
  title,
  summary,
  inputDetail,
  result,
  runStreaming,
  runSucceeded,
}: {
  className: string;
  category: ToolCategory;
  title: string;
  summary: string;
  inputDetail?: string | undefined;
  result?: Props['result'];
  runStreaming: boolean;
  runSucceeded: boolean;
}) {
  const [open, setOpen] = useState(false);
  const hasOutput = !!result?.content.trim() && (inputDetail !== undefined || !result.isError);
  const hasDetails = inputDetail !== undefined || hasOutput;
  const head = (
    <>
      <ResultBadge category={category} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
      <span className="op-title">{title}</span>
      {summary ? <span className="op-meta">{summary}</span> : null}
      {hasDetails ? (
        <span className="op-expand-chev" aria-hidden>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
        </span>
      ) : null}
    </>
  );
  return (
    <div className={`op-card ${className}`}>
      {hasDetails ? (
        <button
          type="button"
          className="op-card-head"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {head}
        </button>
      ) : (
        <div className="op-card-head op-card-head--static">{head}</div>
      )}
      {hasDetails ? (
        <ChatDisclosure open={open}>
          {() => (
            <div className="op-card-detail">
              {inputDetail ? <pre className="op-command">{truncate(inputDetail, 4000)}</pre> : null}
              {hasOutput ? <pre className="op-output">{truncate(result?.content ?? '', 4000)}</pre> : null}
            </div>
          )}
        </ChatDisclosure>
      ) : null}
    </div>
  );
}

function GenericCard({
  name,
  category,
  input,
  result,
  runStreaming,
  runSucceeded,
  activity,
}: ToolCardContentProps & { name: string; category: ToolCategory }) {
  const summary = describeInput(input);
  if (activity) {
    return <CompactResultCard className="op-generic" category={category} title={name} summary={truncate(summary, 200)} inputDetail={formatInputDetail(input)} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />;
  }
  return (
    <div className="op-card op-generic">
      <div className="op-card-head">
        <ResultBadge category={category} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
        <span className="op-title">{name}</span>
        {summary ? <span className="op-meta">{truncate(summary, 200)}</span> : null}
      </div>
    </div>
  );
}

function formatInputDetail(input: unknown): string {
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input ?? {}, null, 2) ?? '';
  } catch {
    return describeInput(input);
  }
}

function ResultBadge({
  category,
  result,
  runStreaming,
  runSucceeded,
}: {
  category: ToolCategory;
  result?: Props['result'];
  runStreaming: boolean;
  runSucceeded: boolean;
}) {
  const t = useT();
  const failed = result?.isError || (!result && !runStreaming && !runSucceeded);
  const completed = !failed && (!!result || (!runStreaming && runSucceeded));
  const state = failed ? 'error' : completed ? 'completed' : 'running';
  const title = failed
    ? result?.content || t('tool.error')
    : completed
      ? t('tool.done')
      : t('tool.running');
  return (
    <span
      className="op-status op-status-category"
      data-tool-category={category}
      data-tool-state={state}
      title={title}
    >
      <Icon name={TOOL_CATEGORY_ICON[category]} size={14} />
    </span>
  );
}

function describeInput(input: unknown): string {
  if (input == null) return '';
  if (typeof input === 'string') return input;
  if (typeof input !== 'object') return String(input);
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'pattern', 'url', 'query', 'name', 'command']) {
    const v = obj[key];
    if (typeof v === 'string') return v;
  }
  try {
    return JSON.stringify(obj);
  } catch {
    return '';
  }
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}
