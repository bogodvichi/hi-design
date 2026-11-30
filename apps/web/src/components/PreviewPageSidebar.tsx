import { useEffect, useRef, type KeyboardEvent } from 'react';

import { countUnresolvedPreviewCommentThreads } from '../comments';
import { useT } from '../i18n';
import type { PreviewComment, ProjectFile } from '../types';
import { Icon } from './Icon';

interface PreviewPageSidebarProps {
  id: string;
  files: readonly ProjectFile[];
  activeName: string;
  expanded: boolean;
  comments: readonly PreviewComment[];
  onNavigate: (name: string) => void;
}

export function PreviewPageSidebar({ id, files, activeName, expanded, comments, onNavigate }: PreviewPageSidebarProps) {
  const t = useT();
  const activePage = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (expanded) activePage.current?.focus();
  }, [activeName, expanded]);

  function navigateWithArrow(event: KeyboardEvent<HTMLUListElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    if (!previous && !next) return;
    const selected = files.findIndex((page) => page.name === activeName);
    if (selected < 0) return;
    event.preventDefault();
    const target = files[selected + (previous ? -1 : 1)];
    if (target) onNavigate(target.name);
  }

  return (
    <aside
      id={id}
      data-preview-page-sidebar=""
      className={expanded ? 'expanded' : undefined}
      aria-labelledby={id + '-title'}
      aria-hidden={!expanded || undefined}
    >
      <div className="sidebar-header">
        <h3 id={id + '-title'}>{t('fileViewer.pageList')}</h3>
      </div>
      <ul className="sidebar-list" onKeyDown={navigateWithArrow}>
        {files.map((page) => {
          const current = page.name === activeName;
          const commentCount = countUnresolvedPreviewCommentThreads(comments, page.name);
          return (
            <li key={page.name}>
              <button
                ref={current ? activePage : undefined}
                type="button"
                className="sidebar-item"
                title={page.name}
                aria-current={current ? 'page' : undefined}
                tabIndex={expanded ? undefined : -1}
                onClick={() => onNavigate(page.name)}
              >
                <Icon name="file" className="file-icon" size={16} />
                <span className="file-name">{page.name}</span>
                {commentCount > 0 ? <span className="comment-count-badge">{commentCount}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
