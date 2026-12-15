import { readFileSync } from 'node:fs';
import postcss, { type Declaration, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const workspaceBackgroundCss = readFileSync(
  new URL('../../src/styles/workspace-background.css', import.meta.url),
  'utf8',
);
const baseCss = readFileSync(
  new URL('../../src/styles/base.css', import.meta.url),
  'utf8',
);
const entryShellCss = readFileSync(
  new URL('../../src/components/EntryShell.module.css', import.meta.url),
  'utf8',
);
const projectViewCss = readFileSync(
  new URL('../../src/components/ProjectView.module.css', import.meta.url),
  'utf8',
);

function ruleValue(css: string, selector: string, property: string): string | undefined {
  const rule = postcss.parse(css).nodes.find(
    (node): node is Rule => node.type === 'rule' && node.selector === selector,
  );
  return rule?.nodes.find(
    (node): node is Declaration => node.type === 'decl' && node.prop === property,
  )?.value;
}

describe('workspace background styles', () => {
  it('uses the shared background on active workspace surfaces', () => {
    const entryShell = ':global(.workspace-shell):has(> :global(.workspace-shell__body) > .activeShell)';
    const projectShell = ':global(.workspace-shell):has(> :global(.workspace-shell__body) > :global(.app) > .contentFrame)';

    expect(ruleValue(entryShellCss, entryShell, 'background')).toBe('var(--content-frame-ground)');
    expect(ruleValue(projectViewCss, projectShell, '--project-content-frame-ground')).toBe('var(--content-frame-ground)');
    expect(ruleValue(projectViewCss, projectShell, 'background')).toBe('var(--project-content-frame-ground)');
    expect(ruleValue(workspaceBackgroundCss, '.workspace-shell[data-settings-page]', 'background')).toBe('var(--content-frame-ground)');
  });

  it('uses one solid background for the document, loading shell, and tabs on every host', () => {
    const ground = 'var(--content-frame-ground)';
    const tabChrome = '.workspace-shell[data-client-type] .workspace-tabs-chrome.app-chrome-header';

    expect(ruleValue(baseCss, 'html, body', 'background')).toBe(ground);
    expect(ruleValue(baseCss, '.od-loading-shell', 'background')).toBe(ground);
    expect(ruleValue(workspaceBackgroundCss, tabChrome, '--workspace-tab-bar-bg')).toBe(ground);
  });
});
