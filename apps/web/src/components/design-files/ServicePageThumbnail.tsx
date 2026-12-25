import { useEffect, useRef, useState } from 'react';
import { useProjectCollabContext } from '../../collab/collab-context';
import { resolveApplicationPreview } from '../../runtime/powered-preview';
import { useThumbnailVisibility } from './useThumbnailVisibility';
import type { ServiceThumbnails } from './service-thumbnails';
import styles from './ServicePageThumbnail.module.css';

/** The old project cover may have captured an empty shell before the app
 * mounted. Share the entry's already requested bitmap, never another frame. */
export function StoppedServiceCover({ thumbnails, fallback }: { thumbnails: ServiceThumbnails; fallback: React.ReactNode }) {
  const [image, setImage] = useState<string | null>();
  useEffect(() => {
    let active = true;
    setImage(undefined);
    void thumbnails.get('index.html').then(url => { if (active) setImage(url); });
    return () => { active = false; };
  }, [thumbnails]);
  if (image === undefined) return <span className="df-image-skeleton" aria-hidden />;
  return image ? <img className="df-preview-service-cover" alt="" src={image} /> : <>{fallback}</>;
}

interface Props {
  projectId: string;
  file: string;
  enabled: boolean;
  thumbnails: ServiceThumbnails;
  hostRef: React.RefObject<HTMLDivElement | null>;
  width: number;
  height: number;
  scale: number | null;
}

export function ServicePageThumbnail({ projectId, file, enabled, thumbnails, hostRef, width, height, scale }: Props) {
  const { workspaceContext } = useProjectCollabContext();
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string>();
  const [image, setImage] = useState<string>();
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const ready = state === 'ready';
  const visible = useThumbnailVisibility(hostRef, '0px');

  useEffect(() => {
    if (!visible || !enabled) return;
    const controller = new AbortController();
    setState('loading');
    setImage(undefined);
    setUrl(undefined);
    const timer = setTimeout(() => {
      controller.abort();
      setUrl(undefined);
      setState('unavailable');
    }, 60_000);
    void thumbnails.get(file).then(async snapshot => {
      if (controller.signal.aborted) return;
      if (snapshot) {
        clearTimeout(timer);
        setImage(snapshot);
        return;
      }
      const result = await resolveApplicationPreview(projectId, file, undefined, workspaceContext, controller.signal, 'thumbnail');
      if (controller.signal.aborted) return;
      if (result.status !== 'ready') {
        setState('unavailable');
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
          setState('ready');
        }
      };
      window.addEventListener('message', onMessage, { signal: controller.signal });
      setUrl(url);
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [visible, enabled, projectId, file, workspaceContext, thumbnails]);

  return (
    <>
      {!ready && <span className={enabled && state === 'loading' ? 'df-image-skeleton' : styles.unavailable} aria-hidden />}
      {image && <img
        className={styles.snapshot}
        src={image}
        alt=""
        data-ready={ready ? 'true' : undefined}
        onLoad={() => setState('ready')}
        onError={() => { setImage(undefined); setState('unavailable'); }}
      />}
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
