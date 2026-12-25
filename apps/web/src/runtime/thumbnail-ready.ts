// Runs inside the isolated srcDoc. Load can precede mounting, or leave just
// the navigation bar above a failed nested application. Send no page data.
export function buildThumbnailSrcDoc(entry: string): string {
  return `<!doctype html><style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}</style>
<iframe></iframe><script>
(() => {
  const frame = document.querySelector('iframe');
  frame.src = ${JSON.stringify(entry).replaceAll('<', '\\u003c')};
  function painted(doc, depth) {
    if (!doc?.body || doc.contentType !== 'text/html' || depth > 3) return false;
    const { innerWidth: w, innerHeight: h } = doc.defaultView;
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let remaining = 4000;
    while (remaining-- && walk.nextNode()) {
      const node = walk.currentNode;
      const text = node.nodeType === Node.TEXT_NODE;
      const el = text ? node.parentElement : node;
      if (text ? !node.textContent.trim() : !el.matches('iframe,img,svg,canvas,video,input,textarea,select')) continue;
      if (!el || el.closest('script,style,template,noscript') ||
          !el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue;
      if (text) range.selectNodeContents(node);
      const rect = (text ? range : el).getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom < h * .12 || rect.top >= h ||
          rect.right < w * .12 || rect.left >= w) continue;
      if (el.matches('iframe')) {
        if (painted(el.contentDocument, depth + 1)) return true;
      } else if (!el.matches('img') || el.naturalWidth) return true;
    }
    return false;
  }
  let attempts = 0;
  function check() {
    if (painted(frame.contentDocument, 0)) parent.postMessage({ type: 'od:thumbnail-ready' }, '*');
    else if (++attempts < 80) setTimeout(check, 250);
  }
  frame.addEventListener('load', () => requestAnimationFrame(check), { once: true });
})();
</script>`;
}
