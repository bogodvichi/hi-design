import { INTERACTION_STATES, MANUAL_EDIT_STYLE_PROPS, type ManualEditStyles, type StyleInteraction } from './types';

// Keep one rule per field. A normal edit should still apply while hovering
// unless the artifact defines a different hover value for that field.
export function interactionRules({ scope, state, exclusions }: StyleInteraction, styles: Partial<ManualEditStyles>) {
  if (!/^[a-z0-9-]{1,64}$/.test(scope) || (state !== 'normal' && !INTERACTION_STATES.includes(state))) return null;
  const rules: Record<string, string> = {};
  for (const key of MANUAL_EDIT_STYLE_PROPS) {
    const value = styles[key]?.trim();
    if (value === undefined) continue;
    if (/[;{}<>\r\n]|\/\*|!\s*important/i.test(value)) return null;
    const prop = key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    const excluded = INTERACTION_STATES.filter(name => exclusions[key]?.includes(name));
    const suffix = state !== 'normal' ? ':' + state
      : excluded.length ? ':not(:where(:' + excluded.join(',:') + '))' : '';
    const marker = '/* od-state ' + scope + ' ' + state + ' ' + prop + ' */';
    rules[marker] = value ? marker + ' [data-od-state-key="' + scope + '"]' + suffix
      + ' { ' + prop + ': ' + value + ' !important; }' : '';
  }
  return rules;
}

export function replaceInteractionRules(css: string, rules: Record<string, string>) {
  const kept = css.split('\n').filter(line => !Object.keys(rules).some(marker => line.startsWith(marker)));
  return [...kept, ...Object.values(rules)].filter(Boolean).join('\n');
}
