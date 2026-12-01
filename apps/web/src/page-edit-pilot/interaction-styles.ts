import type { PilotStyleState } from './protocol';

export const controlStyleMarker = 'data-od-pilot-control-styles';
export const controlStyleAnchor = 'data-od-pilot-control';
export const controlPreviewMarker = 'data-od-pilot-style-state';

// Used in saved CSS and serialized into the preview so both use the same state precedence.
export function controlStateSelector(anchor: string, state: PilotStyleState) {
  const disabled = ':is(:disabled,[aria-disabled="true"],.is-disabled,.disabled)';
  const prefix = anchor + ':is(#od-pilot-control-state,*)';
  if (state === 'normal') return prefix + ':not(:where(:hover,:focus,:active,' + disabled + '))';
  if (state === 'disabled') return prefix + disabled;
  const excluded = state === 'active' ? disabled : state === 'focus' ? ':focus-visible,:active,' + disabled : ':active,' + disabled;
  return prefix + ':' + state + ':not(:where(' + excluded + '))';
}

// Keep the original specificity and rule location, including layer, media, and container conditions.
export function previewStateSelector(selector: string, marker: string) {
  return selector.replace(/\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?<!:):(focus-visible|focus|hover|active|disabled)(?![\w-])|(\.(?:is-disabled|disabled)(?![\w-])|\[(?:disabled|aria-disabled\s*=\s*(?:"true"|'true'|true))\])/gi,
    (token, pseudo: string | undefined, disabledSelector: string | undefined) => {
      const state = pseudo?.toLowerCase() ?? (disabledSelector ? 'disabled' : undefined);
      return state ? ':is(' + token + ':not(:where([' + marker + '])),[' + marker + '~="' + state + '"])' : token;
    });
}
