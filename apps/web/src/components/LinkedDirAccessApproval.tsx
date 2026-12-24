import type { LinkedDirAccessDecision } from '@open-design/contracts';
import { useI18n } from '../i18n';
import type { LinkedDirAccessRequestsState } from '../providers/linked-dir-access-requests';
import { Icon } from './Icon';
import { ChatApprovalCard } from './ChatApprovalCard';
import styles from './ChatApprovalCard.module.css';
import questionFormStyles from './QuestionForm.module.css';

// The user's answer to "may the agent write in this folder?". An agent (or a
// person at the `od` CLI) can only park a request; the grant exists once the
// user presses the button here. The resolved card stays in the chat log.
export function LinkedDirAccessDecisionSummary({ decision }: { decision: LinkedDirAccessDecision }) {
  const { t, locale } = useI18n();
  return (
    <div className={`question-form-summary ${questionFormStyles.summary}`} data-testid="linked-dir-access-decision">
      <span className="question-form-summary-icon" aria-hidden>
        <Icon name="check" size={14} />
      </span>
      <div className="question-form-summary-body">
        <div className="question-form-summary-title">
          {t(decision.status === 'approved' ? 'linkedDirAccess.approved' : 'linkedDirAccess.denied')}
        </div>
        <div className="question-form-summary-items">
          <code className={`question-form-summary-item ${styles.path}`}>{decision.dir}</code>
        </div>
        {decision.reason ? <div className="question-form-desc">{t('linkedDirAccess.reason', { reason: decision.reason })}</div> : null}
        <time className="question-form-desc" dateTime={new Date(decision.resolvedAt).toISOString()}>
          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(decision.resolvedAt)}
        </time>
      </div>
    </div>
  );
}

export function LinkedDirAccessApproval({ requests, busyId, failed, approve, deny }:
  Omit<LinkedDirAccessRequestsState, 'decisions'>,
) {
  const { t } = useI18n();
  if (requests.length === 0 && !failed) return null;

  return (
    <div className={styles.list} data-testid="linked-dir-access-requests">
      {requests.map(request => (
        <ChatApprovalCard
          key={request.requestId}
          testIdPrefix="linked-dir-access"
          title={t(request.source === 'agent' ? 'linkedDirAccess.agentRequest' : 'linkedDirAccess.cliRequest')}
          path={request.dir}
          description={request.reason ? t('linkedDirAccess.reason', { reason: request.reason }) : undefined}
          busy={busyId !== null}
          denyLabel={t('homeWorkingDir.writeConfirmCancel')}
          approveLabel={t('homeWorkingDir.writeConfirmAllow')}
          onDeny={() => deny(request.requestId)}
          onApprove={() => approve(request.requestId)}
        />
      ))}
      {failed ? <p role="alert" data-testid="linked-dir-access-failed">{t('linkedDirAccess.failed')}</p> : null}
    </div>
  );
}
