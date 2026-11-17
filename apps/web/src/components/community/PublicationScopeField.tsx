import { useId } from 'react';
import { FieldGroup } from '@open-design/components';
import { useT } from '../../i18n';
import type { PublicationDepartment, PublicationScope } from '../../utils/community-publication-scope';
import styles from './CommunityScope.module.css';
import publishStyles from '../PublishDialog.module.css';

export function PublicationScopeField({ department, value, onChange }: {
  department: PublicationDepartment | null;
  value: PublicationScope | null;
  onChange: (value: PublicationScope) => void;
}) {
  const t = useT();
  const id = useId();
  const departmentSelected = value?.startsWith('department:');
  return (
    <FieldGroup label={t('communityScope.label')}>
      <div className={publishStyles.skillCategoryOptions} role="radiogroup" aria-label={t('communityScope.label')} aria-required="true">
        <label className={`${styles.scopeChoice} ${publishStyles.skillCategoryOption}${value === 'public' ? ` ${publishStyles.skillCategoryOptionActive}` : ''}`}>
          <input type="radio" name={id} value="public" checked={value === 'public'} onChange={() => onChange('public')} />
          <span>{t('communityScope.public')}</span>
        </label>
        {department ? (
          <label className={`${styles.scopeChoice} ${publishStyles.skillCategoryOption}${value === `department:${department.id}` ? ` ${publishStyles.skillCategoryOptionActive}` : ''}`}>
            <input type="radio" name={id} value={`department:${department.id}`}
              checked={value === `department:${department.id}`} onChange={() => onChange(`department:${department.id}`)} />
            <span title={department.name}>{department.name}</span>
          </label>
        ) : null}
      </div>
      {!department ? <p className={styles.hint} role="status">{t('communityScope.departmentUnavailable')}</p> : null}
      {departmentSelected ? <p className={styles.hint} role="status">{t('communityScope.departmentPublishUnavailable')}</p> : null}
    </FieldGroup>
  );
}
