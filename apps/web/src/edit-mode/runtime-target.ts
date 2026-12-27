export const MANUAL_EDIT_RUNTIME_TARGET_PREFIX = 'runtime:';

// Only authored identity attributes, never transient classes, editor markers or raw selectors.
export const NESTED_TARGET_KEYS = ['data-od-id', 'data-row-key', 'data-row-id', 'data-key', 'data-id', 'id'];
export const NESTED_TARGET_VALUE = /^[a-zA-Z0-9_.:-]{1,128}$/;
const step = ' > [a-z][a-z0-9-]*:nth-of-type\\([1-9][0-9]*\\)';
const keyed = ' [a-z][a-z0-9-]*\\[(?:' + NESTED_TARGET_KEYS.join('|') + ')="' + NESTED_TARGET_VALUE.source.slice(1, -1) + '"\\]';
const frameStep = '(?:iframe#[a-zA-Z_][a-zA-Z0-9_-]{0,100} > )';
const runtimePath = new RegExp('^(?:' + frameStep + '+body' + keyed + '(?:' + step
  + ')*|' + frameStep + '*body(?:' + step + ')+)$');

/** Runtime targets use a separate address space so they never patch a source DOM path. */
export function manualEditRuntimeSelector(id: string): string | null {
  if (!id.startsWith(MANUAL_EDIT_RUNTIME_TARGET_PREFIX)) return null;
  const selector = id.slice(MANUAL_EDIT_RUNTIME_TARGET_PREFIX.length);
  return runtimePath.test(selector) ? selector : null;
}

/** Shared by the live bridge and the exported child document. A duplicated
 * anchor is ambiguous even when only one copy currently has matching children. */
export function uniqueRuntimeElement(selector: string): Element | null {
  const anchor = selector.split(' > ', 1)[0]!;
  if (anchor !== 'body' && document.querySelectorAll(anchor).length !== 1) return null;
  const nodes = document.querySelectorAll(selector);
  return nodes.length === 1 ? nodes[0]! : null;
}

/** Both the saved page and a retained preview need to drop effects when a
 * virtualized row is recycled, and restore them when the same key returns. */
export function syncNestedOverrides(
  styles: Record<string, string>,
  scopes: Record<string, string>,
  sheet: HTMLStyleElement,
  resolve: (selector: string) => Element | null,
) {
  const css: string[] = [];
  for (const [selector, declarations] of Object.entries(styles)) {
    if (declarations && resolve(selector)) css.push(selector + ' { ' + declarations + ' }');
  }
  const next = css.join('\n');
  if (sheet.textContent !== next) sheet.textContent = next;
  for (const [selector, scope] of Object.entries(scopes)) {
    if (!/^[a-z0-9-]{1,64}$/.test(scope)) continue;
    const el = resolve(selector);
    for (const previous of document.querySelectorAll('[data-od-state-key="' + scope + '"]')) {
      if (previous !== el) previous.removeAttribute('data-od-state-key');
    }
    if (el && el.getAttribute('data-od-state-key') !== scope) el.setAttribute('data-od-state-key', scope);
  }
}
