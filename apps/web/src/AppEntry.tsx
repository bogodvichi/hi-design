import { lazy, Suspense } from 'react';
import { MotionConfig } from 'motion/react';
import { LoginGate } from './auth/LoginGate';
import { MatrixLoader } from './components/MatrixLoader';
import { NativeScrollbars, PreviewOverlayStyles } from '@open-design/components';
import { artifactPreviewPath } from './runtime/artifact-preview-link';
import { COMMENT_APPEARANCE_CSS } from './runtime/comment-appearance';

const Workbench = lazy(() => import('./App').then(module => ({ default: module.App })));
const ArtifactBrowserPreview = lazy(() => import('./components/ArtifactBrowserPreview'));

export function AppEntry() {
  const isArtifactPreview = window.location.pathname.replace(/\/$/, '') === artifactPreviewPath;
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
          {isArtifactPreview ? <ArtifactBrowserPreview /> : <Workbench />}
        </Suspense>
      </LoginGate>
    </MotionConfig>
  );
}
