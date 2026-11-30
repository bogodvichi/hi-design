import { lazy, Suspense, useLayoutEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { LoginGate } from './auth/LoginGate';
import { MatrixLoader } from './components/MatrixLoader';
import { NativeScrollbars, PreviewOverlayStyles } from '@open-design/components';
import { artifactPreviewPath, taskArtifactPreviewHref } from './runtime/artifact-preview-link';
import { TaskPreviewTabContext } from './components/TaskPreviewTabContext';
import { parseRoute } from './router';
import { COMMENT_APPEARANCE_CSS } from './runtime/comment-appearance';

const Workbench = lazy(() => import('./App').then(module => ({ default: module.App })));
const ArtifactBrowserPreview = lazy(() => import('./components/ArtifactBrowserPreview'));

export function AppEntry() {
  const [entry] = useState(() => {
    const url = new URL(window.location.href);
    const legacy = url.pathname.replace(/\/$/, '') === artifactPreviewPath;
    const slide = Number(url.searchParams.get('slide'));
    const initialSlide = Number.isSafeInteger(slide) && slide > 0 ? slide - 1 : null;
    const taskId = url.searchParams.get('task');
    const fileName = url.searchParams.get('file');
    if (legacy && taskId && fileName) {
      return {
        legacy: false,
        redirect: taskArtifactPreviewHref(taskId, fileName, initialSlide, url.searchParams.get('conversation')),
        preview: { taskId, initialFile: fileName, initialSlide },
      };
    }
    const route = parseRoute(url.pathname);
    return {
      legacy,
      redirect: null,
      preview: url.searchParams.get('preview') === '1' && route.kind === 'project' && route.fileName
        ? { taskId: route.projectId, initialFile: route.fileName, initialSlide }
        : null,
    };
  });
  const [ready, setReady] = useState(!entry.redirect);
  const [preview, setPreview] = useState(entry.preview);
  useLayoutEffect(() => {
    if (!entry.redirect) return;
    window.history.replaceState(window.history.state, '', entry.redirect);
    setReady(true);
  }, [entry.redirect]);
  const previewContext = preview && {
    ...preview,
    close() {
      const url = new URL(window.location.href);
      url.searchParams.delete('preview');
      url.searchParams.delete('slide');
      window.history.replaceState(window.history.state, '', url);
      setPreview(null);
    },
  };
  return (
    <MotionConfig reducedMotion="user">
      <NativeScrollbars />
      <PreviewOverlayStyles />
      <style>{COMMENT_APPEARANCE_CSS}</style>
      <LoginGate>
        <Suspense fallback={
          <div className="od-loading-shell">
            <MatrixLoader />
            <span>Loading HiDesign…</span>
          </div>
        }>
          {ready && (entry.legacy ? <ArtifactBrowserPreview /> : (
            <TaskPreviewTabContext.Provider value={previewContext}>
              <Workbench />
            </TaskPreviewTabContext.Provider>
          ))}
        </Suspense>
      </LoginGate>
    </MotionConfig>
  );
}
