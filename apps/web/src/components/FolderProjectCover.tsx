import { ImageProjectCover, projectFallbackVisual } from './project-cover';
import styles from './TeamSpaceView.module.css';

export function FolderProjectCover({ projectId, name, coverSrc }: {
  projectId?: string | null;
  name: string;
  coverSrc: string | null;
}) {
  const { style, initial } = projectFallbackVisual(projectId ?? name, name);
  return (
    <div className={`${styles.gridCell} ${styles.gridCellProject}`} style={style} title={name} aria-hidden="true">
      {coverSrc ? (
        <ImageProjectCover
          src={coverSrc}
          initial={initial}
          imgClassName={styles.gridCellCover ?? ''}
          glyphClassName={styles.gridCellGlyph ?? ''}
          diagnostic={`${projectId}:folder-preview`}
        />
      ) : (
        <span className={styles.gridCellGlyph}>{initial}</span>
      )}
    </div>
  );
}
