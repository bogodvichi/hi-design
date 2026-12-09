import { readFileSync } from 'node:fs';
import postcss, { type ChildNode, type Declaration, type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const homeHeroCss = readFileSync(new URL('../../src/styles/home/home-hero.css', import.meta.url), 'utf8');
const homeHeroStyles = postcss.parse(homeHeroCss);
const composerSurfaceStyles = postcss.parse(readFileSync(new URL('../../src/components/composer/ComposerSurface.module.css', import.meta.url), 'utf8'));
const entranceCss = readFileSync(new URL('../../src/styles/entrance.css', import.meta.url), 'utf8');
const routinesStyles = postcss.parse(readFileSync(new URL('../../src/styles/viewer/routines.css', import.meta.url), 'utf8'));
const shellStyles = postcss.parse(readFileSync(new URL('../../src/styles/shell.css', import.meta.url), 'utf8'));
const entryShellSource = readFileSync(new URL('../../src/components/EntryShell.tsx', import.meta.url), 'utf8');
const projectViewSource = readFileSync(new URL('../../src/components/ProjectView.tsx', import.meta.url), 'utf8');

function cssRule(selector: string, styles: { nodes?: readonly ChildNode[] } = homeHeroStyles): Rule {
  const rule = styles.nodes?.find(
    (node): node is Rule => node.type === 'rule' && node.selectors.includes(selector),
  );
  if (!rule) throw new Error(`Missing CSS block for ${selector}`);
  return rule;
}

function ruleValue(rule: Rule, property: string): string {
  const declaration = rule.nodes.find(
    (node): node is Declaration => node.type === 'decl' && node.prop === property,
  );
  if (!declaration) throw new Error(`Missing CSS property ${property} for ${rule.selector}`);
  return declaration.value;
}

describe('home hero composer visual contract', () => {
  it('keeps the inner prompt frame inset from the outer tray', () => {
    const outerCard = cssRule('.home-hero__composer-card');
    const innerCard = cssRule('.home-hero__input-card');

    expect(ruleValue(outerCard, 'padding')).toBe(
      'var(--spacing-4) var(--spacing-4) var(--spacing-8)',
    );
    expect(ruleValue(outerCard, 'border-radius')).toBe('20px');
    expect(ruleValue(innerCard, 'border-radius')).toBe('16px');
  });

  it('uses the shared workspace background and preserves the Home composer surface colors', () => {
    const shell = cssRule('.workspace-shell', shellStyles);
    const outerCard = cssRule('.home-hero__composer-card');
    const focusedOuterCard = cssRule('.home-hero__composer-card:focus-within');
    const innerCard = cssRule(".input[data-composer-surface-part='input']", composerSurfaceStyles);

    expect(ruleValue(shell, 'background')).toBe('var(--veil-shell)');
    expect(homeHeroCss).not.toContain('.workspace-shell:has(.entry-main__view-home');
    expect(ruleValue(outerCard, 'background')).toBe('#f5f5f5');
    expect(ruleValue(focusedOuterCard, 'background')).toBe('#f5f5f5');
    expect(ruleValue(innerCard, 'background')).toBe('var(--composer-surface-background)');
    expect(ruleValue(cssRule('.input', composerSurfaceStyles), '--composer-surface-background'))
      .toBe('#fff');

    const explicitDark = cssRule(":global([data-theme='dark']) .input", composerSurfaceStyles);
    expect(ruleValue(explicitDark, '--composer-surface-background')).toBe('#181818');

    const darkMedia = composerSurfaceStyles.nodes.find(
      (node) => node.type === 'atrule' && node.name === 'media' && node.params === '(prefers-color-scheme: dark)',
    );
    if (darkMedia?.type !== 'atrule' || !darkMedia.nodes) throw new Error('Missing system dark theme rules');
    const systemDark = cssRule(':global(html:not([data-theme])) .input', darkMedia);
    expect(ruleValue(systemDark, '--composer-surface-background')).toBe('#181818');
  });

  it('uses the shared borderless elevation while resting and editing', () => {
    const innerCard = cssRule(".input[data-composer-surface-part='input']", composerSurfaceStyles);

    expect(ruleValue(innerCard, 'border')).toBe('0');
    expect(ruleValue(innerCard, 'box-shadow')).toBe('var(--composer-surface-shadow)');
    expect(homeHeroCss).not.toContain('.home-hero__input-card:focus-within');
  });

  it('clips the shared focus animation at the outer edge of the border', () => {
    const focusBeam = cssRule('.focusBeam', composerSurfaceStyles);

    expect(ruleValue(focusBeam, 'overflow')).toBe('clip');
    expect(ruleValue(focusBeam, 'overflow-clip-margin')).toBe('border-box');
  });

  it('keeps the shared input frame out of entrance transforms', () => {
    const projectInput = cssRule('.composer-surface--project > .home-hero__input-card');

    expect(entranceCss).not.toMatch(/home-hero__input-card/);
    expect(ruleValue(projectInput, 'animation')).toBe('none');
    expect(ruleValue(projectInput, 'transform')).toBe('none');
  });

  it('removes the hidden current-workspace row from both project composer layouts', () => {
    const hiddenCurrentWorkspace = cssRule(
      ':is(.chat-composer-fixed-layer, .chat-composer-slot) .composer-outside-contexts--current-only',
      routinesStyles,
    );

    expect(ruleValue(hiddenCurrentWorkspace, 'display')).toBe('none');
  });

  it('uses a compact model switcher with a flexible wrapper in Home and project composers', () => {
    expect(entryShellSource).toMatch(/<InlineModelSwitcher\s+compact\b/);
    expect(projectViewSource).toMatch(/<InlineModelSwitcher\s+compact\b/);
    expect(projectViewSource).not.toContain('<AvatarMenu');

    const wrappers = [
      cssRule('.home-hero__execution-switcher'),
      cssRule('.app .composer-row .home-hero__execution-switcher', routinesStyles),
      cssRule('.chat-composer-fixed-layer .composer-row .home-hero__execution-switcher', routinesStyles),
    ];
    for (const wrapper of wrappers) {
      expect(ruleValue(wrapper, 'min-width')).toBe('0');
      expect(ruleValue(wrapper, 'flex')).toBe('0 1 auto');
    }
  });

  it('lets the bottom-anchored directory menu override the shared downward placement', () => {
    const upwardPanel = cssRule(
      ".home-hero__working-dir-picker [data-testid='working-dir-panel'][data-placement='up']",
    );

    expect(ruleValue(upwardPanel, 'top')).toBe('auto');
    expect(ruleValue(upwardPanel, 'bottom')).toBe('calc(100% + 6px)');
  });
});
