import { Button } from '@open-design/components';
import type { LinkedDirAccessDecision } from '@open-design/contracts';
import { useI18n } from '../i18n';
import type { LinkedDirAccessRequestsState } from '../providers/linked-dir-access-requests';
import { Icon } from './Icon';
import styles from './LinkedDirAccessApproval.module.css';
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
        <div key={request.requestId} className={`question-form ${questionFormStyles.form}`} data-testid="linked-dir-access-request">
          <div className="question-form-head">
            <span className="question-form-icon" aria-hidden>?</span>
            <div className="question-form-titles">
              <div className="question-form-title">
                {t(request.source === 'agent' ? 'linkedDirAccess.agentRequest' : 'linkedDirAccess.cliRequest')}
              </div>
            </div>
          </div>
          <div className="question-form-body">
            <code className={styles.path}>{request.dir}</code>
            {request.reason ? <div className="question-form-desc">{t('linkedDirAccess.reason', { reason: request.reason })}</div> : null}
          </div>
          <div className="question-form-foot">
            <span className="qf-submit-actions">
              <Button
                type="button"
                variant="ghost"
                disabled={busyId !== null}
                data-testid="linked-dir-access-deny"
                onClick={() => deny(request.requestId)}
              >
                {t('homeWorkingDir.writeConfirmCancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={busyId !== null}
                data-testid="linked-dir-access-approve"
                onClick={() => approve(request.requestId)}
              >
                {t('homeWorkingDir.writeConfirmAllow')}
              </Button>
            </span>
          </div>
        </div>
      ))}
      {failed ? <p role="alert" data-testid="linked-dir-access-failed">{t('linkedDirAccess.failed')}</p> : null}
    </div>
  );
}
