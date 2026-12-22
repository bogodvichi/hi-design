import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu, FilterChip } from '@open-design/components';
import { useT } from '../../i18n';
import { fileDisplayType, fileSection, SECTION_ORDER, sectionLabel, type FileSection } from '../design-files/fileSection';
import { Icon } from '../Icon';
import { FileSectionIcon } from '../design-files/FileSectionIcon';
import type { ProjectFile } from '../../types';
import type { TabLauncherClickProps } from '@open-design/contracts/analytics';
import type { LauncherAction, LauncherContext } from './tab-launcher';
import styles from './TabLauncherMenu.module.css';

// Page/area/project_id are filled by the host (FileWorkspace); the menu only
// supplies the event-specific fields.
export type TabLauncherTrackInput = Omit<
  TabLauncherClickProps,
  'page_name' | 'area' | 'project_id'
>;

interface Props {
  /** The "+" button the menu is anchored to (for fixed positioning). */
  anchor: HTMLElement | null;
  /** Project files to search; the caller passes `visibleFiles`. */
  files: ProjectFile[];
  /** Tab names already open, so matching rows can show an "open" marker. */
  openTabNames: string[];
  /** "Create new" actions from the launcher registry (empty in Stage 1). */
  actions: LauncherAction[];
  /** Context the registry actions run against. */
  launcherContext: LauncherContext;
  /** Open the chosen file in a new tab (wired to FileWorkspace.openFile). */
  onOpenFile: (name: string) => void;
  /** Fire a tab-launcher ui_click (host fills page/area/project_id). */
  onTrack?: (input: TabLauncherTrackInput) => void;
  onClose: () => void;
}

// Command-palette dropdown for the tab strip's "+" button. Rendered through a
// portal to document.body with fixed positioning so no ancestor `overflow`
// clips it. Searches the project's files (open in a new tab) and lists any
// registry-driven "Create new" actions (Side Chat / Terminal / Browser land
// here as their stages ship).
export function TabLauncherMenu({
  anchor,
  files,
  openTabNames,
  actions,
  launcherContext,
  onOpenFile,
  onTrack,
  onClose,
}: Props) {
  const t = useT();
  const hasFiles = files.length > 0;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SectionFilter>('all');
  const [selected, setSelected] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Position from the anchor's rect; keep it pinned to the button's right edge
  // so the menu hangs under the "+" without spilling off-screen.
  useLayoutEffect(() => {
    if (!anchor) return;
    function update() {
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const width = 340;
      const left = Math.max(12, Math.min(r.right - width, window.innerWidth - width - 12));
      setPos({ top: r.bottom + 6, left });
    }
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [anchor]);

  // Outside-click / Escape to dismiss.
  useEffect(() => {
    function onDown(e: PointerEvent) {
      const target = e.target as Node;
      if (anchor?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      onClose();
    }
    function onBlur() {
      // Pointer events inside a preview frame never reach the parent document.
      const focused = document.activeElement;
      if (focused instanceof HTMLIFrameElement && !menuRef.current?.contains(focused)) {
        onClose();
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !menuRef.current?.querySelector('[role="menu"]')) onClose();
    }
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [anchor, onClose]);

  // The set of kinds present, in a stable order, for the filter chips.
  const sections = useMemo(() => {
    const seen = new Set(files.map(fileSection));
    return SECTION_ORDER.filter(section => seen.has(section));
  }, [files]);

  const activeFilter = filter !== 'all' && sections.includes(filter) ? filter : 'all';
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((f) => {
      if (activeFilter !== 'all' && fileSection(f) !== activeFilter) return false;
      if (!q) return true;
      return f.name.toLowerCase().includes(q);
    });
  }, [files, query, activeFilter]);

  const selectableCount = results.length;

  // Clamp the selection whenever the result set shrinks.
  useEffect(() => {
    setSelected((curr) => (selectableCount === 0 ? 0 : Math.min(curr, selectableCount - 1)));
  }, [selectableCount]);

  // Keep the keyboard-selected row visible as arrow keys move past the
  // scrollable window's edges.
  useEffect(() => {
    const el = menuRef.current?.querySelector<HTMLElement>(`[data-selectable-idx="${selected}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected, selectableCount]);

  const openSet = useMemo(() => new Set(openTabNames), [openTabNames]);

  // Fire once when the launcher opens (the menu mounts only while open).
  useEffect(() => {
    onTrack?.({ element: 'open' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function chooseFile(file: ProjectFile) {
    onTrack?.({ element: 'open_file', file_kind: file.kind });
    onOpenFile(file.name);
    onClose();
  }

  function runLauncherAction(action: LauncherAction) {
    onTrack?.({ element: 'create', action_id: action.id });
    action.run(launcherContext);
    onClose();
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected((s) => (selectableCount === 0 ? 0 : (s + 1) % selectableCount));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((s) => (selectableCount === 0 ? 0 : (s - 1 + selectableCount) % selectableCount));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const file = results[selected] ?? null;
      if (file) {
        chooseFile(file);
        return;
      }
      if (actions[0]) {
        // No file matches the query but "Create new" actions exist — Enter
        // triggers the first action so the keyboard path is never a dead end.
        runLauncherAction(actions[0]);
      }
    }
  }

  if (!pos) return null;

  return createPortal(
    <div
      ref={menuRef}
      className={styles.menu}
      style={{ top: pos.top, left: pos.left }}
      role="dialog"
      aria-label={t('workspace.newTab')}
      data-testid="tab-launcher-menu"
    >
      {hasFiles ? (
        <div className="plus-menu__search">
          <Icon name="search" size={14} aria-hidden />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            value={query}
            placeholder={t('workspace.searchFilesPlaceholder')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            data-testid="tab-launcher-search"
          />
        </div>
      ) : null}

      {sections.length > 0 ? (
        <FileSectionFilters sections={sections} value={activeFilter} onChange={section => {
          onTrack?.({ element: 'filter', kind_filter: section });
          setFilter(section);
          setSelected(0);
        }} />
      ) : null}

      <div className={styles.scrollBody} data-testid="tab-launcher-scroll-body">
        {actions.length > 0 ? (
          <section className={styles.section}>
            <div className={styles.sectionHeader}>{t('workspace.createNew')}</div>
            <ul className={styles.list}>
              {actions.map((action, index) => (
                <li key={action.id}>
                  <button
                    type="button"
                    autoFocus={!hasFiles && index === 0}
                    className={styles.row}
                    onClick={() => runLauncherAction(action)}
                  >
                    <span
                      className={styles.rowIcon}
                      aria-hidden
                    >
                      <Icon name={action.iconName} size={16} />
                    </span>
                    <span className={styles.rowBody}>
                      <span className={styles.rowName}>{t(action.labelKey)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {results.length > 0 ? (
          <section className={styles.section}>
            <div className={styles.sectionHeader}>{t('workspace.designFiles')}</div>
            <ul className={styles.list} ref={listRef}>
              {results.map((file, index) => {
                const isOpen = openSet.has(file.name);
                const selectableIndex = index;
                return (
                  <li key={file.name}>
                    <button
                      type="button"
                      className={`${styles.row} ${selectableIndex === selected ? styles.rowSelected : ''}`}
                      onMouseEnter={() => setSelected(selectableIndex)}
                      onClick={() => chooseFile(file)}
                      data-selectable-idx={selectableIndex}
                      data-testid="tab-launcher-result"
                    >
                      <span className={styles.rowIcon} aria-hidden>
                        <FileSectionIcon section={fileDisplayType(file)} />
                      </span>
                      {/* Name only — the kind/size/mtime meta line was dropped
                          (dogfood 2026-07-27): the icon and extension already
                          say the kind, and the launcher is a jump list, not a
                          file manager. */}
                      <span className={styles.rowBody}>
                        <span className={styles.rowName}>{file.name}</span>
                      </span>
                      {isOpen ? <span className={styles.rowOpen}>{t('workspace.tabOpen')}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {hasFiles && results.length === 0 ? (
          <div className={styles.empty} data-testid="tab-launcher-empty">
            {t('workspace.noFilesMatch')}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

type SectionFilter = FileSection | 'all';

function FileSectionFilters({ sections, value, onChange }: {
  sections: FileSection[];
  value: SectionFilter;
  onChange: (value: SectionFilter) => void;
}) {
  const t = useT();
  const row = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [limit, setLimit] = useState(sections.length);
  const [open, setOpen] = useState(false);
  const hidden = sections.slice(limit);
  const active = value !== 'all' && hidden.includes(value);
  const more = t('workspace.moreFileTypes');
  const triggerLabel = active ? sectionLabel(value, t) : more;

  // Measure the complete row independently of the visible prefix. First fit
  // "More", then reserve extra space if its selected label is longer.
  useLayoutEffect(() => {
    const container = row.current!;
    const copy = measure.current!;
    function update() {
      const width = container.getBoundingClientRect().width;
      if (!width) return;
      const gap = parseFloat(getComputedStyle(container).columnGap) || 0;
      const [all = 0, moreWidth = 0, selectedWidth = 0, ...widths] = Array.from(
        copy.children, el => el.getBoundingClientRect().width,
      );
      const fit = (reserved: number) => {
        let used = all + reserved;
        const overflow = widths.findIndex(w => (used += gap + w) > width);
        return overflow < 0 ? widths.length : overflow;
      };
      let count = fit(0);
      if (count < widths.length) {
        count = fit(gap + moreWidth);
        if (value !== 'all' && sections.indexOf(value) >= count && selectedWidth > moreWidth) {
          count = fit(gap + selectedWidth);
        }
      }
      setLimit(count);
      if (count === widths.length) setOpen(false);
    }
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(container);
    observer?.observe(copy);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [sections, t, value]);

  useEffect(() => {
    if (open) row.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  return (
    <div className={styles.chips}>
      <div className={styles.chipRow} ref={row}>
        <FilterChip size="compact" aria-pressed={value === 'all'} onClick={() => onChange('all')}>
          {t('workspace.allFiles')}
        </FilterChip>
        {sections.slice(0, limit).map(section => (
          <FilterChip key={section} size="compact" aria-pressed={value === section} onClick={() => onChange(section)}>
            {sectionLabel(section, t)}
          </FilterChip>
        ))}
        {hidden.length > 0 && (
          <>
            <FilterChip ref={trigger} size="compact" aria-haspopup="menu" aria-expanded={open}
              aria-pressed={active} onClick={() => setOpen(!open)}>
              {triggerLabel}<Icon name="chevron-down" size={14} />
            </FilterChip>
            <ActionMenu anchorRef={trigger} open={open} label={more} className={styles.moreMenu}
              onClose={() => setOpen(false)} submenuId={null} onSubmenuChange={() => {}}
              groups={[hidden.map(section => ({
                id: section, label: sectionLabel(section, t), selected: value === section,
                onSelect: () => {
                  onChange(section);
                  trigger.current?.focus();
                },
              }))]} />
          </>
        )}
      </div>
      <div ref={measure} aria-hidden="true" className={styles.measure}>
        <FilterChip size="compact" tabIndex={-1}>{t('workspace.allFiles')}</FilterChip>
        <FilterChip size="compact" tabIndex={-1}>{more}<Icon name="chevron-down" size={14} /></FilterChip>
        <FilterChip size="compact" tabIndex={-1}>
          {value === 'all' ? more : sectionLabel(value, t)}<Icon name="chevron-down" size={14} />
        </FilterChip>
        {sections.map(section => (
          <FilterChip key={section} size="compact" tabIndex={-1}>{sectionLabel(section, t)}</FilterChip>
        ))}
      </div>
    </div>
  );
}
