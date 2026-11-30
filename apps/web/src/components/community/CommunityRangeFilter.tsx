import { useEffect, useRef, useState } from 'react';
import { Button } from '@open-design/components';
import { useI18n, useT } from '../../i18n';
import { Icon } from '../Icon';
import type { PublicationDepartment } from '../../utils/community-publication-scope';
import styles from './CommunityScope.module.css';

export function CommunityRangeFilter({ department, value, onChange }: {
  department: PublicationDepartment | null;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const options = [
    { value: 'all', label: t('communityScope.all') },
    ...(department ? [{ value: `department:${department.id}`, label: department.name }] : []),
  ];
  const selected = options.find((option) => option.value === value) ?? options[0]!;
  const label = `${t('communityScope.range')}${locale.startsWith('zh') ? '：' : ': '}${selected.label}`;

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="recent-projects__filter-wrap">
      <Button ref={triggerRef} className={`${styles.filterControl} recent-projects__select-toggle${open || value !== 'all' ? ' is-active' : ''}`}
        aria-label={t('communityScope.range')} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((current) => !current)}>
        <span className={styles.filterLabel}>{label}</span>
        <Icon name="chevron-down" size={14} aria-hidden />
      </Button>
      {open ? (
        <div className={`recent-projects__filter-menu ${styles.filterMenu}`} role="menu" aria-label={t('communityScope.range')}>
          {options.map((option) => (
            <Button key={option.value} role="menuitemradio" aria-checked={selected.value === option.value}
              className={selected.value === option.value ? 'is-active' : undefined}
              onClick={() => { onChange(option.value); setOpen(false); }}>
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
