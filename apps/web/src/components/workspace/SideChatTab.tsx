import { useT } from '../../i18n';
import { Icon } from '../Icon';
import { ChatPane } from '../ChatPane';
import type {
  AgentInfo,
  AppConfig,
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMessageFeedbackChange,
  Conversation,
  ProjectFile,
} from '../../types';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import type { ChatSendMeta } from '../ChatComposer';
import { useConversationChat } from './useConversationChat';
import styles from './SideChatTab.module.css';

export interface ActiveConversationChatState {
  conversationId: string;
  messages: ChatMessage[];
  messagesConversationId?: string | null;
  streaming: boolean;
  loading?: boolean;
  sendDisabled?: boolean;
  queuedItems?: Array<{
    id: string;
    prompt: string;
    attachments?: ChatAttachment[];
    commentAttachments?: ChatCommentAttachment[];
  }>;
  error: string | null;
  errorSourceAssistantId?: string | null;
  onSend: (
    prompt: string,
    attachments: ChatAttachment[],
    commentAttachments: ChatCommentAttachment[],
    meta?: ChatSendMeta,
  ) => void;
  onRetry?: (assistantMessage: ChatMessage) => void;
  onNativeCommandComplete?: (conversationId: string, message: ChatMessage) => void;
  onStop: () => void;
  onRemoveQueuedSend?: (id: string) => void;
  // Editing a queued send replaces its full payload (prompt + attachments +
  // comment attachments + meta), matching ChatPane's QueuedSendUpdate, not just
  // the prompt string. Structural shape kept inline so this tab stays decoupled
  // from ChatPane's private interface.
  onUpdateQueuedSend?: (
    id: string,
    update: {
      prompt: string;
      attachments: ChatAttachment[];
      commentAttachments: ChatCommentAttachment[];
      meta?: ChatSendMeta;
    },
  ) => void;
  onReorderQueuedSends?: (orderedIds: string[]) => void;
  onSendQueuedNow?: (id: string) => void;
  onAssistantFeedback?: (
    assistantMessage: ChatMessage,
    change: ChatMessageFeedbackChange,
  ) => void;
}

interface Props {
  projectId: string;
  taskName?: string;
  irdmsProjectName?: string;
  /** The conversation this side chat is bound to (the `chat:<id>` tab id). */
  conversationId: string;
  /** Live app config + agent map + locale, threaded from ProjectView so the
   *  side chat runs against the same agent selection as the primary chat. */
  config: AppConfig;
  agentsById: Map<string, AgentInfo>;
  locale: string;
  /** The caller's current workspace identity, forwarded to `streamViaDaemon`
   *  so a side-chat send carries the same `x-od-workspace-*` headers the
   *  primary chat loop sends — otherwise a team-bound project's side chat
   *  401s against the daemon's workspace mutation gate. */
  workspaceContext?: WorkspaceCollabContext | null;
  /** Project files for the composer's @-mention picker and produced-file chips. */
  projectFiles: ProjectFile[];
  projectFileNames?: Set<string>;
  /** Daemon-resolved on-disk working directory of the project — positive-proof
   *  anchor for chat file-link routing (see AssistantMessage). */
  projectResolvedDir?: string | null;
  /** Conversation list + selection callbacks, shared with the header menu so a
   *  side chat is just another conversation the user can browse/switch. */
  conversations: Conversation[];
  onSelectConversation: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => Promise<boolean>;
  unreadConversationIds?: ReadonlySet<string>;
  onNewConversation?: () => void;
  /** Live ProjectView state for the primary conversation when this tab mirrors it. */
  activeConversationChat?: ActiveConversationChatState;
  /** Forward produced-file / tool-card open requests to the workspace. */
  onRequestOpenFile?: (name: string) => void;
}

// A ChatPane mounted as a workspace tab, bound to a single (usually
// context-seeded) conversation. Keyed by `${projectId}:${conversationId}` at
// the call site so switching the bound conversation fully resets composer and
// scroll state.
export function SideChatTab({
  projectId,
  taskName,
  irdmsProjectName,
  conversationId,
  config,
  agentsById,
  locale,
  workspaceContext,
  projectFiles,
  projectFileNames,
  projectResolvedDir,
  conversations,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  unreadConversationIds,
  onNewConversation,
  activeConversationChat,
  onRequestOpenFile,
}: Props) {
  const t = useT();
  // Legacy conversations may still persist chat/plan. Those values are kept
  // for storage compatibility only and must not reactivate retired behavior.
  const sessionMode = 'design';
  const chat = useConversationChat(projectId, conversationId, {
    config,
    agentsById,
    locale,
    sessionMode,
    workspaceContext,
  });
  const controlledChat =
    activeConversationChat?.conversationId === conversationId
      ? activeConversationChat
      : null;

  return (
    <div className={styles.sideChat} data-testid="side-chat-tab">
      <div className={styles.banner} data-testid="side-chat-context-banner">
        <span className={styles.bannerIcon} aria-hidden>
          <Icon name="comment" size={14} />
        </span>
        <span>{t('workspace.sideChatContextBanner')}</span>
      </div>
      <div className={styles.pane}>
        <ChatPane
          taskName={taskName}
          irdmsProjectName={irdmsProjectName}
          messages={controlledChat?.messages ?? chat.messages}
          streaming={controlledChat?.streaming ?? chat.streaming}
          loading={controlledChat?.loading ?? chat.loading}
          sendDisabled={controlledChat?.sendDisabled ?? chat.sendDisabled}
          queuedItems={controlledChat?.queuedItems}
          onRemoveQueuedSend={controlledChat?.onRemoveQueuedSend}
          onUpdateQueuedSend={controlledChat?.onUpdateQueuedSend}
          onReorderQueuedSends={controlledChat?.onReorderQueuedSends}
          onSendQueuedNow={controlledChat?.onSendQueuedNow}
          error={controlledChat ? controlledChat.error : chat.error}
          errorSourceAssistantId={controlledChat?.errorSourceAssistantId}
          projectId={projectId}
          projectFiles={projectFiles}
          projectFileNames={projectFileNames}
          projectResolvedDir={projectResolvedDir}
          onEnsureProject={async () => projectId}
          onSend={controlledChat?.onSend ?? chat.onSend}
          onRetry={controlledChat?.onRetry ?? chat.onRetry}
          onStop={controlledChat?.onStop ?? chat.onStop}
          onAssistantFeedback={controlledChat?.onAssistantFeedback}
          onRequestOpenFile={onRequestOpenFile}
          conversations={conversations}
          activeConversationId={conversationId}
          messagesConversationId={controlledChat ? controlledChat.messagesConversationId : chat.messagesConversationId}
          onSelectConversation={onSelectConversation}
          onDeleteConversation={onDeleteConversation}
          onRenameConversation={onRenameConversation}
          unreadConversationIds={unreadConversationIds}
          onNativeCommandComplete={controlledChat?.onNativeCommandComplete ?? chat.onNativeCommandComplete}
          onNewConversation={onNewConversation}
          researchAvailable={config.mode === 'daemon'}
          config={config}
        />
      </div>
    </div>
  );
}
