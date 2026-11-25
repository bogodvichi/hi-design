import { lazy, Suspense } from 'react';
import { MotionConfig } from 'motion/react';
import { LoginGate } from './auth/LoginGate';
import { MatrixLoader } from './components/MatrixLoader';
import { NativeScrollbars, PreviewOverlayStyles } from '@open-design/components';
import { COMMENT_APPEARANCE_CSS } from './runtime/comment-appearance';

const Workbench = lazy(() => import('./App').then(module => ({ default: module.App })));

export function AppEntry() {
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
          <Workbench />
        </Suspense>
      </LoginGate>
    </MotionConfig>
  );
}
