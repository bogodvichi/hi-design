import { Button } from '@open-design/components';
import styles from './ChatApprovalCard.module.css';
import questionFormStyles from './QuestionForm.module.css';

interface ChatApprovalCardProps {
  title: string;
  path: string;
  description?: string;
  busy: boolean;
  denyLabel: string;
  approveLabel: string;
  onDeny: () => void;
  onApprove: () => void;
  testIdPrefix: string;
}

export function ChatApprovalCard({
  title, path, description, busy, denyLabel, approveLabel, onDeny, onApprove, testIdPrefix,
}: ChatApprovalCardProps) {
  return (
    <div
      className={`question-form ${questionFormStyles.form}`}
      role="group"
      aria-label={title}
      data-testid={`${testIdPrefix}-request`}
    >
      <div className="question-form-head">
        <span className="question-form-icon" aria-hidden>?</span>
        <div className="question-form-titles">
          <div className="question-form-title">{title}</div>
        </div>
      </div>
      <div className="question-form-body">
        <code className={styles.path}>{path}</code>
        {description && <div className="question-form-desc">{description}</div>}
      </div>
      <div className="question-form-foot">
        <span className={`qf-submit-actions ${styles.actions}`}>
          <Button type="button" variant="ghost" disabled={busy} data-testid={`${testIdPrefix}-deny`} onClick={onDeny}>
            {denyLabel}
          </Button>
          <Button type="button" variant="primary" disabled={busy} data-testid={`${testIdPrefix}-approve`} onClick={onApprove}>
            {approveLabel}
          </Button>
        </span>
      </div>
    </div>
  );
}
