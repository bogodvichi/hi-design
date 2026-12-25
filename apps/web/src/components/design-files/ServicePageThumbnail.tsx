import { useEffect, useRef, useState } from 'react';
import { useProjectCollabContext } from '../../collab/collab-context';
import { useT } from '../../i18n';
import { resolveApplicationPreview } from '../../runtime/powered-preview';
import { Icon } from '../Icon';
import { useThumbnailVisibility } from './useThumbnailVisibility';
import styles from './ServicePageThumbnail.module.css';

interface Props {
  projectId: string;
  file: string;
  enabled: boolean;
  hostRef: React.RefObject<HTMLDivElement | null>;
  width: number;
  height: number;
  scale: number | null;
}

export function ServicePageThumbnail({ projectId, file, enabled, hostRef, width, height, scale }: Props) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string>();
  const [ready, setReady] = useState(false);
  const visible = useThumbnailVisibility(hostRef, '0px');

  useEffect(() => {
    if (!visible || !enabled) return;
    const controller = new AbortController();
    setReady(false);
    setUrl(undefined);
    const timer = setTimeout(() => {
      controller.abort();
      setUrl(undefined);
    }, 60_000);
    void resolveApplicationPreview(projectId, file, undefined, workspaceContext, controller.signal, 'thumbnail')
      .then(result => {
        if (controller.signal.aborted) return;
        if (result.status !== 'ready') {
          clearTimeout(timer);
          return;
        }
        const { url, source: html } = result.preview;
        const origin = new URL(url).origin;
        const onMessage = (event: MessageEvent) => {
          const child = frame.current?.contentWindow;
          if (!child || event.source !== child || event.origin !== origin) return;
          if (event.data?.type === 'od:srcdoc-transport-ready') {
            child.postMessage({ type: 'od:srcdoc-transport-activate', generation: 'thumbnail', html }, origin);
          } else if (event.data?.type === 'od:thumbnail-ready') {
            clearTimeout(timer);
            controller.abort();
            setReady(true);
          }
        };
        window.addEventListener('message', onMessage, { signal: controller.signal });
        setUrl(url);
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [visible, enabled, projectId, file, workspaceContext]);

  return (
    <>
      {!ready && <span className={styles.fallback} aria-hidden>
        <Icon name="globe" size={24} />
        <span>{t('common.openPreview')}</span>
      </span>}
      {url && <iframe
        ref={frame}
        className="df-html-card-frame"
        data-ready={ready ? 'true' : undefined}
        title={file}
        src={url}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        tabIndex={-1}
        style={{ width, height, transform: scale ? `scale(${scale})` : undefined, transformOrigin: '0 0' }}
      />}
    </>
  );
}
