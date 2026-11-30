import { REMIX_ICON_PATHS } from '../components/remix-icon-paths';

export function previewDocumentHeaderStyles(baseHref: string): string {
  const logo = `${baseHref}brand-icon.svg`;
  return `
    [data-preview-header]{box-sizing:border-box;flex:none;height:calc(40px + env(safe-area-inset-top, 0px));display:flex;align-items:center;gap:8px;padding:env(safe-area-inset-top, 0px) 16px 0;border-bottom:1px solid rgb(255 255 255 / 12%);background:#202020;color:#f5f5f5;font:500 14px system-ui}
    .preview-document-brand{width:24px;height:24px;flex:none;background:currentColor;mask:url("${logo}") center/contain no-repeat}
    .preview-document-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    [data-preview-header] button:not([hidden]){display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:32px;height:32px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer}
    [data-preview-header] button[aria-pressed="true"]:not(:hover){background:#2c2c2c}
    [data-preview-header] button:hover{background:#3c3c3c}
    [data-preview-header] button:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
    [data-preview-header] #comments-toggle{padding-inline:10px}
  `;
}

/** The caller supplies an escaped title and wrapper-owned controls. */
export function previewDocumentHeader(safeTitle: string, controls = ''): string {
  return `<header data-preview-header>
    <span class="preview-document-brand" role="img" aria-label="HiDesign"></span>
    <span class="preview-document-title">${safeTitle}</span>
    ${controls}
    <button type="button" id="preview-document-fullscreen" hidden></button>
  </header>`;
}

export const PREVIEW_DOCUMENT_FULLSCREEN_SCRIPT = `<script>
  (function() {
    const button = document.getElementById('preview-document-fullscreen');
    const zh = navigator.language.startsWith('zh');
    function updateFullscreen() {
      const active = Boolean(document.fullscreenElement);
      const label = active ? (zh ? '退出全屏' : 'Exit fullscreen') : (zh ? '全屏' : 'Fullscreen');
      button.title = label;
      button.setAttribute('aria-label', label);
      const path = active ? '${REMIX_ICON_PATHS['fullscreen-exit-line']}' : '${REMIX_ICON_PATHS['fullscreen-line']}';
      button.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + path + '"/></svg>';
    }
    button.hidden = !document.fullscreenEnabled;
    updateFullscreen();
    document.addEventListener('fullscreenchange', updateFullscreen);
    button.addEventListener('click', function() {
      const action = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      action.catch(function() {});
    });
  })();
</script>`;
