import { readFileSync } from 'node:fs';
import postcss, { type Declaration, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const appWashCss = readFileSync(
  new URL('../../src/styles/app-wash.css', import.meta.url),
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

describe('desktop background styles', () => {
  it('paints a shared neutral workspace background over the body wash on active surfaces', () => {
    const entryShell = ':global(.workspace-shell):has(> :global(.workspace-shell__body) > .activeShell)';
    const projectShell = ':global(.workspace-shell):has(> :global(.workspace-shell__body) > :global(.app) > .contentFrame)';

    expect(ruleValue(entryShellCss, entryShell, 'background')).toBe('var(--content-frame-ground)');
    expect(ruleValue(projectViewCss, projectShell, '--project-content-frame-ground')).toBe('var(--content-frame-ground)');
    expect(ruleValue(projectViewCss, projectShell, 'background')).toBe('var(--project-content-frame-ground)');
    expect(ruleValue(appWashCss, '.workspace-shell[data-settings-page]', 'background')).toBe('var(--content-frame-ground)');
  });

  it('limits window-vibrancy material rules to macOS desktop hosts', () => {
    const macDesktopSelector =
      ":has(.workspace-shell--desktop[data-host-platform='darwin'])";
    const vibrancySelectors = appWashCss
      .match(
        /html(?:\.is-window-blurred)?:has\(\.workspace-shell--desktop[^)]*\)(?: body(?:::before)?)?/g,
      )
      ?.filter((selector) => !selector.includes("data-host-platform='win32'"));

    expect(vibrancySelectors).not.toBeNull();
    expect(vibrancySelectors).not.toHaveLength(0);
    expect(vibrancySelectors?.every((selector) => selector.includes(macDesktopSelector))).toBe(true);
  });
});
