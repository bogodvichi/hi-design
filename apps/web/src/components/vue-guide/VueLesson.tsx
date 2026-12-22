import { useLayoutEffect, useState } from 'react';
import { useT } from '../../i18n';
import { EntryNavRail } from '../EntryNavRail';
import { AppWashKineticGrid } from '../AppWashKineticGrid';
import { readStoredRailOpen } from '../entryRailBridge';
import { readRecentlyOpenedProjects } from '../../lib/recently-opened-projects';
import { RecentProjectsSnapshot } from '../RecentProjectsStrip';
import { ModelPickerView } from '../UnifiedModelPicker';
import entry from '../EntryShell.module.css';
import { HomeHero } from '../HomeHero';
import type { GuideSurface } from './VueGuide';
import { Spotlight } from './Spotlight';
import { GuideWorkspace } from './GuideWorkspace';
import styles from './VueGuide.module.css';

const repo = { repositoryUrl: 'https://git.example.com/design/charging-space.git', branch: 'dev' };
const ignore = () => {};

export default function VueLesson({ close, finish, surface }: { surface?: GuideSurface; close: () => void; finish: () => void }) {
  const t = useT();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [connected, setConnected] = useState(false);
  const [railOpen] = useState(readStoredRailOpen);
  const [recent] = useState(() => {
    const byId = new Map(surface?.projects.map(project => [project.id, project]));
    return readRecentlyOpenedProjects().flatMap(({ id }) => byId.get(id) ?? []);
  });
  const model = surface && <ModelPickerView providers={surface.modelConnections} config={surface.config} agents={surface.agents}
    onChange={ignore} onOpenSettings={ignore} />;
  const [sent, setSent] = useState(false);
  useLayoutEffect(() => {
    // The branch popover scrolls short windows to make room for its menu.
    if (connected) host?.querySelector('.entry-main')?.scrollTo?.(0, 0);
  }, [connected, host]);
  return <div className={styles.lesson} ref={setHost}>
    {host && (sent ? <GuideWorkspace host={host} close={close} finish={finish} model={model} repo={repo} /> : <>
      <div className={`entry-shell entry-shell--no-header ${entry.shell} ${entry.activeShell} ${styles.home}`}>
        <div className={`entry${railOpen ? ' entry--rail-open' : ''}`}>
          <EntryNavRail offlineExample view="home" open={railOpen} topRightActive={false} context={surface?.workspace ?? null}
            onNewProject={ignore} onViewChange={ignore} onOpenSearch={ignore} />
          <div className={entry.contentFrame}>
            <main className="entry-main entry-main--scroll">
              <div className="entry-main__inner">
                <div className="entry-main__view-home" data-active="true">
                  <div className="home-view" data-testid="home-view">
                    <AppWashKineticGrid clipBottomTo=".home-hero" />
                    <HomeHero active={false} prompt={connected ? t('vueGuide.example') : ''} onPromptChange={ignore}
                      submitDisabled={!connected} onSubmit={() => setSent(true)} activePluginTitle={null} activeChipId={null}
                      onClearActivePlugin={ignore} pluginOptions={[]} pluginsLoading={false} pendingChipId={null}
                      pendingPluginId={null} onPickPlugin={ignore} onPickChip={ignore} contextItemCount={0} error={null}
                      executionSwitcher={model} onPickWorkingDir={ignore} onChangeDefaultGitBranch={ignore}
                      defaultGitBranch={connected ? repo : null}
                      exampleRepository={{ ...repo, portalHost: host, onSave: () => setConnected(true) }} />
                    <RecentProjectsSnapshot projects={recent} />
                  </div>
                </div>
              </div>
            </main>
          </div>
        </div>
      </div>
      <Spotlight host={host} close={close} step={connected ? 2 : 1} targets={!connected ? [
        ['[data-testid="git-repository-draft-card"]', t('vueGuide.git'), t('vueGuide.choose'), '[data-guide-save]'],
        ['[data-testid="git-branch-configure"]', t('vueGuide.git'), t('vueGuide.add')],
        ['.git-branch-picker-trigger', t('vueGuide.git'), t('vueGuide.connect')],
      ] : [
        ['.home-hero__submit', t('vueGuide.design'), t('vueGuide.send')],
      ]} />
    </>)}
  </div>;
}
