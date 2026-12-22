import { ViewModeSwitch } from '@open-design/components';
import { useEffect, useState, type ReactNode } from 'react';
import type { DeveloperToolsStatus } from '@open-design/contracts';
import { useT } from '../../i18n';
import { ChatPane } from '../ChatPane';
import { DesignFilesToggle } from '../DesignFilesToggle';
import { WorkspaceFullViewToggle } from '../WorkspaceFullViewToggle';
import { FileViewerActionBar } from '../FileViewerActionBar';
import { Icon } from '../Icon';
import { RemixIcon } from '../RemixIcon';
import app from '../../App.module.css';
import split from '../ProjectView.module.css';
import fileTabs from '../FileTab.module.css';
import workspace from '../FileWorkspace.module.css';
import toolbar from '../FileViewerToolbar.module.css';
import { DeveloperToolsMenu } from '../DeveloperToolsMenu';
import { UnifiedShareDialog } from '../UnifiedShareDialog';
import { TaskHeaderTitle } from '../TaskHeaderTitle';
import { lessonMessages } from './lessonMessages';
import { ChargingSpace } from './ChargingSpace';
import { GuideProgress, Spotlight } from './Spotlight';
import styles from './VueGuide.module.css';

type Stage = 'design' | 'start' | 'tools' | 'compile' | 'building'
  | 'ready' | 'review' | 'share';

const ignore = () => {};
const output = 'preview-dist/index.html';

function exampleStatus(stage: Stage, compiled: boolean): DeveloperToolsStatus {
  const running = stage !== 'design' && stage !== 'start';
  return {
    preview: {
      state: running ? 'running' : stage === 'start' ? 'starting' : 'stopped',
      url: running ? 'http://localhost:5173/spaces/B2-086' : null,
      pid: null, error: null, output: '', canRestart: running, generation: running ? 1 : 0,
    },
    build: stage === 'building' || compiled ? {
      id: 'example', status: compiled ? 'ready' : 'building', sourceFile: 'src/App.vue',
      outputFile: output, sourceDigest: null, outputDigest: null, startedAt: 0,
      completedAt: compiled ? 1 : null, error: null,
    } : null,
  };
}

export function GuideWorkspace({ host, close, finish, model, repo }: {
  model: ReactNode;
  repo: { repositoryUrl: string; branch: string };
  host: HTMLElement;
  close: () => void;
  finish: () => void;
}) {
  const t = useT();
  const [stage, setStage] = useState<Stage>('design');
  const [operation, setOperation] = useState(0);
  const designing = stage === 'design' || stage === 'start';
  const waiting = designing || stage === 'building';
  const sharing = stage === 'share';
  const showOutput = stage === 'ready' || sharing;
  const compiled = showOutput || stage === 'review';
  const status = exampleStatus(stage, compiled);
  const openPreview = () => {
    if (compiled) setStage('review');
  };
  const openOutput = () => { if (compiled) setStage('ready'); };
  const reviewControls = '[data-guide="local"], [data-guide="output"], [data-testid="development-results"], .task-activity, [data-user-action-card]';
  useEffect(() => {
    if (stage === 'start') {
      const timer = window.setTimeout(() => setStage('tools'), 800);
      return () => window.clearTimeout(timer);
    }
    if (stage !== 'design' && stage !== 'building') return;
    const design = stage === 'design';
    const timers = Array.from({ length: design ? 4 : 3 }, (_, index) => window.setTimeout(() => {
      setOperation(index + 1);
      if (index === (design ? 3 : 2)) setStage(design ? 'start' : 'ready');
    }, (index + 1) * (design ? 400 : 600)));
    return () => timers.forEach(window.clearTimeout);
  }, [stage]);

  const buildHint = t('vueGuide.buildHint');
  const title = t('vueGuide.chargingTitle');
  const tools = '[data-developer-tools-trigger]';
  return <>
    <div className={`app ${app.taskSurface} ${styles.task}`} data-waiting={waiting}>
      <div ref={element => { element?.toggleAttribute('inert', waiting); }}
        className={`split is-personal-project ${split.contentFrame} ${designing ? split.designFilesCollapsed : ''}`}>
        <div className={`split-chat-slot ${split.chatSlot}`}>
          <ChatPane projectId={null} projectFiles={[]} streaming={waiting} error={null}
            offlineExample centered={designing} projectMetadata={{ kind: 'prototype', framework: 'vue', defaultGitBranch: repo }}
            conversations={[]} activeConversationId={null} onSelectConversation={ignore}
            onEnsureProject={async () => null} onSend={ignore} onStop={ignore}
            messages={lessonMessages(t, status, operation)}
            onRequestOpenPreview={openPreview} onRequestOpenCompiledFile={openOutput}
            projectHeader={<TaskHeaderTitle location={t('vueGuide.parking')} name={title}
              designFilesCollapsed={designing} readOnly onRename={ignore} />}
            designFilesControl={designing && <DesignFilesToggle collapsed onToggle={ignore} />}
            composerStatus={stage === 'start' ? t('vueGuide.service')
              : stage === 'building' ? t('developerTools.build.building') : undefined}
            composerFooterAccessory={<div className="home-hero__execution-switcher">{model}</div>}
            composerWorkingDirRowAccessory={
              <DeveloperToolsMenu
                taskId="guide" conversationId="guide" assumedCapabilities
                disabled={stage !== 'tools' && stage !== 'compile'} streaming={waiting}
                example={{ status, portalHost: host, onBuild: () => {
                  if (stage === 'compile') { setOperation(0); setStage('building'); }
                } }}
                onOpenPreview={openPreview}
                onPrompt={ignore} onError={ignore} onOpenBuild={ignore} />
            } />
        </div>
        {!designing && <>
          <div className="split-resize-handle" />
          <section className="workspace" data-testid="file-workspace">
            <div className={`ws-tabs-shell ${workspace.tabsShell}`}>
              <div className="ws-tabs-bar" role="tablist">
                <button type="button" role="tab" aria-selected="false" className={`ws-tab design-files-tab ${fileTabs.tab}`}>
                  <Icon name="grid" size={16} /><span className="ws-tab-label">{t('workspace.designFiles')}</span>
                </button>
                <button type="button" role="tab" data-guide="local" aria-selected={!showOutput}
                  onClick={openPreview} className={`ws-tab ${showOutput ? '' : 'active'} ${fileTabs.tab}`}>
                  <Icon name="globe" size={16} />
                  <span className="ws-tab-label">{t('developerTools.localPreview')}</span>
                </button>
                {compiled && <button type="button" role="tab" data-guide="output" aria-selected={showOutput}
                  onClick={openOutput} className={`ws-tab ${showOutput ? 'active' : ''} ${fileTabs.tab}`}>
                  <Icon name="file" size={16} /><span className="ws-tab-label">index.html</span>
                </button>}
              </div>
              <div className="ws-tabs-actions">
                <WorkspaceFullViewToggle onToggle={ignore} />
                <DesignFilesToggle collapsed={false} onToggle={ignore} />
              </div>
            </div>
            <div className="ws-body">
              {showOutput ? <div className={`viewer-toolbar ${toolbar.toolbar}`}>
                <div className="viewer-toolbar-left">
                  <ViewModeSwitch label={t('fileViewer.viewMode')} value="preview" onChange={ignore}
                    options={[
                      { value: 'preview', label: t('fileViewer.preview'), icon: <RemixIcon name="eye-line" size={14} /> },
                      { value: 'source', label: t('fileViewer.source'), icon: <RemixIcon name="code-s-slash-line" size={14} /> },
                    ]} />
                </div>
                <FileViewerActionBar groups={[]} present={{ onClick: ignore }} edit={{ onClick: ignore }}
                  comments={{ count: 0, onClick: ignore }}
                  share={{ label: t('common.share'), onClick: () => setStage('share') }} />
              </div> : <div className="db-chrome">
                <div className="db-nav">
                  <Icon name="chevron-left" size={16} /><Icon name="chevron-right" size={16} /><Icon name="reload" size={16} />
                </div>
                <div className="db-address-form"><Icon name="globe" size={14} />
                  <span className="db-address-url">{status.preview?.url}</span>
                </div>
              </div>}
              <ChargingSpace />
            </div>
          </section>
        </>}
      </div>
      {waiting && <div className={styles.waiting} data-designing={designing}>
        {designing && <strong>{t('vueGuide.design')}</strong>}
        <GuideProgress step={designing ? 2 : 4} close={close} />
      </div>}
    </div>
    {stage === 'tools' && <Spotlight host={host} allow=".task-activity" close={close} step={3} targets={[
      ['[data-development-section="preview"]',
        t('vueGuide.serviceRunning'), t('vueGuide.serviceRunningHint'), () => setStage('compile')],
      [tools, t('vueGuide.view'), t('vueGuide.viewHint')],
    ]} />}
    {stage === 'compile' && <Spotlight host={host} close={close} step={4} targets={[
      ['[data-development-section="build"]', t('vueGuide.build'), buildHint, '[role="menuitem"]'],
      [tools, t('vueGuide.build'), buildHint],
    ]} />}
    {stage === 'review' && <Spotlight host={host} allow={reviewControls} close={close} step={5} targets={[
      ['[data-guide="output"]', t('vueGuide.compiled'), t('vueGuide.returnToBuild')],
    ]} />}
    {stage === 'ready' && <Spotlight host={host} allow={reviewControls} close={close} step={5} targets={[
      ['.viewer-toolbar .share-menu > button', t('vueGuide.compiled'), <>
        {t('vueGuide.ready')}<strong>{t('vueGuide.rebuild')}</strong>{t('vueGuide.latest')}
      </>],
    ]} />}
    {sharing && <>
      <UnifiedShareDialog portalHost={host} projectName={title} projectId="guide" workspaceId=""
        workspaceContext={null} onClose={() => setStage('ready')}
        example={{ url: 'https://example.invalid/share/charging-space', recipient: 'lin@example.com', finish }} />
      <Spotlight host={host} close={close} step={5} targets={[
        ['[data-guide-copy]', t('vueGuide.shareTitle'), t('vueGuide.copy')],
        ['[data-share-confirm]', t('vueGuide.shareTitle'), t('vueGuide.shareHint')],
      ]} />
    </>}
  </>;
}
