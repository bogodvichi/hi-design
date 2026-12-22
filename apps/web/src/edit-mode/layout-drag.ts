export const FLOW_CONTAINERS = 'body,main,div,section,article,aside,nav,header,footer,li,ul,ol,blockquote';
export const RESTRICTED_CHILDREN = 'tr,td,th,thead,tbody,tfoot,caption,dt,dd,summary,figcaption,legend,rt,rp';

// Embedded inside the srcDoc edit bridge. Only paint guides while dragging:
// the host patches source first and the refreshed document lays out the move.
export function layoutDragScript(runtimeOnly: boolean) {
  return String.raw`
  var dragPending = null;
  var justDragged = false;
  function sourceId(el) {
    if (el === document.body) return '__body__';
    return el && (el.getAttribute('data-od-id') || el.getAttribute(sourcePathAttr));
  }
  function inFlow(el) {
    var style = getComputedStyle(el);
    return !/^(absolute|fixed)$/.test(style.position) && (!style.float || style.float === 'none')
      && (!style.order || style.order === '0') && style.display !== 'none'
      && [style.gridColumnStart,style.gridRowStart].every(function(v){return !v || v === 'auto';});
  }
  function accepts(parent, el) {
    return parent && parent.matches('${FLOW_CONTAINERS}') && sourceId(parent)
      && parent.matches('ul,ol') === el.matches('li')
      && !Array.from(parent.childNodes).some(function(n){return n.nodeType === 3 && n.textContent.trim();});
  }
  function canDrag(el) {
    return el && sourceId(el) && accepts(el.parentElement, el) && inFlow(el)
      && !el.matches('${RESTRICTED_CHILDREN}') && !el.querySelector('script,style,base,link');
  }
  var dragOutline = null;
  function edgeDragSource(ev) {
    if (${runtimeOnly} || !dragOutline || activeTextEdit || !dragOutline.el.isConnected) return null;
    var r = dragOutline.rect;
    var x = ev.clientX - r.x, y = ev.clientY - r.y;
    // Match the radius of the selection handles on both sides of the outline.
    if (Math.abs(Math.min(x, y, r.width - x, r.height - y)) > 5) return null;
    if (ev.target.closest?.(hostNodeSelector) || ev.target.closest?.('[data-od-editing=true],[contenteditable=true]')) return null;
    return canDrag(dragOutline.el) ? dragOutline.el : null;
  }
  function clearGrabCursor() {
    document.documentElement.removeAttribute('data-od-layout-grab');
  }
  document.addEventListener('pointerleave', clearGrabCursor);
  function layoutAxis(parent) {
    var style = getComputedStyle(parent);
    var flex = style.display.includes('flex');
    var grid = style.display.includes('grid');
    var horizontal = flex ? !style.flexDirection.startsWith('column') : grid && !style.gridAutoFlow.startsWith('column');
    var reverse = flex && style.flexDirection.endsWith('reverse');
    if (horizontal && style.direction === 'rtl') reverse = !reverse;
    return { horizontal: horizontal, reverse: reverse };
  }
  function dropAt(drag, ev) {
    var x = ev.clientX, y = ev.clientY;
    var hit = document.elementFromPoint ? document.elementFromPoint(x, y) : ev.target;
    if (!hit || drag.el.contains(hit) || hit.closest(hostNodeSelector) || hit.closest('[contenteditable=true]')) return null;
    var parent = hit;
    while (parent && parent !== document.documentElement) {
      if (accepts(parent, drag.el)) {
        // Reserve the edges of a peer container for sorting it. Its interior
        // can accept a child, even when the container is currently empty.
        if (parent.parentElement !== drag.el.parentElement) break;
        var bounds = parent.getBoundingClientRect();
        var horizontal = layoutAxis(parent.parentElement).horizontal;
        var pos = horizontal ? x - bounds.left : y - bounds.top;
        var size = horizontal ? bounds.width : bounds.height;
        var edge = Math.min(20, size / 4);
        if (pos >= edge && pos <= size - edge) break;
      }
      parent = parent.parentElement;
    }
    if (!parent || parent === document.documentElement || drag.el.contains(parent)) return null;
    var axis = layoutAxis(parent);
    var children = Array.from(parent.children).filter(function(child) {
      return child !== drag.el && !isHostNode(child) && !child.matches('script,style,link,template,noscript');
    });
    var nearest = null, distance = Infinity;
    for (var child of children) {
      var rect = child.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (!sourceId(child) || !inFlow(child)) return null;
      var dx = Math.max(rect.left - x, 0, x - rect.right);
      var dy = Math.max(rect.top - y, 0, y - rect.bottom);
      var d = dx * dx + dy * dy;
      if (d < distance) { distance = d; nearest = { el: child, rect: rect }; }
    }
    var before = null, line = null;
    if (nearest) {
      var r = nearest.rect;
      var start = axis.horizontal ? r.left : r.top;
      var end = axis.horizontal ? r.right : r.bottom;
      var leading = (axis.horizontal ? x : y) < (start + end) / 2;
      before = leading !== axis.reverse ? nearest.el : children[children.indexOf(nearest.el) + 1] || null;
      if (before && !sourceId(before)) return null;
      var edge = (leading ? start : end) - 1.5;
      line = axis.horizontal
        ? { left: edge+'px', top: r.top+'px', width: '3px', height: r.height+'px' }
        : { left: r.left+'px', top: edge+'px', width: r.width+'px', height: '3px' };
    } else if (children.length) return null;
    if (parent === drag.el.parentElement && (before ? drag.el.nextElementSibling === before : !children.some(function(c) {
      return drag.el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING;
    }))) return null;
    return { parent: parent, before: before, line: line };
  }
  function cancelDrag() {
    clearGrabCursor();
    var drag = dragPending;
    dragPending = null;
    if (!drag || !drag.started) return;
    justDragged = true;
    document.documentElement.removeAttribute('data-od-layout-drag');
    if (drag.el.hasPointerCapture?.(drag.pointer)) drag.el.releasePointerCapture(drag.pointer);
    renderSelectedChromeForCurrent();
  }
  function trackLayoutDrag(ev) {
    var drag = dragPending;
    if (!drag || drag.pointer !== ev.pointerId) return;
    if (!drag.started) {
      if (Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) <= 4) return;
      drag.started = true;
      clearGrabCursor();
      document.documentElement.setAttribute('data-od-layout-drag','');
      if (ev.pointerId != null) {
        try { drag.el.setPointerCapture(ev.pointerId); } catch (e) {}
      }
      if (selectedTargetId !== drag.id) {
        setSelectedTarget(drag.id);
        window.parent.postMessage({ type: 'od-edit-select', target: selectionTarget(drag.el) }, '*');
      }
      window.getSelection()?.removeAllRanges();
    }
    ev.preventDefault();
    var drop = dropAt(drag, ev);
    renderSelectedChromeForCurrent();
    if (!drop) return;
    var layer = ensureGuidesLayer(guideSurface(drag.el));
    var r = drop.parent.getBoundingClientRect();
    addGuideNode(layer, 'od-edit-drop-zone', {
      left: r.left+'px', top: r.top+'px', width: r.width+'px', height: r.height+'px'
    });
    if (drop.line) addGuideNode(layer, 'od-edit-drop-line', drop.line);
  }
  document.addEventListener('pointerdown', function(ev){
    justDragged = false;
    if (!enabled || ev.altKey || ev.target.closest?.(hostNodeSelector)) return;
    window.parent.postMessage({ type:'od-edit-dismiss' }, '*');
    if (${runtimeOnly} || activeTextEdit || ev.button !== 0 || ev.isPrimary === false
      || ev.target.closest?.('[data-od-editing=true],[contenteditable=true]')) return;
    var el = edgeDragSource(ev);
    if (!el) {
      el = closestTarget(ev);
      var selected = findById(selectedTargetId);
      if (el && selected && selected.parentElement !== document.body && selected.contains(el)) el = selected;
      if (!canDrag(el)) return;
    }
    dragPending = { el: el, id: sourceId(el), startX: ev.clientX, startY: ev.clientY, pointer: ev.pointerId, started: false };
  }, true);
  document.addEventListener('dragstart', function(ev){
    if (enabled && !ev.altKey && !activeTextEdit) ev.preventDefault();
  }, true);
  document.addEventListener('pointerup', function(ev){
    var drag = dragPending;
    if (!drag || drag.pointer !== ev.pointerId) return;
    var drop = drag.started && enabled && dropAt(drag, ev);
    cancelDrag();
    if (!drag.started) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (drop) window.parent.postMessage({ type: 'od-edit-drag-commit', id: drag.id,
      from: sourceId(drag.el.parentElement), parent: sourceId(drop.parent), before: sourceId(drop.before) }, '*');
  }, true);
  document.addEventListener('pointercancel', cancelDrag, true);
  window.addEventListener('blur', cancelDrag);
  document.addEventListener('keydown', function(ev){
    if (dragPending && ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelDrag(); }
  }, true);
  `;
}
