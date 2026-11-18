/** Measure the All results and empty state using the panel's actual styles.
 * Inactive sections remain mounted (hidden) so tab changes share one baseline.
 * The temporary clone is inert and never becomes an interactive second picker.
 */
export function measureMentionPanel(panel: HTMLElement): number {
  const clone = panel.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
  clone.inert = true;
  clone.setAttribute('aria-hidden', 'true');
  Object.assign(clone.style, {
    position: 'fixed', left: '-10000px', top: '0', visibility: 'hidden',
    width: `${panel.getBoundingClientRect().width}px`, height: 'auto',
    maxHeight: 'none', pointerEvents: 'none', animation: 'none',
  });
  const results = clone.querySelector<HTMLElement>('.mention-results');
  if (!results) return 0;
  Object.assign(results.style, { flex: 'none', height: 'auto', maxHeight: 'none', overflow: 'visible' });
  clone.querySelectorAll('[data-mention-transient]').forEach((node) => node.remove());
  const sections = [...results.querySelectorAll<HTMLElement>('[data-mention-section]')];
  sections.forEach((section) => { section.hidden = false; });
  const empty = results.querySelector<HTMLElement>('.mention-empty');
  document.body.append(clone);
  try {
    // All groups contain results; empty sections are omitted by the caller.
    if (empty) empty.hidden = sections.length > 0;
    const allHeight = clone.getBoundingClientRect().height;
    sections.forEach((section) => section.remove());
    if (empty) empty.hidden = false;
    const emptyHeight = clone.getBoundingClientRect().height;
    return Math.ceil(Math.max(allHeight, emptyHeight));
  } finally {
    clone.remove();
  }
}
