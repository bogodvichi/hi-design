import { useId } from 'react';
import { FieldGroup } from '@open-design/components';
import { useT } from '../../i18n';
import type { PublicationDepartment, PublicationScope } from '../../utils/community-publication-scope';
import styles from './CommunityScope.module.css';

export function PublicationScopeField({ department, value, onChange }: {
  department: PublicationDepartment | null;
  value: PublicationScope | null;
  onChange: (value: PublicationScope) => void;
}) {
  const t = useT();
  const id = useId();
  const departmentSelected = value?.startsWith('department:');
  return (
    <FieldGroup label={<>{t('communityScope.label')} <span aria-hidden="true">*</span></>} className={styles.scopeField}>
      <div className={styles.scopeChoices} role="radiogroup" aria-label={t('communityScope.label')} aria-required="true">
        <label className={styles.choice}>
          <input type="radio" name={id} value="public" checked={value === 'public'} onChange={() => onChange('public')} />
          <span>{t('communityScope.public')}<small>{t('communityScope.publicHint')}</small></span>
        </label>
        {department ? (
          <label className={styles.choice}>
            <input type="radio" name={id} value={`department:${department.id}`}
              checked={value === `department:${department.id}`} onChange={() => onChange(`department:${department.id}`)} />
            <span>{department.name}<small>{t('communityScope.departmentHint')}</small></span>
          </label>
        ) : null}
      </div>
      {!department ? <p className={styles.hint} role="status">{t('communityScope.departmentUnavailable')}</p> : null}
      {departmentSelected ? <p className={styles.hint} role="status">{t('communityScope.departmentPublishUnavailable')}</p> : null}
    </FieldGroup>
  );
}
