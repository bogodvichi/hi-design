import { RemixIcon } from './RemixIcon';
import { navigate, useRoute } from '../router';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import type { FolderDropProps } from './useProjectFolderDrop';
import styles from './PersonalFuncSection.module.css';

interface PersonalItem {
  id: 'personal-all' | 'shared-with-me';
  icon: string;
  labelKey: keyof Dict;
}

const ITEMS: PersonalItem[] = [
  { id: 'personal-all', icon: 'quill-pen-ai-line', labelKey: 'personalFunc.all' },
  { id: 'shared-with-me', icon: 'share-line', labelKey: 'personalFunc.shared' },
];

export function PersonalFuncSection({
  personalDropProps,
  personalDropActive = false,
}: {
  personalDropProps?: FolderDropProps;
  personalDropActive?: boolean;
} = {}) {
  const t = useT();
  const route = useRoute();
  const activeView = route.kind === 'home' ? route.view : null;

  return (
    <div data-testid="personal-func-section" className={styles.section}>
      {ITEMS.map((item) => {
        const isActive = activeView === item.id
          || (item.id === 'personal-all' && activeView === 'personal-folder');
        return (
          <button
            key={item.id}
            type="button"
            className={`entry-nav-rail__btn${isActive ? ' is-active' : ''}${item.id === 'personal-all' && personalDropActive ? ` ${styles.projectDropTarget}` : ''}`}
            onClick={() => navigate({ kind: 'home', view: item.id })}
            aria-current={isActive ? 'page' : undefined}
            {...(item.id === 'personal-all' ? personalDropProps : undefined)}
          >
            <span className="entry-nav-rail__btn-icon" aria-hidden>
              <RemixIcon
                name={item.icon}
                size={16}
                className="od-icon"
                style={item.id === 'personal-all' ? { transform: 'translateX(1.2px)' } : undefined}
              />
            </span>
            <span className="entry-nav-rail__btn-label">{t(item.labelKey)}</span>
          </button>
        );
      })}
    </div>
  );
}
