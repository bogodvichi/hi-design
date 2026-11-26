/**
 * Keep artifact scripts in the normal opaque preview. Snapshots are presentation
 * input only. The host resolves source edits independently from its file.
 */
export function buildPagePilotSnapshotBridge(revision: string) {
  const encoded = JSON.stringify(revision).replace(/</g, '\\u003c');
  return `<script data-od-page-pilot-snapshot>(function () {
  var revision = ${encoded};
  var subscription = '';
  var updateTimer = null;
  var deadlineTimer = null;
  var lastHtml = '';
  function cancelScheduledSnapshot() {
    clearTimeout(updateTimer);
    clearTimeout(deadlineTimer);
    updateTimer = null;
    deadlineTimer = null;
  }
  function sendSnapshot(automatic) {
    if (!subscription || !document.body) return;
    var html = document.documentElement.cloneNode(true);
    html.querySelectorAll('script').forEach(function (script) { script.remove(); });
    var markup = (document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '') + html.outerHTML;
    if (automatic && markup === lastHtml) return;
    lastHtml = markup;
    window.parent.postMessage({
      type: 'od:page-pilot-snapshot-result', id: subscription, automatic: automatic,
      html: markup,
      scroll: { x: window.scrollX || 0, y: window.scrollY || 0 }
    }, '*');
  }
  // Frameworks may mount or fill the page asynchronously after iframe load.
  function flushChanges() {
    cancelScheduledSnapshot();
    sendSnapshot(true);
  }
  var observer = new MutationObserver(function () {
    if (!subscription) return;
    clearTimeout(updateTimer);
    updateTimer = setTimeout(flushChanges, 120);
    // Continuous runtime updates must still produce snapshots.
    if (deadlineTimer === null) deadlineTimer = setTimeout(flushChanges, 480);
  });
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data || {};
    if (data.type === 'od:page-pilot-scroll') {
      window.scrollTo(Number(data.x) || 0, Number(data.y) || 0);
    }
    if (data.type !== 'od:page-pilot-snapshot' || data.revision !== revision || typeof data.id !== 'string') return;
    if (!subscription) observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true
    });
    subscription = data.id;
    cancelScheduledSnapshot();
    sendSnapshot(false);
  }, true);
  window.parent.postMessage({ type: 'od:page-pilot-ready', revision: revision }, '*');
  window.addEventListener('keyup', function (event) {
    if (event.key === 'Control') window.parent.postMessage({ type: 'od:page-pilot-control-released' }, '*');
  }, true);
})();</script>`;
}
