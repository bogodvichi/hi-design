import { type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '@open-design/components';
import type { LinkedFileChange } from '@open-design/contracts';
import { isOpenDesignHostAvailable } from '@open-design/host';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { LinkedPreviewFileMissingError, openLinkedFileInBrowser, projectFileUrl } from '../providers/registry';
import type { FileOpEntry } from '../runtime/file-ops';
import { inferProjectFileKind } from '../utils/project-file-kind';
import { Icon, type IconName } from './Icon';
import { notifyToast } from './toast-context';
import type { ProjectFile } from '../types';
import styles from './FileOpsSummary.module.css';

export type TurnFile = { operation: FileOpEntry; file?: ProjectFile; linkedFile?: undefined }
  | { operation?: undefined; file: ProjectFile; linkedFile?: undefined }
  | { operation?: undefined; file?: undefined; linkedFile: LinkedFileChange };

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
  const rows = visibleEntries.map(({ entry, kind, isNew }) => {
    const { file, operation, linkedFile } = entry;
    const name = file?.name ?? operation?.path ?? linkedFileName(linkedFile);
    if (!name) return null;
    const available = !operation || (projectFileNames?.has(name) ?? true);
    const openFile = !linkedFile && available && !operation?.ops.includes('delete') && onRequestOpenFile
      ? () => onRequestOpenFile(name)
      : undefined;
    let heading: string | undefined;
    if (single) {
      heading = !file && operation && operation.status !== 'done'
        ? t(`tool.${operation.status}`)
        : t(isNew ? 'assistant.fileGenerated' : 'assistant.fileEdited');
    }
    return (
      <FileSummaryRow
        key={linkedFile ? `linked:${linkedFile.path}` : file?.path || file?.name || operation?.fullPath || name}
        name={name}
        path={file?.path || operation?.fullPath || linkedFile?.path || name}
        icon={kindIconName(kind)}
        heading={heading}
        edited={!single && (operation?.ops.includes('edit') || linkedFile?.change === 'updated')}
        external={Boolean(linkedFile)}
        size={file?.size}
        openFile={openFile}
        openInBrowser={linkedFile && projectId
          ? () => {
              void openLinkedFileInBrowser(projectId, linkedFile.path, workspaceContext).catch(error => {
                notifyToast({
                  message: t(error instanceof LinkedPreviewFileMissingError
                    ? 'assistant.externalFileMissing' : 'assistant.externalFileOpenFailed', { name }),
                  tone: 'error',
                });
              });
            }
          : undefined}
        downloadUrl={file && projectId ? projectFileUrl(projectId, name, workspaceContext) : undefined}
      />
    );
  });

  return (
    <div
      className="file-ops"
      data-testid="file-ops-summary"
    >
      {single ? rows : (
        <>
          <FileSummaryHeader title={t('assistant.producedFiles')} icon="file-diff" count={entries.length} />
          <ul
            className={`file-ops-list${expanded ? '' : ` ${styles.collapsed}`}`}
            id={listId}
            role="list"
            aria-label={t('assistant.producedFiles')}
          >
            {rows}
          </ul>
        </>
      )}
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

export function FileSummaryHeader({ title, icon, count }: { title: string; icon: IconName; count?: number }) {
  return (
    <div className="file-ops-head">
      <FileSummaryHeading title={title} icon={icon}>
        {count !== undefined ? <span className="file-ops-count">{count}</span> : null}
      </FileSummaryHeading>
    </div>
  );
}

function FileSummaryHeading({ title, icon, titleId, children }: {
  title: string; icon: IconName; titleId?: string; children?: ReactNode;
}) {
  return (
    <>
      <span className="file-ops-icon" aria-hidden>
        <Icon name={icon} size={20} strokeWidth={1.8} />
      </span>
      <span className={styles.heading}>
        <span className="file-ops-label" id={titleId}>{title}</span>
        {children}
      </span>
    </>
  );
}

export function FileSummaryRow({
  name,
  path = name,
  icon,
  heading,
  edited,
  external,
  size,
  statusText,
  openFile,
  openInBrowser,
  openDisabled,
  openPending,
  downloadUrl,
}: {
  name: string;
  path?: string;
  icon: IconName;
  heading?: string | undefined;
  edited?: boolean | undefined;
  external?: boolean;
  size?: number | undefined;
  statusText?: string | undefined;
  openFile?: (() => void) | undefined;
  openInBrowser?: (() => void) | undefined;
  openDisabled?: boolean;
  openPending?: boolean;
  downloadUrl?: string | undefined;
}) {
  const t = useT();
  const editLabelId = useId();
  const externalLabelId = useId();
  const headingId = useId();
  const statusId = useId();
  const description = [external && externalLabelId, edited && editLabelId, statusText ? statusId : heading && headingId].filter(Boolean).join(' ');
  const filename = (
    <span className={styles.fileName}>
      <code className="file-ops-row-path" title={path}>{name}</code>
      {external ? (
        <span id={externalLabelId} className={styles.external} role="img" aria-label={t('assistant.linkedDirectoryFile')} title={t('assistant.linkedDirectoryFile')}>
          <Icon name="external-link" size={12} />
        </span>
      ) : null}
      {edited ? (
        <span id={editLabelId} className={styles.editLabel}>
          <span className={styles.editLabelText}>{t('tool.edit')}</span>
        </span>
      ) : null}
    </span>
  );
  const content = (
    <>
      {heading ? (
        <FileSummaryHeading title={heading} icon={icon} titleId={headingId}>{filename}</FileSummaryHeading>
      ) : (
        <>
          <span className="file-ops-badge" aria-hidden><Icon name={icon} size={14} /></span>
          {filename}
        </>
      )}
      {statusText ? <span id={statusId} className={styles.status}>{statusText}</span> : null}
      {size !== undefined ? <span className={styles.size}>{humanBytes(size)}</span> : null}
      {openPending ? <span className={styles.openSpinner}><Icon name="spinner" /></span> : null}
    </>
  );
  const Row = heading ? 'div' : 'li';
  const mainClassName = heading ? 'file-ops-row-main file-ops-head' : 'file-ops-row-main';

  return (
    <Row
      className={`file-ops-row ${styles.row}${heading ? ` ${styles.single}` : ''}`}
      data-testid={`file-ops-row-${name}`}
    >
      {openFile ? (
        <button
          type="button"
          className={`${mainClassName} file-ops-row-main--action`}
          onClick={openFile}
          disabled={openDisabled}
          aria-busy={openPending || undefined}
          aria-label={name}
          aria-describedby={description || undefined}
          title={t('tool.openInTab', { name })}
          data-testid={`file-ops-row-open-${name}`}
        >
          {content}
        </button>
      ) : (
        <div className={mainClassName}>{content}</div>
      )}
      {openInBrowser ? (
        <Button variant="ghost" className={styles.previewAction} onClick={openInBrowser} aria-label={t('assistant.openExternalFile', { name })}>
          {t('assistant.openFile')}
        </Button>
      ) : null}
      {downloadUrl ? (
        <a
          className={styles.download}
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
    </Row>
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
    const { file, operation, linkedFile } = entry;
    const kind = file?.kind ?? inferProjectFileKind(operation?.path ?? linkedFileName(linkedFile) ?? '');
    const isNew = linkedFile ? linkedFile.change === 'created' : file && (before ? !before.has(file.name) : recordedNewFiles.has(file.name));
    const priority = (kind === 'html' ? 0 : 2) + (isNew ? 0 : 1);
    return { entry, kind, isNew, priority };
  }).sort((a, b) => a.priority - b.priority);
}

function linkedFileName(file: LinkedFileChange | undefined): string | undefined {
  return file?.path.split(/[/\\]/).pop();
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
