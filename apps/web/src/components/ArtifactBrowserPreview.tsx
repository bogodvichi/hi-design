import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { fetchProjectFiles, fetchProjectPreviewDocument } from '../providers/registry';
import { buildSrcdoc } from '../runtime/srcdoc';
import {
  htmlHasRootRelativeProjectAssetRefs,
  normalizeRootRelativeProjectAssetRefs,
} from './file-viewer-preview-assets';
import styles from './ArtifactBrowserPreview.module.css';

export default function ArtifactBrowserPreview() {
  const t = useT();
  const [srcDoc, setSrcDoc] = useState<string | null | undefined>(undefined);
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get('task');
  const file = params.get('file');
  const slide = params.get('slide');

  useEffect(() => {
    if (!taskId || !file || !/\.html?$/i.test(file)) {
      setSrcDoc(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    document.title = file;
    void (async () => {
      const scope = await fetchProjectPreviewDocument(taskId, file, signal);
      if (!scope || signal.aborted) return null;
      const response = await fetch(scope.documentUrl, { cache: 'no-store', signal });
      if (!response.ok) return null;
      let source = await response.text();
      if (htmlHasRootRelativeProjectAssetRefs(source, null)) {
        const files = await fetchProjectFiles(taskId, { signal });
        source = normalizeRootRelativeProjectAssetRefs(
          source, file, new Set(files.map((entry) => entry.name)),
        );
      }
      const page = Number(slide);
      const deck = slide !== null && Number.isSafeInteger(page) && page > 0;
      return buildSrcdoc(source, {
        baseHref: scope.href,
        deck,
        initialSlideIndex: deck ? page - 1 : 0,
        hideDeckChrome: deck,
        deckClickNavigation: deck,
      });
    })().then((html) => {
      if (!signal.aborted) setSrcDoc(html);
    }).catch(() => {
      if (!signal.aborted) setSrcDoc(null);
    });
    return () => controller.abort();
  }, [taskId, file, slide]);

  if (srcDoc == null) {
    return (
      <main className={styles.status} role="status">
        {t(srcDoc === undefined ? 'common.loading' : 'fileViewer.previewUnavailable')}
      </main>
    );
  }
  return (
    <iframe
      className={styles.frame}
      title={file ?? t('fileViewer.preview')}
      srcDoc={srcDoc}
      sandbox="allow-scripts allow-downloads"
      referrerPolicy="no-referrer"
    />
  );
}
