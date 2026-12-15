import { useId, useMemo, useState } from 'react';
import { Button } from '@open-design/components';
import { isOpenDesignHostAvailable } from '@open-design/host';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { projectFileUrl } from '../providers/registry';
import type { FileOpEntry } from '../runtime/file-ops';
import { inferProjectFileKind } from '../utils/project-file-kind';
import { Icon, type IconName } from './Icon';
import { notifyToast } from './toast-context';
import type { ProjectFile } from '../types';
import styles from './FileOpsSummary.module.css';

export type TurnFile = { operation: FileOpEntry; file?: ProjectFile }
  | { operation?: undefined; file: ProjectFile };

interface Props {
  entries: TurnFile[];
  preTurnFileNames?: readonly string[] | undefined;
  traceObjectFiles?: readonly ProjectFile[] | undefined;
  projectId?: string | null;
  /** Names in the project folder, used to validate entries with tool history. */
  projectFileNames?: Set<string> | undefined;
  onRequestOpenFile?: ((name: string) => void) | undefined;
}

const VISIBLE_FILE_COUNT = 3;

export function FileOpsSummary({
  entries,
  preTurnFileNames,
  traceObjectFiles,
  projectId,
  projectFileNames,
  onRequestOpenFile,
}: Props) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const orderedEntries = useMemo(
    () => orderTurnFiles(entries, preTurnFileNames, traceObjectFiles),
    [entries, preTurnFileNames, traceObjectFiles],
  );

  if (entries.length === 0) return null;

  const single = entries.length === 1;
  const hiddenFileCount = entries.length - VISIBLE_FILE_COUNT;
  const visibleEntries = expanded ? orderedEntries : orderedEntries.slice(0, VISIBLE_FILE_COUNT);

  return (
    <div
      className="file-ops"
      data-testid="file-ops-summary"
    >
      {!single ? (
        <div className="file-ops-head">
          <span className="file-ops-icon" aria-hidden>
            <Icon name="file-diff" size={20} strokeWidth={1.8} />
          </span>
          <span className={styles.heading}>
            <span className="file-ops-label">{t('assistant.producedFiles')}</span>
            <span className="file-ops-count">{entries.length}</span>
          </span>
        </div>
      ) : null}
      <ul
        className={`file-ops-list${single ? ' file-ops-list--single' : ''}${expanded ? '' : ` ${styles.collapsed}`}`}
        id={listId}
        role="list"
        aria-label={t('assistant.producedFiles')}
      >
        {visibleEntries.map(({ entry, kind }) => {
          const { file, operation } = entry;
          const name = file?.name ?? operation?.path;
          if (!name) return null;
          const available = !operation || (projectFileNames?.has(name) ?? true);
          const openFile = available && !operation?.ops.includes('delete') && onRequestOpenFile
            ? () => onRequestOpenFile(name)
            : undefined;
          return (
            <FileRow
              key={file?.path || file?.name || operation?.fullPath || name}
              entry={entry}
              name={name}
              kind={kind}
              openFile={openFile}
              downloadUrl={file && projectId ? projectFileUrl(projectId, name, workspaceContext) : undefined}
            />
          );
        })}
      </ul>
      {hiddenFileCount > 0 ? (
        <button
          type="button"
          className="file-ops-toggle"
          onClick={() => setExpanded((value) => !value)}
          aria-controls={listId}
          aria-expanded={expanded}
          data-testid="file-ops-toggle"
        >
          {expanded ? t('common.showLess') : t('assistant.showMoreProducedFiles', { n: hiddenFileCount })}
          <span className={`file-ops-chev${expanded ? ' is-expanded' : ''}`} aria-hidden>
            <Icon name="chevron-down" size={14} />
          </span>
        </button>
      ) : null}
    </div>
  );
}

function FileRow({
  entry,
  name,
  kind,
  openFile,
  downloadUrl,
}: {
  entry: TurnFile;
  name: string;
  kind: ProjectFile['kind'];
  openFile?: (() => void) | undefined;
  downloadUrl?: string | undefined;
}) {
  const t = useT();
  const { file, operation } = entry;
  const editLabelId = useId();
  const edited = operation?.ops.includes('edit');
  const content = (
    <>
      <span className="file-ops-badge" aria-hidden>
        <Icon name={kindIconName(kind)} size={14} />
      </span>
      <span className={styles.fileName}>
        <code className="file-ops-row-path" title={file?.path || operation?.fullPath || name}>
          {name}
        </code>
        {edited ? (
          <span id={editLabelId} className={styles.editLabel}>
            <span className={styles.editLabelText}>{t('tool.edit')}</span>
          </span>
        ) : null}
      </span>
      {file ? <span className={styles.size}>{humanBytes(file.size)}</span> : null}
    </>
  );

  return (
    <li
      className={`file-ops-row ${styles.row}`}
      data-testid={`file-ops-row-${name}`}
    >
      {openFile ? (
        <button
          type="button"
          className="file-ops-row-main file-ops-row-main--action"
          onClick={openFile}
          aria-label={name}
          aria-describedby={edited ? editLabelId : undefined}
          title={t('tool.openInTab', { name })}
          data-testid={`file-ops-row-open-${name}`}
        >
          {content}
        </button>
      ) : (
        <div className="file-ops-row-main">{content}</div>
      )}
      {openFile || downloadUrl ? (
        <div className={styles.actions}>
          {openFile ? (
            <Button className={styles.action} onClick={openFile} aria-label={`${t('assistant.openFile')}: ${name}`}>
              {t('assistant.openFile')}
            </Button>
          ) : null}
          {downloadUrl ? (
            <a
              className={styles.action}
              href={downloadUrl}
              download={name}
              onClick={() => notifyToast({
                key: 'assistant-produced-file-download',
                message: t(isOpenDesignHostAvailable() ? 'assistant.openingSaveDialog' : 'assistant.startingDownload'),
                tone: 'loading',
              })}
            >
              {t('assistant.downloadFile')}
            </a>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function orderTurnFiles(
  entries: TurnFile[],
  preTurnFileNames: readonly string[] | undefined,
  traceObjectFiles: readonly ProjectFile[] = [],
) {
  const before = preTurnFileNames && new Set(preTurnFileNames);
  const recordedNewFiles = new Set(traceObjectFiles.filter((file) => file.traceObjectReason === 'new').map((file) => file.name));
  return entries.map((entry) => {
    const { file, operation } = entry;
    const kind = file?.kind ?? inferProjectFileKind(operation?.path ?? '');
    const isNew = file && (before ? !before.has(file.name) : recordedNewFiles.has(file.name));
    const priority = (kind === 'html' ? 0 : 2) + (isNew ? 0 : 1);
    return { entry, kind, priority };
  }).sort((a, b) => a.priority - b.priority);
}

function kindIconName(kind: ProjectFile['kind']): IconName {
  if (kind === 'image') return 'image';
  if (kind === 'sketch') return 'pencil';
  if (kind === 'html' || kind === 'code' || kind === 'vue') return 'file-code';
  return 'file';
}

function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
