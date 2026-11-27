import type { PilotNavigationState } from './protocol';

// Serialized into the sandbox, where the browser's joint history also contains host entries.
export function createPilotPageNavigation(pageIdPattern: RegExp, notify: (state: PilotNavigationState) => void) {
  type Entry = { kind: 'page'; value: string } | { kind: 'hash'; value: string; state: unknown };
  const preview = window as Window & { odShowPage?: (id: string) => boolean | Promise<boolean> };
  const entries: Entry[] = [];
  let index = -1;
  let navigating = false;
  let reported: PilotNavigationState | undefined;
  const replaceState = history.replaceState.bind(history);

  function current(): Entry {
    if (typeof preview.odShowPage === 'function') {
      const pages = document.querySelectorAll('[data-od-page-id][data-od-page-active]');
      const id = pages.length === 1 ? pages[0]?.getAttribute('data-od-page-id') : null;
      if (id && pageIdPattern.test(id)) return { kind: 'page', value: id };
    }
    return { kind: 'hash', value: location.hash, state: history.state };
  }

  function report() {
    const state = { back: !navigating && index > 0, forward: !navigating && index < entries.length - 1 };
    if (state.back === reported?.back && state.forward === reported?.forward) return;
    reported = state;
    notify(state);
  }

  function observe(replace = false) {
    if (navigating) return;
    const entry = current();
    const previous = entries[index];
    if (entry.kind === 'hash' && previous?.kind === 'page' && typeof preview.odShowPage === 'function') {
      report();
      return;
    }
    if (previous?.kind === entry.kind && previous.value === entry.value) {
      entries[index] = entry;
    } else if (previous?.kind === 'hash' && (replace && entry.kind === 'hash'
      || index === 0 && !previous.value && entry.kind === 'page')) {
      entries[index] = entry;
    } else {
      entries.splice(++index, entries.length - index, entry);
    }
    report();
  }

  for (const method of ['pushState', 'replaceState'] as const) {
    const native = history[method].bind(history);
    history[method] = (state, unused, url) => {
      // Resolve a fragment against the srcdoc document, even with an authored base URL.
      native(state, unused, typeof url === 'string' && url.startsWith('#') && location.pathname === 'srcdoc'
        ? 'about:srcdoc' + url : url);
      if (document.readyState !== 'loading') observe(method === 'replaceState');
    };
  }
  document.addEventListener('DOMContentLoaded', () => observe(), { once: true });
  document.addEventListener('od:preview-page-change', () => observe());
  window.addEventListener('hashchange', () => observe());

  async function go(step: -1 | 1) {
    const next = index + step;
    const entry = entries[next];
    if (navigating || !entry) return;
    navigating = true;
    report();
    let timeout: number | undefined;
    try {
      if (entry.kind === 'page') {
        await Promise.race([
          preview.odShowPage?.(entry.value),
          new Promise<boolean>(resolve => { timeout = window.setTimeout(() => resolve(false), 2000); }),
        ]);
      } else if (location.protocol === 'about:' && location.pathname === 'srcdoc') {
        const oldURL = location.href;
        replaceState(entry.state, '', 'about:srcdoc' + entry.value);
        const newURL = location.href;
        window.dispatchEvent(new PopStateEvent('popstate', { state: entry.state }));
        if (newURL !== oldURL) {
          window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }));
          document.getElementById(entry.value.slice(1))?.scrollIntoView();
        }
      }
    } catch {
      // A prototype may reject a navigation. Keep the actual screen authoritative.
    } finally {
      window.clearTimeout(timeout);
      const shown = current();
      if (shown.kind === entry.kind && shown.value === entry.value) index = next;
      navigating = false;
      observe();
    }
  }

  return { go };
}
