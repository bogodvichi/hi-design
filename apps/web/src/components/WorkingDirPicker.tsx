import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isMacPlatform } from '../utils/platform';
import { ComposerPickerTrigger } from './ComposerPickerTrigger';
import { Icon } from './Icon';
import styles from './WorkingDirPicker.module.css';

interface Props {
  /** Currently linked local directory, or null when no folder is linked. */
  workingDir: string | null;
  /** Most-recently-used directories, most-recent-first. */
  recentDirs: string[];
  /** Open the native folder picker. */
  onPickDirectory: () => void;
  /** Re-select a previously used directory. */
  onSelectRecent: (dir: string) => void;
  /** Clear the current selection. Only reachable when `workingDir` is set. */
  onClear?: () => void;
  /**
   * The linked directory is authorized for agent writes, not just reads.
   * Omitted by hosts that cannot change access (e.g. the Home composer,
   * which picks a folder before a project exists).
   */
  writable?: boolean;
  /**
   * Authorize the agent to write inside the linked directory. Picking a
   * working directory is the user's request to work in it, so hosts that can
   * change access wire this to their write-confirmation prompt. The directory
   * is already chosen; this never opens a picker.
   */
  onAuthorizeWrite?: () => void;
  /** Return the linked directory to read-only awareness. */
  onRevokeWrite?: () => void;
  /** Extra class applied to the outer wrapper, for layout by the host. */
  className?: string;
  /** In composers with a project picker, use an icon until a folder is linked. */
  compact?: boolean;
  /** The selected directory no longer exists on disk — flag it in red. */
  invalid?: boolean;
  /**
   * Panel direction. `'down'` (default) suits the Home composer where there
   * is room below; `'up'` suits the in-project composer whose trigger sits at
   * the bottom of the viewport, so a downward panel would be clipped.
   */
  placement?: 'down' | 'up';
  /** Fired when the panel opens, so the host can re-validate freshness. */
  onOpen?: () => void;
}

function basename(dir: string): string {
  return dir.split(/[/\\]/).filter(Boolean).pop() ?? dir;
}

/**
 * Working-directory picker: a borderless trigger that opens a panel with
 * "Choose folder" and a "Recent folders" submenu. Picking a directory grants
 * the agent access to those local files (via the project's `linkedDirs` →
 * `--add-dir`); it does NOT import the folder into Design Files. Reads are
 * always allowed; writes need the host to wire `onAuthorizeWrite`, which the
 * in-project composer does because designating a working directory is the
 * user asking the agent to work in it. Shared by the Home composer and the
 * in-project composer; layout is left to the host via `className`.
 */
export function WorkingDirPicker({
  workingDir,
  recentDirs,
  onPickDirectory,
  onSelectRecent,
  onClear,
  writable = false,
  onAuthorizeWrite,
  onRevokeWrite,
  className,
  compact = false,
  placement = 'down',
  invalid = false,
  onOpen,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setRecentOpen(false);
      return;
    }
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const label = t('homeWorkingDir.triggerShort');
  const selectedFolder = workingDir ? basename(workingDir) : null;
  const showWriteActions = Boolean(workingDir) && !isMacPlatform();
  const iconOnly = compact && !selectedFolder;
  const title = invalid
    ? t('homeWorkingDir.missing')
    : compact
      ? [label, selectedFolder].filter(Boolean).join(' · ')
      : selectedFolder ?? t('homeWorkingDir.hint');

  function clearSelectedFolder() {
    onClear?.();
    setOpen(false);
  }

  return (
    <div
      ref={wrapRef}
      className={`working-dir-picker ${styles.wrap}${className ? ` ${className}` : ''}`}
      data-testid="working-dir-picker"
      data-compact={compact || undefined}
      data-writable={writable || undefined}
    >
      <ComposerPickerTrigger
        icon="link"
        iconClassName={styles.triggerIcon}
        className={`working-dir-picker-trigger ${styles.trigger} od-tooltip${invalid ? ` ${styles.triggerInvalid}` : ''}`}
        data-testid="working-dir-trigger"
        aria-expanded={open}
        title={title}
        aria-label={compact ? label : undefined}
        aria-description={compact ? selectedFolder ?? undefined : undefined}
        data-tooltip={selectedFolder && !invalid ? t('homeWorkingDir.replace') : compact ? title : undefined}
        data-folder-linked={(compact && !!selectedFolder) || undefined}
        data-icon-only={iconOnly || undefined}
        clearAction={workingDir && onClear ? {
          label: t('homeWorkingDir.clear'),
          onClear: clearSelectedFolder,
        } : undefined}
        onClick={() =>
          setOpen((v) => {
            if (!v) onOpen?.();
            return !v;
          })
        }
      >
        {!iconOnly && (
          <span className={`working-dir-picker-label ${styles.triggerLabel}`}>
            {selectedFolder ?? label}
          </span>
        )}
        {!compact && <Icon name="chevron-down" size={14} className={styles.triggerChevron} />}
      </ComposerPickerTrigger>

      {open ? (
        <div
          className={`${styles.panel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          role="menu"
          data-testid="working-dir-panel"
          data-placement={placement}
        >
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-testid="working-dir-pick"
            onClick={() => {
              setOpen(false);
              onPickDirectory();
            }}
          >
            <Icon name="folder" size={16} className={styles.itemIcon} />
            <span>{workingDir && !compact ? t('homeWorkingDir.replace') : t('homeWorkingDir.pick')}</span>
          </button>

          <div
            className={styles.submenuRow}
            onMouseEnter={() => setRecentOpen(true)}
            onMouseLeave={() => setRecentOpen(false)}
          >
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              aria-haspopup="menu"
              aria-expanded={recentOpen}
              data-testid="working-dir-recent"
              onClick={() => setRecentOpen(true)}
            >
              <Icon name="history" size={16} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.recent')}</span>
              <Icon name="chevron-right" size={16} className={styles.itemChevron} />
            </button>
            {recentOpen ? (
              <div
                className={`${styles.flyout}${placement === 'up' ? ` ${styles.flyoutUp}` : ''}${compact ? ` ${styles.compactFlyout}` : ''}`}
                role="menu"
                data-testid="working-dir-recent-list"
              >
                {recentDirs.length === 0 ? (
                  <div className={styles.empty}>{t('homeWorkingDir.recentEmpty')}</div>
                ) : (
                  recentDirs.map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      role="menuitem"
                      className={styles.recentItem}
                      title={dir}
                      onClick={() => {
                        onSelectRecent(dir);
                        setOpen(false);
                      }}
                    >
                      <Icon name="folder" size={16} className={styles.itemIcon} />
                      <span className={styles.recentName}>{basename(dir)}</span>
                      <span className={styles.recentPath}>{dir}</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>

          {showWriteActions && !writable && onAuthorizeWrite ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-write-allow"
              onClick={() => {
                setOpen(false);
                onAuthorizeWrite();
              }}
            >
              <Icon name="edit" size={16} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.writeAllow')}</span>
            </button>
          ) : null}

          {showWriteActions && writable && onRevokeWrite ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-write-revoke"
              onClick={() => {
                setOpen(false);
                onRevokeWrite();
              }}
            >
              <Icon name="lock" size={16} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.writeRevoke')}</span>
            </button>
          ) : null}

          {workingDir && onClear ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-clear"
              onClick={clearSelectedFolder}
            >
              <Icon name="close" size={16} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.clear')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
