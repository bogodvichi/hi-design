import { lazy, Suspense } from 'react';
import { MotionConfig } from 'motion/react';
import { LoginGate } from './auth/LoginGate';
import { MatrixLoader } from './components/MatrixLoader';
import { NativeScrollbars, PreviewOverlayStyles } from '@open-design/components';
import { artifactPreviewPath } from './runtime/artifact-preview-link';

const Workbench = lazy(() => import('./App').then(module => ({ default: module.App })));
const ArtifactBrowserPreview = lazy(() => import('./components/ArtifactBrowserPreview'));

export function AppEntry() {
  const isArtifactPreview = window.location.pathname.replace(/\/$/, '') === artifactPreviewPath;
  return (
    <MotionConfig reducedMotion="user">
      <NativeScrollbars />
      <PreviewOverlayStyles />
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
