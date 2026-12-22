// Inline fragments for both hosted previews and offline review archives.
export const previewNavigation = {
  styles: `.icon-btn {
  width: 32px; height: 32px; background: rgba(255,255,255,0.06);
  border: 1px solid rgba(255,255,255,0.1); border-radius: 6px;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  color: #aaa; transition: all 0.2s ease; flex-shrink: 0; padding: 0;
}
.icon-btn:hover { background: rgba(255,255,255,0.12); color: #fff; border-color: rgba(255,255,255,0.2); }
.icon-btn svg { width: 16px; height: 16px; }
.icon-btn[hidden] { display: none; }
.overview-folder { color: #c0c0c0; margin: 4px 0; }
.overview-folder summary { padding: 8px 12px; cursor: pointer; overflow-wrap: anywhere; }
.overview-folder ul { list-style: none; padding-left: 12px; }
.overview-file-status { font-size: 11px; margin-left: 6px; flex-shrink: 0; }
.sidebar-item[aria-disabled="true"] { opacity: .55; cursor: default; }
.fab-btn {
  position: absolute; bottom: 16px; left: 16px; z-index: 1001;
  width: 40px; height: 40px; background: #000;
  border: 1px solid rgba(255,255,255,0.1); border-radius: 8px;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 12px rgba(0,0,0,0.4); transition: all 0.3s ease;
}
.fab-btn:hover { box-shadow: 0 4px 20px rgba(0,0,0,0.5); transform: scale(1.05); }
.fab-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }
.fab-btn .icon-bar { display: block; width: 20px; height: 2px; background: #c0c0c0; border-radius: 1px; position: relative; }
.fab-btn .icon-bar::before, .fab-btn .icon-bar::after {
  content: ''; position: absolute; left: 0; width: 20px; height: 2px; background: #c0c0c0; border-radius: 1px;
}
.fab-btn .icon-bar::before { top: -6px; }
.fab-btn .icon-bar::after { top: 6px; }
.fab-btn .nav-open, .fab-btn .nav-close { display: none; }`,
  openButton: `<button class="fab-btn hidden" id="fabBtn" type="button" title="展开菜单" aria-label="展开菜单" aria-controls="sidebar" aria-expanded="false">
  <span class="icon-bar" aria-hidden="true"></span>
  <svg class="nav-open" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 3H21C21.5523 3 22 3.44772 22 4V20C22 20.5523 21.5523 21 21 21H3C2.44772 21 2 20.5523 2 20V4C2 3.44772 2.44772 3 3 3ZM8 5H4V19H8V5ZM10 5V19H20V5H10Z"/></svg>
  <svg class="nav-close" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 5H13V19H5V5ZM19 19H15V5H19V19ZM4 3C3.44772 3 3 3.44772 3 4V20C3 20.5523 3.44772 21 4 21H20C20.5523 21 21 20.5523 21 20V4C21 3.44772 20.5523 3 20 3H4ZM7 12L11 8.5V15.5L7 12Z"/></svg>
</button>`,
  sidebar: `<div class="sidebar" id="sidebar" data-preview-page-sidebar>
  <div class="sidebar-header">
    <h3>页面列表</h3>
    <button class="icon-btn" id="collapseBtn" title="收起菜单">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
    </button>
  </div>
  <ul class="sidebar-list" id="sidebarList"></ul>
</div>`,
  script: `function mountPreviewNavigation(files, overview, select, liveReview) {
  var sidebar = document.getElementById('sidebar');
  var fabBtn = document.getElementById('fabBtn');
  var collapseBtn = document.getElementById('collapseBtn');
  var sidebarList = document.getElementById('sidebarList');
  var previewHeader = document.getElementById('previewHeader');
  function canOpen(file) { return file.url || file.content || file.path; }
  var available = overview
    ? overview.directory.length > 0
    : (files || []).filter(canOpen).length > 1;
  var externalControls = false;
  var expanded = false;
  function reportNavigation() {
    window.parent.postMessage({ type: 'od:preview-navigation-state', available: available, expanded: expanded }, '*');
  }
  function setExpanded(nextExpanded) {
    expanded = available && nextExpanded;
    sidebar.classList.toggle('expanded', expanded);
    fabBtn.classList.toggle('hidden', !available || externalControls || (!previewHeader && expanded));
    collapseBtn.hidden = !available || externalControls || Boolean(previewHeader);
    if (previewHeader) {
      var label = expanded ? '收起菜单' : '展开菜单';
      fabBtn.setAttribute('aria-expanded', String(expanded));
      fabBtn.setAttribute('aria-label', label);
      fabBtn.title = label;
    }
    if (externalControls) reportNavigation();
  }
  window.addEventListener('message', function(event) {
    if (window.parent === window || event.source !== window.parent || !event.data) return;
    if (event.data.type === 'od:preview-navigation-connect') {
      externalControls = true;
      if (previewHeader) previewHeader.hidden = true;
      setExpanded(expanded);
    } else if (event.data.type === 'od:preview-navigation-toggle' && externalControls) {
      setExpanded(!expanded);
    }
  });
  fabBtn.addEventListener('click', function() { setExpanded(previewHeader ? !expanded : true); });
  collapseBtn.addEventListener('click', function() { setExpanded(false); });
  setExpanded(Boolean(overview));
  document.addEventListener('keydown', function(event) {
    if (event.defaultPrevented || (event.target instanceof Element
      && event.target.closest('dialog[open], input, textarea, select, [contenteditable="true"]'))) return;
    var items = Array.from(sidebarList.querySelectorAll('.sidebar-item:not([aria-disabled="true"])'));
    var current = items.findIndex(function(item) { return item.classList.contains('active'); });
    if (current < 0) return;
    var previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    var next = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    if (!previous && !next) return;
    event.preventDefault();
    var target = items[current + (previous ? -1 : 1)];
    if (target) target.click();
  });
  if (!overview && (!files || files.length === 0)) {
    sidebarList.innerHTML = '<li style="padding:20px;text-align:center;color:#888;font-size:13px;">暂无页面</li>';
    return;
  }
  sidebarList.innerHTML = '';
  var homeFile = null;
  var firstItem = null;
  var fileItems = new Map();
  var pages = [];
  files.forEach(function(file, index) {
    if (!overview && !canOpen(file)) return;
    var li = document.createElement('li');
    li.className = 'sidebar-item';
    li.setAttribute('data-filepath', file.filePath || '');
    li.setAttribute('data-referenceid', file.referenceId || '');
    li.setAttribute('title', file.name);
    li.innerHTML = '<svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span class="file-name"></span>';
    li.querySelector('.file-name').textContent = file.name;
    if (overview) {
      fileItems.set(file.referenceId, li);
      if (file.unavailable || file.updated) {
        var status = document.createElement('span');
        status.className = 'overview-file-status';
        status.textContent = file.unavailable || '已更新';
        li.appendChild(status);
      }
      if (!file.url) { li.setAttribute('aria-disabled', 'true'); return; }
      li.setAttribute('role', 'button');
      li.tabIndex = 0;
    } else sidebarList.appendChild(li);
    li.addEventListener('click', function() { select(file, li); });
    if (overview) li.addEventListener('keydown', function(event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); li.click(); }
    });
    var selection = { file: file, item: li };
    pages[index] = selection;
    if (file.home && !homeFile) homeFile = selection;
    if (!firstItem) firstItem = selection;
  });
  if (overview) {
    if (overview.title !== undefined) document.title = overview.title ? overview.title + ' · 成果总览' : '成果总览';
    sidebar.querySelector('h3').textContent = '成果目录';
    var folders = new Map();
    overview.directory.forEach(function(node) {
      if (node.kind !== 'folder') return;
      var item = document.createElement('li');
      var details = document.createElement('details');
      details.open = true;
      details.className = 'overview-folder';
      var summary = document.createElement('summary');
      summary.textContent = node.name;
      var list = document.createElement('ul');
      details.append(summary, list);
      item.appendChild(details);
      folders.set(node.id, { item: item, list: list });
    });
    overview.directory.forEach(function(node) {
      var parent = folders.get(node.parentId);
      var item = node.kind === 'folder' ? folders.get(node.id).item : fileItems.get(node.id);
      if (item) (parent ? parent.list : sidebarList).appendChild(item);
    });
  }
  var defaultSelection = homeFile || firstItem;
  var params = new URL(location.href).searchParams;
  var page = Number(params.get('page'));
  if (overview) {
    defaultSelection = pages.find(function(selection) {
      return selection && selection.file.referenceId === params.get('reference');
    }) || defaultSelection;
  } else if (liveReview && Number.isInteger(page) && page > 0 && pages[page - 1]) defaultSelection = pages[page - 1];
  return { pages: pages.filter(Boolean), initial: defaultSelection, collapse: function() { setExpanded(false); } };
}`,
};

export interface PreviewArchiveNavigation {
  files: ReadonlyArray<{
    referenceId: string;
    name: string;
    filePath: string;
    url: string | undefined;
    home: boolean;
  }>;
  overview: {
    title?: string;
    directory: Array<{ id: string; parentId: string | null; kind: 'folder' | 'reference'; name?: string }>;
  };
}

export function renderPreviewArchive({
  title, data, sidebarStyles, player,
}: {
  title: string;
  data: PreviewArchiveNavigation;
  sidebarStyles?: string;
  player?: string;
}): string {
  const safeTitle = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const script = `<script>(function() {
    ${previewNavigation.script}
    var data = ${json};
    var frame = document.getElementById('mainFrame');
    var active = null;
    function highlight(file, item) {
      if (active && active !== item) {
        active.classList.remove('active');
        active.removeAttribute('aria-current');
      }
      active = item;
      active.classList.add('active');
      active.setAttribute('aria-current', 'page');
      frame.title = file.name;
    }
    function select(file, item) {
      highlight(file, item);
      ${player ? 'window.reviewPlayer.navigate(file.url);' : 'frame.src = file.url;'}
    }
    var navigation = mountPreviewNavigation(data.files, data.overview, select, false);
    function highlightPath(path) {
      var selection = navigation.pages.find(function(page) {
        return page.item === active && new URL(page.file.url, location.href).pathname === path;
      }) || navigation.pages.find(function(page) {
        return new URL(page.file.url, location.href).pathname === path;
      });
      if (selection) highlight(selection.file, selection.item);
    }
    ${player ? `frame.addEventListener('review-page-change', function(event) {
      highlightPath(new URL(event.detail, location.href).pathname);
    });
    if (frame.hasAttribute('src')) highlightPath(new URL(frame.getAttribute('src'), location.href).pathname);` : `
    frame.addEventListener('load', function() {
      try { highlightPath(frame.contentWindow.location.pathname); }
      catch (error) { /* An artifact can navigate to an external origin. */ }
    });`}
    if (navigation.initial${player ? " && new URL(location.href).searchParams.has('reference')" : ''}) {
      select(navigation.initial.file, navigation.initial.item);
    }
  })();</script>`;

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      body { display: flex; height: 100vh; overflow: hidden; }
      .archive-content { flex: 1; min-width: 0; position: relative; }
      ${player ? '#mainPanel { height: 100%; }' : ''}
      .archive-content iframe { width: 100%; height: 100%; border: 0; }
      ${sidebarStyles ? sidebarStyles + '\n' + previewNavigation.styles : ''}
    </style></head>
    <body>${sidebarStyles ? previewNavigation.sidebar : ''}<main class="archive-content"${player ? ' id="mainPanelContainer"' : ''}>
      ${sidebarStyles ? previewNavigation.openButton : ''}
      ${player ? '<div id="mainPanel">' : ''}
      <iframe id="mainFrame" name="mainFrame" title="成果预览" allowfullscreen></iframe>${player ? '</div>' : ''}
    </main>${player ?? ''}${sidebarStyles ? script : ''}</body></html>`;
}
