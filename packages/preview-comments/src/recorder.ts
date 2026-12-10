// Shared by the URL and srcDoc selection bridges. Observations stay in the
// document until the user picks a comment target.
export const PREVIEW_COMMENT_RECORDER = `function(selectorFor, prepareDialogClose, observedPager, isActivePager, publishObservedLayer){
  var viewSteps = new Map();
  var observedRoutes = new Map();
  var replayedRoute = null;
  var activeRouteHref = null;
  var lastObservedClick = null;
  var initialRoute = null;
  var initialRouteObserver = null;
  var confirmedRoutePages = new Map();
  var layers = new Map();
  var tabs = new WeakMap();
  var closedDialogs = new Map();
  var rowExpansions = new Map();
  var replayedExpansions = new Map();
  var dragged = null;
  var stopDropObservation = null;
  var expandIcon = '.h-table__expand-icon';
  var expandedCell = '.h-table__expanded-cell';
  var tabPanelSelector = '[role="tabpanel"], .tab-pane';
  var pending = null;
  var mainSelector = 'main, [role="main"]';
  var navigationSelector = 'nav, [role="navigation"]';
  var dialogSelector = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .el-dialog__wrapper, .el-message-box__wrapper';
  var popupSelector = '[popover], [data-popper-placement], [x-placement], [role="menu"], [role="listbox"], [role="grid"], [role="tree"]';
  var popupControlSelector = '[aria-haspopup]:not([aria-haspopup="false"])[aria-controls]';
  var disclosureSelector = ':is(button:not([role="tab"]), [role="button"])[aria-controls][aria-expanded]';
  var disclosureLabel = 'aria-controls:';
  var inputSelector = 'input:not([type]), input:is([type="text"], [type="search"], [type="date"], [type="time"], [type="month"], [type="week"], [type="datetime-local"]), [role="combobox"]';

  function normalize(text){ return (text || '').replace(/\\s+/g, ' ').trim(); }
  var viewControlSelector = '[data-od-view-key]:not(main):not([role="main"]), aside [title], [role="navigation"] [title]';
  var pageSizeControlSelector = '.h-pagination__sizes .h-select__wrapper';
  var huiDialogSelector = '.h-overlay-dialog[role="dialog"]';
  var huiCloseSelector = 'button.h-dialog__headerbtn';
  function viewId(value){
    return /^[a-z][a-z0-9_-]{0,100}$/i.test(value || '') ? value : null;
  }
  function siblingViewId(elements){
    var ids = Array.from(elements).filter(function(el){ return !el.childElementCount; })
      .map(function(el){ return normalize(el.textContent); })
      .filter(function(id){ return /[_-]/.test(id) && viewId(id); });
    return ids.length === 1 ? ids[0] : null;
  }
  function abilityId(control){
    var declared = viewId(control?.getAttribute('data-od-view-key'));
    if (declared || !control?.matches('aside [title], [role="navigation"] [title]')) return declared;
    var id = siblingViewId(control.children);
    return id && control.title.includes(id) ? id : null;
  }
  function abilityKey(main){
    if (!main) return null;
    var heading = main.querySelector('h1, h2, [role="heading"][aria-level="1"], [role="heading"][aria-level="2"]');
    var id = viewId(main.getAttribute('data-od-view-key'))
      || (heading && siblingViewId(Array.from(heading.parentElement.children).filter(function(el){ return el !== heading; })));
    return id ? key('ability:' + id) : null;
  }
  function isAbilityControl(control){ return Boolean(abilityId(control)); }
  function specializedControl(target){
    var expand = target?.closest?.(expandIcon);
    if (expand && rowExpansionIcon(expand.closest('tr')) === expand) return expand;
    var size = target?.closest?.(pageSizeControlSelector);
    if (size) return size;
    for (var el = target?.closest?.(viewControlSelector); el; el = el.parentElement?.closest(viewControlSelector)) {
      if (isAbilityControl(el)) return el;
    }
    return null;
  }
  function isCloseControl(control){
    return control?.matches('button:not([type="submit"])')
      && (control.matches(huiDialogSelector + ' ' + huiCloseSelector)
        || /^(关闭|取消|close|cancel)$/i.test(normalize(control.getAttribute('aria-label') || control.title || control.textContent)));
  }
  function observedDialogClose(layer){
    return resolveDialogClose(layer, closedDialogs.get(layerContentKey(layer)));
  }
  function resolveDialogClose(layer, saved){
    if (!saved || saved.contentKey !== layerContentKey(layer)) return null;
    var matches;
    try { matches = document.querySelectorAll(saved.selector); } catch (_) { return null; }
    var control = matches.length === 1 && matches[0];
    if (!control) return null;
    return layer.contains(control) && isCloseControl(control) && rendered(control)
      && matchesLabel(control, saved.label) ? control : null;
  }
  function label(control, includeHidden){
    var ability = abilityId(control);
    if (ability) return 'ability:' + ability;
    if (control.matches(pageSizeControlSelector)) return '每页条数';
    if (control.matches(huiDialogSelector + ' ' + huiCloseSelector)) return '关闭';
    var field = control.matches(inputSelector);
    return normalize(control.getAttribute('aria-label')
      || (field && Array.from(control.labels || []).map(function(el){
        return includeHidden ? el.textContent : el.innerText ?? el.textContent;
      }).join(' '))
      || (field && control.getAttribute('placeholder'))
      || (!field && (control.title || control.textContent)));
  }
  function matchesLabel(control, saved){
    if (saved?.startsWith(disclosureLabel)) return disclosureLabel + disclosureId(control) === saved;
    return (label(control) || control.id) === saved || label(control, true) === saved;
  }
  function key(text){
    var hash = 0;
    for (var i = 0; i < text.length; i++) hash = Math.imul(hash, 31) + text.charCodeAt(i);
    return (hash >>> 0).toString(36);
  }
  function viewState(){
    var main = document.querySelector(mainSelector);
    if (main?.closest('[aria-busy="true"], [inert]')) return null;
    var heading = Array.from(main?.querySelectorAll('h1, [role="heading"][aria-level="1"]') || []).find(rendered);
    var viewKey = abilityKey(main) || (heading && key(normalize(heading.textContent)));
    return viewKey && { main:main, key:viewKey, route:window.location.hash };
  }
  function hasDefaultViewRoute(main){
    return window.location.hash === '' && !abilityKey(main)
      && (main?.getAttribute('data-od-route-key') === '' || Boolean(document.querySelector('a[href^="#/"]')));
  }
  function routeHref(control){
    if (!control?.matches('a[href^="#/"]') || !control.closest(navigationSelector)) return null;
    var href = control.getAttribute('href');
    return href.length <= 1024 && !/\\s/.test(href) ? href : null;
  }
  function routeState(){
    var links = Array.from(document.querySelectorAll('a[aria-current="page"][href^="#/"]')).filter(function(link){
      return routeHref(link) && rendered(link);
    });
    var mains = Array.from(document.querySelectorAll(mainSelector)).filter(rendered);
    var main = mains.length === 1 ? mains[0] : null;
    var marker = main?.getAttribute('data-od-route-key');
    var link = links.length === 1 ? links[0] : null;
    var href = routeHref(link);
    var content = main?.firstElementChild;
    var blocked = '[aria-busy="true"], [inert]';
    var pageKey = (marker || content) && !main.closest(blocked) && !content?.matches(blocked) && (!marker || marker === href)
      ? key(JSON.stringify(marker ? ['declared', marker] : [pageShape(main), pageShape(content)])) : null;
    return { link:link, href:href, main:main, content:content, marker:marker, pageKey:pageKey };
  }
  function pageShape(el){
    if (!el) return null;
    return [el.localName, el.id, el.getAttribute('role'), Array.from(el.classList).filter(function(name){
      return !/^(?:is-|active$|loading$)/.test(name);
    }).sort()];
  }
  function hashViewKey(surface){
    if (!rendered(surface) || surface.closest('[aria-busy="true"], [inert], ' + dialogSelector)
      || !surface.firstElementChild) return null;
    return key(JSON.stringify([pageShape(surface), pageShape(surface.firstElementChild)]));
  }
  function hashViewStep(target){
    var hash = window.location.hash;
    if (!hash.startsWith('#/') || hash.length > 1024 || /\\s/.test(hash)
      || Array.from(document.querySelectorAll('a[href^="#/"]')).some(routeHref)) return null;
    var surface = target?.closest(mainSelector + ', section');
    // Some routers render the active page directly inside a plain app shell.
    // Keep that shell's rendered child as part of the route identity.
    if (!surface && !target?.closest(dialogSelector + ', ' + popupSelector)) {
      surface = target?.firstElementChild ? target : target?.parentElement;
      if (surface === document.body || surface === document.documentElement) return null;
    }
    var pageKey = hashViewKey(surface);
    var selector = pageKey && uniqueSelector(surface);
    return selector && { kind:'view', selector:selector, routeHash:hash, routePageKey:pageKey };
  }
  function hashViewMatches(step){
    if (window.location.hash !== step.routeHash) return false;
    try {
      var surfaces = document.querySelectorAll(step.selector);
      return surfaces.length === 1 && hashViewKey(surfaces[0]) === step.routePageKey;
    } catch (_) { return false; }
  }
  function routeContentChanged(before, after){
    return Boolean(after.pageKey && after.pageKey !== before.pageKey
      && (after.marker || after.main !== before.main || after.content !== before.content));
  }
  function routeSurfaceReady(state){
    // Unmarked views need a content landmark as well as a new shell. A plain
    // loading container can appear after the router has highlighted its link.
    var content = state.content;
    var landmarks = '[role="tablist"] [role="tab"], form :is(input, select, textarea), table tbody tr';
    return state.marker || (content && !content.matches('[hidden], [aria-hidden="true"], [role="progressbar"], [role="status"]')
      && (content.matches(landmarks) || content.querySelector(landmarks)));
  }
  function routeScopeMatches(step, control, state){
    if (!control || state.link !== control || state.href !== step.routeHash || !state.pageKey) return false;
    try {
      var matches = document.querySelectorAll(step.selector);
      return matches.length === 1 && matches[0] === state.main;
    } catch (_) { return false; }
  }
  function routeMatches(step, control, state){
    return routeScopeMatches(step, control, state) && (!step.routePageKey || step.routePageKey === state.pageKey);
  }
  function activeRouteMatches(step, control, state){
    return activeRouteHref === step.routeHash && routeScopeMatches(step, control, state);
  }
  function confirmRoutePage(state, replayedStep){
    if (!state.href || !state.pageKey) return;
    activeRouteHref = state.href;
    if (!confirmedRoutePages.has(state.href) && confirmedRoutePages.size < 32) confirmedRoutePages.set(state.href, state.pageKey);
    if (replayedStep) replayedRoute = replayedStep;
  }
  function routePageConfirmed(state){
    return state.href && state.pageKey && (activeRouteHref === state.href || confirmedRoutePages.get(state.href) === state.pageKey);
  }
  function makeRouteStep(state, trigger, triggerLabel){
    var selector = uniqueSelector(state.main);
    return selector && trigger && triggerLabel && triggerLabel.length <= 160 && state.pageKey
      && { kind:'view', selector:selector, trigger:trigger, triggerLabel:triggerLabel,
        routeHash:state.href, routePageKey:state.pageKey };
  }
  function stopInitialRouteObservation(){
    initialRouteObserver?.disconnect();
    initialRouteObserver = null;
  }
  function observeInitialRoute(witness){
    if (!initialRouteObserver || !window.document?.documentElement) return;
    var state = routeState();
    if (!state.link || !state.pageKey || (!routeSurfaceReady(state) && !state.main?.contains(witness))) return;
    initialRoute = makeRouteStep(state, uniqueSelector(state.link), label(state.link));
    confirmRoutePage(state);
    stopInitialRouteObservation();
  }
  function rendered(el){
    if (!el?.isConnected || el.hidden || el.getAttribute('aria-hidden') === 'true' || !el.getClientRects().length) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }
  function dialogSurface(layer){
    if (!layer?.matches('.h-overlay')) return layer;
    var dialogs = Array.from(layer.children).filter(function(child){
      return child.matches(huiDialogSelector) && rendered(child);
    });
    return dialogs.length === 1 ? dialogs[0] : null;
  }
  function disclosureId(control){
    if (!control?.matches(disclosureSelector) || !['true', 'false'].includes(control.getAttribute('aria-expanded'))) return '';
    var id = normalize(control.getAttribute('aria-controls'));
    return id && id.length <= 140 && !/\\s/.test(id) ? id : '';
  }
  function disclosurePanel(control){
    var id = disclosureId(control);
    var panel = id && document.getElementById(id);
    if (!panel || panel.contains(control) || document.querySelectorAll('[id=' + JSON.stringify(id) + ']').length !== 1) return null;
    return ['absolute', 'fixed'].includes(getComputedStyle(panel).position) ? panel : null;
  }
  function disclosureOwners(panel){
    if (!panel?.id || !['absolute', 'fixed'].includes(getComputedStyle(panel).position)) return [];
    return Array.from(document.querySelectorAll(disclosureSelector)).filter(function(control){
      return disclosureId(control) === panel.id && !panel.contains(control);
    });
  }
  function disclosureLayer(target){
    for (var el = target?.closest('[id]'); el; el = el.parentElement?.closest('[id]')) {
      if (disclosureOwners(el).length) return el;
    }
    return null;
  }
  function disclosureStep(panel){
    var controls = disclosureOwners(panel).filter(function(control){
      return disclosurePanel(control) === panel && allows(control, 'click');
    });
    var control = controls.length === 1 && controls[0];
    var trigger = control && uniqueSelector(control);
    var selector = trigger && uniqueSelector(panel);
    return selector && { kind:'popover', selector:selector, trigger:trigger,
      triggerLabel:disclosureLabel + panel.id, triggerAction:'click' };
  }
  function matchesDisclosureOpener(step, control, panel){
    if (!step.triggerLabel?.startsWith(disclosureLabel)) return true;
    // A lazily mounted panel can be absent until its recorded opener runs.
    if (!panel) return !document.getElementById(disclosureId(control));
    return disclosurePanel(control) === panel;
  }
  function layerKind(el){
    if (!rendered(el) || el.hasAttribute('data-od-comment-alt-hint')) return null;
    if (el.matches(dialogSelector)) return 'dialog';
    if (el.matches('[popover]')) return el.matches(':popover-open') ? 'popover' : null;
    var owners = disclosureOwners(el);
    if (owners.length) return owners.some(function(control){
      return disclosurePanel(control) === el && control.getAttribute('aria-expanded') === 'true' && rendered(control);
    }) ? 'popover' : null;
    var position = getComputedStyle(el).position;
    if (el.matches(popupSelector)) {
      if (position === 'absolute' || position === 'fixed') return 'popover';
      // Inline submenus belong to a disclosure control inside the outer popup.
      var parent = el.id && el.parentElement?.closest(popupSelector);
      if (parent && layerKind(parent) === 'popover' && Array.from(parent.querySelectorAll(popupControlSelector)).some(function(control){
        return !el.contains(control) && control.getAttribute('aria-controls').split(/\\s+/).includes(el.id);
      })) return 'popover';
    }
    // A portal can render a fixed modal form without dialog semantics.
    return position === 'fixed' && el.parentElement === document.body && el.querySelector('form') ? 'dialog' : null;
  }
  function visibleLayers(){
    var elements = new Set(document.querySelectorAll(dialogSelector + ', ' + popupSelector));
    for (var control of document.querySelectorAll(disclosureSelector)) {
      var panel = disclosurePanel(control);
      if (panel) elements.add(panel);
    }
    for (var el of document.body.children) elements.add(el);
    var visible = new Map();
    for (var el of elements) {
      var kind = layerKind(el);
      if (kind) visible.set(el, kind);
    }
    return visible;
  }
  function activeLayer(el, step){
    if (step.hoverDisplay || step.dropTarget) return transientKey(el, true);
    if (step.kind === 'popover' && step.observedSurface) return transientKey(el, true);
    return layerKind(el) === step.kind || (step.kind === 'popover' && passiveAction(step.triggerAction) && transientKey(el));
  }
  function matchesLayer(el, step){
    if (!activeLayer(el, step)) return false;
    if (step.triggerLabel?.startsWith(disclosureLabel) && disclosureLabel + el.id !== step.triggerLabel) return false;
    if (!step.contentKey) return true;
    var current = layerContentKey(el);
    return current === step.contentKey || current === step.nestedContentKey;
  }
  function layerContentKey(el){
    return key(normalize(el.innerText ?? el.textContent));
  }
  function passiveAction(action){
    return ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'contextmenu', 'keydown', 'pointerdown'].includes(action);
  }
  function keyForEvent(event){
    var value = event.key?.length === 1 ? event.key.toUpperCase() : event.key;
    if (!/^(?:Arrow(?:Up|Down|Left|Right)|F10|[A-Z0-9/?])$/.test(value || '')) return '';
    return (event.ctrlKey ? 'Control+' : '') + (event.altKey ? 'Alt+' : '')
      + (event.shiftKey ? 'Shift+' : '') + (event.metaKey ? 'Meta+' : '') + value;
  }
  function matchesShortcut(control, chord){
    return normalize(control.getAttribute('aria-keyshortcuts')).split(' ').some(function(key){
      return key.toLowerCase() === chord.toLowerCase();
    });
  }
  function allowsPassiveKey(control, chord){
    if (!chord || control.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
    return /^(?:Arrow(?:Up|Down|Left|Right)|Shift\\+F10|(?:Shift\\+)?[/?])$/.test(chord) || matchesShortcut(control, chord);
  }
  function transientKey(el, inline){
    if (!el?.isConnected || !el.matches('div, aside, section, ul, ol, span, p')
      || el.hidden || !el.getClientRects().length) return null;
    var style = getComputedStyle(el);
    if ((!inline && !['absolute', 'fixed'].includes(style.position)) || style.display === 'none' || style.visibility === 'hidden'
      || style.opacity === '0' || !normalize(el.innerText ?? el.textContent)) return null;
    return layerContentKey(el);
  }
  function transientSurfaces(control){
    var candidates = new Set(document.querySelectorAll('[role="tooltip"], [id][hidden], [id][aria-hidden="true"]'));
    for (var el of [...(control.parentElement?.children || []), ...document.body.children]) {
      if (el.id) candidates.add(el);
    }
    return candidates;
  }
  function uniqueSelector(el){
    var selector = selectorFor(el);
    return selector && selector.length <= 1024 && document.querySelectorAll(selector).length === 1 ? selector : null;
  }
  function registerObservedLayer(el, control, step, view){
    var parent = Array.from(layers.values()).reverse().find(function(entry){
      return entry.element !== el && entry.element.contains(control) && activeLayer(entry.element, entry.steps.at(-1));
    });
    layers.set(el, { element:el, kind:step.kind, parent:parent, parentContentKey:parent && layerContentKey(parent.element),
      steps:[step], viewKey:view?.key, originView:!parent && hashViewStep(control), control:control });
    publishObservedLayer?.();
  }
  function ownsTooltip(control, tooltip){
    return tooltip?.matches('[role="tooltip"]') && !tooltip.contains(control)
      && (control.contains(tooltip) || control.parentElement === tooltip.parentElement
      || (tooltip.id && control.getAttribute('aria-describedby')?.split(/\\s+/).includes(tooltip.id)));
  }
  function observeCssHover(control, trigger, triggerLabel){
    if (!control.matches(':hover')) return;
    var candidates = Array.from(document.querySelectorAll('[role="tooltip"]')).filter(function(tooltip){
      return ownsTooltip(control, tooltip) && transientKey(tooltip, true);
    });
    if (candidates.length !== 1) return;
    var tooltip = candidates[0];
    var display = getComputedStyle(tooltip).display;
    if (!['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table'].includes(display)) return;
    function hasMatchingRule(rules){
      return Array.from(rules).some(function(rule){
        if (rule.selectorText) return !rule.selectorText.includes(',') && /:hover\\b/.test(rule.selectorText)
          && rule.style.display === display && tooltip.matches(rule.selectorText);
        if (!rule.cssRules) return false;
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) return false;
        if (typeof CSSSupportsRule !== 'undefined' && rule instanceof CSSSupportsRule && !CSS.supports(rule.conditionText)) return false;
        return hasMatchingRule(rule.cssRules);
      });
    }
    var hasHoverRule = Array.from(document.styleSheets).some(function(sheet){
      try { return !sheet.disabled && (!sheet.media?.mediaText || matchMedia(sheet.media.mediaText).matches) && hasMatchingRule(sheet.cssRules); }
      catch (_) { return false; }
    });
    var selector = hasHoverRule && uniqueSelector(tooltip);
    if (!selector) return;
    registerObservedLayer(tooltip, control, { kind:'popover', selector:selector, trigger:trigger, triggerLabel:triggerLabel,
      triggerAction:'pointerover', hoverDisplay:display, contentKey:layerContentKey(tooltip) }, viewState());
    return true;
  }
  function dragKey(el, source){
    var id = el?.id || el?.getAttribute('data-key') || el?.getAttribute('aria-label');
    return id && key(JSON.stringify([el.localName, id, source ? normalize(el.textContent) : '']));
  }
  function observeDrag(event){
    if (!event.isTrusted) return;
    if (event.type === 'dragstart') {
      stopDropObservation?.();
      var source = event.target?.closest?.('[draggable="true"]');
      var identity = dragKey(source, true);
      var trigger = identity && rendered(source) && uniqueSelector(source);
      dragged = trigger ? { element:source, trigger:trigger, triggerLabel:'drag:' + identity, view:viewState() } : null;
      return;
    }
    var original = dragged;
    dragged = null;
    if (event.type !== 'drop' || !original || !event.dataTransfer || event.dataTransfer.files.length) return;
    var recipient = event.target;
    var recipientKey = dragKey(recipient);
    var recipientSelector = recipientKey && rendered(recipient) && uniqueSelector(recipient);
    var view = viewState();
    if (!recipientSelector || recipient.contains(original.element)
      || original.view?.key !== view?.key || original.view?.main !== view?.main || original.view?.route !== view?.route) return;
    var candidates = '[id], [data-key], [hidden]';
    var before = new Map(Array.from(recipient.querySelectorAll(candidates), function(el){ return [el, transientKey(el, true)]; }));
    var rect = recipient.getBoundingClientRect();
    var point = { x:Math.max(0, Math.min(1, (event.clientX - rect.x) / rect.width)),
      y:Math.max(0, Math.min(1, (event.clientY - rect.y) / rect.height)) };
    var frame = null;
    var observer = new MutationObserver(checkLater);
    var timeout = window.setTimeout(stop, 1000);
    stopDropObservation = stop;
    observer.observe(recipient, { subtree:true, childList:true, characterData:true, attributes:true });
    checkLater();
    function stop(){
      observer.disconnect();
      window.clearTimeout(timeout);
      if (frame !== null) window.cancelAnimationFrame(frame);
      stopDropObservation = null;
    }
    function checkLater(){
      if (frame === null) frame = window.requestAnimationFrame(function(){
        frame = null;
        var currentView = viewState();
        if (!event.defaultPrevented || view?.key !== currentView?.key || view?.main !== currentView?.main
          || view?.route !== currentView?.route) { stop(); return; }
        var changed = Array.from(recipient.querySelectorAll(candidates)).filter(function(el){
          var current = transientKey(el, true);
          return current && current !== before.get(el);
        });
        if (changed.length !== 1) return;
        var el = changed[0];
        var selector = uniqueSelector(el);
        if (selector) registerObservedLayer(el, original.element, {
          kind:'popover', selector:selector, trigger:original.trigger, triggerLabel:original.triggerLabel, triggerAction:'drop',
          dropTarget:{ selector:recipientSelector, key:recipientKey }, triggerPoint:point, contentKey:layerContentKey(el)
        }, view);
        stop();
      });
    }
  }
  function replayDrop(step, scope){
    if (!window.DragEvent || !window.DataTransfer || !step.dropTarget) return false;
    var source, recipient, result;
    try {
      var sources = document.querySelectorAll(step.trigger);
      var recipients = document.querySelectorAll(step.dropTarget.selector);
      var results = document.querySelectorAll(step.selector);
      if (sources.length !== 1 || recipients.length !== 1 || results.length > 1) return false;
      source = sources[0];
      recipient = recipients[0];
      result = results[0];
    } catch (_) { return false; }
    if (!source?.matches('[draggable="true"]') || step.triggerLabel !== 'drag:' + dragKey(source, true)
      || dragKey(recipient) !== step.dropTarget.key || !rendered(source) || !rendered(recipient)
      || source.closest('[inert], [aria-disabled="true"]') || recipient.closest('[inert], [aria-disabled="true"]')
      || recipient.contains(source) || (result && !recipient.contains(result))
      || (scope && (!scope.contains(source) || !scope.contains(recipient)))) return false;
    var transfer = new DataTransfer();
    function dispatch(target, type, point){
      var box = target.getBoundingClientRect();
      return target.dispatchEvent(new DragEvent(type, { dataTransfer:transfer, bubbles:true, cancelable:true, composed:true,
        clientX:box.left + box.width * (point?.x ?? 0.5), clientY:box.top + box.height * (point?.y ?? 0.5) }));
    }
    if (!dispatch(source, 'dragstart')) return false;
    try {
      if (transfer.files.length) return false;
      dispatch(recipient, 'dragenter', step.triggerPoint);
      if (dispatch(recipient, 'dragover', step.triggerPoint)) return false;
      dispatch(recipient, 'drop', step.triggerPoint);
      return true;
    } finally { dispatch(source, 'dragend'); }
  }
  function rowExpansionIcon(row){
    if (!row?.closest('table.h-table__body')) return null;
    var controls = Array.from(row.querySelectorAll(expandIcon)).filter(function(icon){ return icon.closest('tr') === row; });
    return controls.length === 1 ? controls[0] : null;
  }
  function expansionKey(row){
    var id = row.getAttribute('data-row-key') || row.getAttribute('data-key') || row.id;
    var first = Array.from(row.cells).find(function(cell){ return !cell.querySelector(expandIcon) && normalize(cell.textContent); });
    return id ? key('key:' + id) : first && key('cell:' + normalize(first.textContent));
  }
  function expansionPanel(row, icon){
    var panel = row.nextElementSibling?.querySelector(':scope > td' + expandedCell);
    return icon.classList.contains('h-table__expand-icon--expanded') && rendered(panel) ? panel : null;
  }
  function expansionTriggerLabel(control){
    if (!control || (!control.matches(expandIcon) && (!control.matches('button[type="button"], [role="button"]') || control.form))) return null;
    return 'hui-row-expand:' + key(control.matches(expandIcon) ? 'expand-icon' : control.localName + ':' + label(control));
  }
  function expansionState(step, table){
    if (!table?.matches('table.h-table__body') || document.querySelectorAll(step.selector).length !== 1) return null;
    var matches = Array.from(table.tBodies).flatMap(function(body){ return Array.from(body.rows); }).filter(function(row){
      return rowExpansionIcon(row) && expansionKey(row) === step.contentKey;
    });
    if (matches.length !== 1) return null;
    var row = matches[0];
    var icon = rowExpansionIcon(row);
    var controls = step.triggerLabel === 'hui-row-expand' ? [icon]
      : Array.from(row.querySelectorAll(expandIcon + ', button[type="button"], [role="button"]')).filter(function(control){
        return control.closest('tr') === row && expansionTriggerLabel(control) === step.triggerLabel;
      });
    var opener = controls.filter(function(control){ return allows(control, 'click'); });
    return { opener:opener.length === 1 ? opener[0] : null, expanded:icon.classList.contains('h-table__expand-icon--expanded'), panel:expansionPanel(row, icon) };
  }
  function expansionRecordKey(tableSelector, rowKey){ return [activeRouteHref, tableSelector, rowKey].join(' '); }
  function confirmReplayedExpansion(step){
    var record = expansionRecordKey(step.selector, step.contentKey);
    if (replayedExpansions.has(record) || replayedExpansions.size < 32) replayedExpansions.set(record, step);
  }
  function allows(control, action, owner){
    if (!rendered(control) || control.closest('[inert], [aria-disabled="true"], :disabled')) return false;
    if (passiveAction(action)) return (!owner || owner.contains(control))
      && !control.closest('input[type="file"], input[type="password"], [contenteditable]:not([contenteditable="false"])')
      && !(control.form && control.matches('input[type="submit"], input[type="image"], input[type="reset"], button:not([type="button"])'));
    if (action === 'click' && control.form && control.matches('input[type="submit"], input[type="image"], input[type="reset"], button:not([type="button"])')) return false;
    if (control.matches(inputSelector) && !control.matches('input[type="password"], input[type="file"], [contenteditable]')) {
      return (!owner || owner.contains(control)) && (action === 'click' || typeof control.focus === 'function');
    }
    if (action === 'focus' || (control.form && control.type !== 'button')) return false;
    if (disclosureId(control)) return !owner || owner.contains(control);
    if (isAbilityControl(control) || control.matches(pageSizeControlSelector)) return !owner;
    if (control.matches(expandIcon)) return rowExpansionIcon(control.closest('tr')) === control && (!owner || owner.contains(control));
    if (isCloseControl(control) && control.closest(dialogSelector)) return true;
    if (control.matches('[role="tab"]')) return action === 'click' && Boolean(control.closest('[role="tablist"]'));
    var nav = control.closest(navigationSelector);
    if (control.matches('a')) return !owner && nav && control.getAttribute('href')?.startsWith('#');
    if (owner) return owner.contains(control) && control.matches('button[type="button"], [role="button"], [role="menuitem"], ' + popupControlSelector);
    return control.matches('button[type="button"], [role="button"]')
      || nav && control.matches('li, [role="menuitem"]');
  }
  function ownsTabPanel(control, panel){
    var tablist = control.closest('[role="tablist"]');
    if (!tablist || panel.contains(tablist)) return false;
    if (control.getAttribute('aria-controls') === panel.id && panel.id
      || control.id && panel.getAttribute('aria-labelledby')?.split(/\\s+/).includes(control.id)) return true;
    for (var group = panel.parentElement; group && group !== document.body; group = group.parentElement) {
      var lists = Array.from(group.querySelectorAll('[role="tablist"]')).filter(function(list){ return !panel.contains(list); });
      if (lists.length) return lists.length === 1 && lists[0] === tablist;
    }
    return false;
  }
  function scopedTrigger(step, scope){
    var selector = step.kind === 'tab' ? '[role="tab"]'
      : inputSelector + ', button[type="button"], [role="button"], [role="menuitem"], ' + popupControlSelector + ', ' + disclosureSelector;
    var matches = Array.from(scope.querySelectorAll(selector)).filter(function(control){
      return allows(control, step.triggerAction, scope) && matchesLabel(control, step.triggerLabel);
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function observe(event){
    if (!event.isTrusted || !document.body) return;
    var action = event.type;
    if (action === 'click') {
      if (event === lastObservedClick) return;
      lastObservedClick = event;
    }
    var passive = passiveAction(action);
    if (!passive && action !== 'click' && action !== 'focus') return;
    if (action === 'keydown' && (event.repeat || event.isComposing)) return;
    var chord = action === 'keydown' ? keyForEvent(event) : '';
    var control = action === 'click' && specializedControl(event.target)
      || event.target?.closest?.(inputSelector + ', button, a[href], li, [role="menuitem"], [role="button"], [role="tab"], ' + popupControlSelector
        + (passive ? ', [aria-describedby], [aria-keyshortcuts], [tabindex], [data-od-id], [id]' : ''));
    if (chord && (event.target === document.body || event.target === document.documentElement)) {
      var shortcuts = Array.from(document.querySelectorAll('[aria-keyshortcuts]')).filter(function(candidate){
        return rendered(candidate) && matchesShortcut(candidate, chord);
      });
      control = shortcuts.length === 1 ? shortcuts[0] : null;
    }
    if (!control) {
      if (action === 'click') { pending?.confirm(); pending?.stop(); }
      return;
    }
    if (action === 'keydown' && !allowsPassiveKey(control, chord)) return;
    var hover = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter'].includes(action);
    if (hover && control.contains(event.relatedTarget)) return;
    if (action === 'pointerdown' && event.button !== 0) return;
    // A click can immediately follow focus on the same input. Check the focus
    // observation before taking the click's new baseline.
    pending?.confirm(control);
    var owner = Array.from(layers.values()).reverse().find(function(layer){
      return layer.element.contains(control) && activeLayer(layer.element, layer.steps.at(-1));
    });
    if (hover && owner?.steps.at(-1)?.hoverDisplay) return;
    if (!allows(control, action, owner?.element)) return;
    var trigger = uniqueSelector(control);
    var triggerLabel = control.matches(expandIcon) ? 'hui-row-expand' : label(control) || (passive && control.id);
    if (!trigger || !triggerLabel || triggerLabel.length > 160) return;
    pending?.stop();
    if (action === 'pointerover' && observeCssHover(control, trigger, triggerLabel)) return;
    var tablist = !passive && control.matches('[role="tab"]') && control.closest('[role="tablist"]');
    var beforeTabs = tablist && new Set(Array.from(document.querySelectorAll(tabPanelSelector)).filter(rendered));
    var beforeView = viewState();
    var row = action === 'click' && control.closest('tr');
    var rowIcon = row && rowExpansionIcon(row);
    var rowWasCollapsed = rowIcon && !rowIcon.classList.contains('h-table__expand-icon--expanded');
    var rowTriggerLabel = rowWasCollapsed && expansionTriggerLabel(control);
    var href = action === 'click' && !owner && routeHref(control);
    var beforeRoute = href && routeState();
    var originView = !owner && hashViewStep(control);
    if (beforeRoute) {
      stopInitialRouteObservation();
      if (beforeRoute.href !== href) activeRouteHref = null;
    }
    var before = visibleLayers();
    var disclosureBefore = action === 'click' && !disclosureId(control) && control.getAttribute('aria-expanded') === 'false';
    var surfaceBefore = (passive || disclosureBefore)
      && new Map(Array.from(transientSurfaces(control), function(el){ return [el, transientKey(el, disclosureBefore)]; }));
    var rect = passive && action !== 'keydown' && control.getBoundingClientRect();
    var triggerPoint = rect?.width > 0 && rect.height > 0 && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? { x:Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
        y:Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) } : undefined;
    var triggerPointer = ['mouse', 'pen', 'touch'].includes(event.pointerType) ? event.pointerType : undefined;
    var closing = action === 'click' && isCloseControl(control) && control.closest(dialogSelector);
    var closeKey = closing && before.has(closing) && layerContentKey(closing);
    var dismissal = closeKey && { selector:trigger, label:triggerLabel, contentKey:closeKey };
    var publishClose = dismissal && prepareDialogClose?.(closing, dismissal);
    for (var [el, entry] of layers) {
      if (!activeLayer(el, entry.steps.at(-1))) layers.delete(el);
    }
    var beforeKey = owner?.kind === 'popover' ? layerContentKey(owner.element) : null;
    var frame = null;
    var timeout = window.setTimeout(stop, 1000);
    var observer = new MutationObserver(schedule);
    pending = { control:control, action:action, confirm:confirm, stop:stop };
    observer.observe(document.body, {
      subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['open', 'hidden', 'aria-hidden', 'aria-modal', 'aria-selected', 'aria-current', 'aria-busy', 'aria-expanded', 'aria-controls',
        'data-od-route-key', 'href', 'inert', 'role', 'style', 'class', 'data-popper-placement', 'x-placement']
    });
    document.addEventListener('toggle', schedule, true);
    schedule();

    function stop(){
      observer.disconnect();
      document.removeEventListener('toggle', schedule, true);
      window.clearTimeout(timeout);
      if (frame !== null) window.cancelAnimationFrame(frame);
      pending = null;
    }
    function schedule(){
      if (frame === null) frame = window.requestAnimationFrame(function(){ frame = null; confirm(); });
    }
    function confirm(witness){
      if (rowWasCollapsed && expansionPanel(row, rowIcon)) {
        var table = row.closest('table');
        var tableSelector = uniqueSelector(table);
        var rowKey = expansionKey(row);
        if (tableSelector && rowKey && rowTriggerLabel) {
          var step = { kind:'details', selector:tableSelector, trigger:trigger, triggerLabel:rowTriggerLabel, contentKey:rowKey };
          var recordKey = expansionRecordKey(tableSelector, rowKey);
          if (expansionState(step, table)?.panel && (rowExpansions.has(recordKey) || rowExpansions.size < 32)) {
            var pager = observedPager?.(table);
            rowExpansions.set(recordKey, pager ? { ...step, pager:pager } : step);
          }
        }
        stop();
        return;
      }
      if (closeKey) {
        if (!rendered(closing)) {
          if (closedDialogs.size < 32 || closedDialogs.has(closeKey)) {
            closedDialogs.set(closeKey, dismissal);
          }
          publishClose?.();
          stop();
        }
        return;
      }
      if (tablist) {
        var panels = Array.from(document.querySelectorAll(tabPanelSelector)).filter(function(panel){
          if (beforeTabs.has(panel) || !rendered(panel) || panel.contains(tablist)) return false;
          return ownsTabPanel(control, panel);
        });
        var panel = panels.length === 1 && panels[0];
        var selector = panel && uniqueSelector(panel);
        if (selector) {
          tabs.set(panel, { kind:'tab', selector:selector, trigger:trigger, triggerLabel:triggerLabel, triggerAction:'click' });
          stop();
        }
        return;
      }
      if (beforeRoute) {
        var afterRoute = routeState();
        if (beforeRoute.href !== href && afterRoute.href === href && afterRoute.link
          && matchesLabel(afterRoute.link, triggerLabel) && routeContentChanged(beforeRoute, afterRoute)
          && (routeSurfaceReady(afterRoute) || afterRoute.main?.contains(witness))) {
          var observedRoute = makeRouteStep(afterRoute, uniqueSelector(afterRoute.link), triggerLabel);
          if (observedRoute) {
            if (observedRoutes.has(href) || observedRoutes.size < 32) observedRoutes.set(href, observedRoute);
            confirmRoutePage(afterRoute);
            if (confirmedRoutePages.has(href)) confirmedRoutePages.set(href, afterRoute.pageKey);
            layers.clear();
            stop();
          }
        }
        return;
      }
      var afterView = viewState();
      var ability = abilityId(control);
      var viewChanged = ability
        ? afterView && afterView.key === key('ability:' + ability)
        : control.closest(navigationSelector + ', ' + mainSelector);
      var returningToDefault = originView && action === 'click' && !ability && afterView?.route === ''
        && control.closest(navigationSelector)
        && !Array.from(visibleLayers().keys()).some(function(layer){ return !before.has(layer); });
      if ((!originView || returningToDefault) && !owner && action === 'click'
        && viewChanged && beforeView && afterView && beforeView.key !== afterView.key) {
        var selector = uniqueSelector(afterView.main);
        var route = afterView.route;
        // The click and the changed view establish navigation. A fragment, if
        // changed, is additional evidence to verify after replaying the click.
        var hasRoute = !ability && route !== beforeView.route && route.length <= 1024 && !/\\s/.test(route);
        var viewId = [activeRouteHref, afterView.key].join(' ');
        if (selector && (viewSteps.has(viewId) || viewSteps.size < 32)) {
          viewSteps.set(viewId, { kind:'view', selector:selector, trigger:trigger, triggerLabel:triggerLabel,
            contentKey:afterView.key, routeHash:hasRoute ? route : undefined });
          publishObservedLayer?.();
        }
        layers.clear();
        stop();
        return;
      }
      var visible = visibleLayers();
      var opened = Array.from(visible.keys()).filter(function(el){ return !before.has(el); });
      var expandedDisclosure = disclosureBefore && control.getAttribute('aria-expanded') === 'true';
      var unmarked = new Set();
      if (passive || expandedDisclosure && !opened.length) {
        for (var candidate of new Set([...surfaceBefore.keys(), ...transientSurfaces(control)])) {
          var inline = expandedDisclosure && control.parentElement?.contains(candidate);
          var currentKey = transientKey(candidate, inline);
          var changed = expandedDisclosure ? !surfaceBefore.get(candidate) : surfaceBefore.get(candidate) !== currentKey;
          if (currentKey && changed && !candidate.contains(control)
            && candidate !== control && !opened.includes(candidate)) {
            visible.set(candidate, 'popover');
            opened.push(candidate);
            unmarked.add(candidate);
          }
        }
      }
      var disclosed = disclosurePanel(control);
      if (disclosed) opened = opened.filter(function(el){ return el === disclosed; });
      // HUI's fixed portal wrapper can also match the generic form dialog.
      opened = opened.filter(function(el){ return visible.get(el) !== 'dialog' || dialogSurface(el) === el; });
      opened = opened.filter(function(el){
        return (!control.matches(pageSizeControlSelector) || el.matches('.h-select__popper'))
          && !opened.some(function(outer){ return outer !== el && visible.get(outer) === visible.get(el) && outer.contains(el); });
      });
      var el = opened.length === 1 ? opened[0] : null;
      if (el && !el.contains(control)) {
        var selector = uniqueSelector(el);
        if (selector) {
          var kind = visible.get(el);
          var step = { kind:kind, selector:selector, trigger:trigger,
            triggerLabel:kind === 'popover' && el === disclosed ? disclosureLabel + el.id : triggerLabel, triggerAction:action };
          if (passive) Object.assign(step, { triggerKey:chord || undefined, triggerPoint:triggerPoint, triggerPointer:triggerPointer });
          if (expandedDisclosure && unmarked.has(el)) step.observedSurface = true;
          if (passive || kind === 'popover' || el.matches(huiDialogSelector + ', .el-message-box__wrapper')) step.contentKey = layerContentKey(el);
          layers.set(el, { element:el, kind:kind, parent:owner, parentContentKey:beforeKey,
            steps:[step], viewKey:afterView?.key, originView:originView, control:control });
          stop();
        }
        return;
      }
      // Visible panel controls can change its content in place, as when
      // paging a calendar. Each labelled action must continue the observed chain.
      if (opened.length || action !== 'click' || beforeKey === null || !visible.has(owner.element)
        || !control.matches('button[type="button"][aria-label], button[type="button"][title]')) return;
      var afterKey = layerContentKey(owner.element);
      if (beforeKey === afterKey) return;
      if (owner.steps.at(-1).contentKey === beforeKey) {
        owner.steps.push({ ...owner.steps[0], trigger:trigger, triggerLabel:triggerLabel, triggerAction:action, contentKey:afterKey });
      }
      stop();
    }
  }
  function stepsFor(target, captureCurrentRoute){
    if (captureCurrentRoute) observeInitialRoute(target);
    pending?.confirm(captureCurrentRoute ? target : undefined);
    var view = viewState();
    var layer = Array.from(layers.values()).reverse().find(function(entry){
      var step = entry.steps.at(-1);
      return activeLayer(entry.element, step) && (entry.element.contains(target)
        || (passiveAction(step.triggerAction) && entry.control?.contains(target)));
    });
    var popup = target.closest(popupSelector + ', [id]');
    while (popup && layerKind(popup) !== 'popover') popup = popup.parentElement?.closest(popupSelector + ', [id]');
    var popupSelectorPath = popup && layerKind(popup) === 'popover' && uniqueSelector(popup);
    var visibleOnly = popupSelectorPath ? [{ kind:'popover', selector:popupSelectorPath, contentKey:layerContentKey(popup) }] : [];
    var nested = popupSelectorPath && popup !== layer?.element ? visibleOnly : [];
    if (nested.length) layer = null;
    var child = null;
    for (var entry = layer; entry; entry = entry.parent) {
      if (entry.viewKey !== view?.key || !activeLayer(entry.element, entry.steps.at(-1))) return visibleOnly;
      var currentSelector = uniqueSelector(entry.element);
      if (!currentSelector) return visibleOnly;
      var parentSelector = entry.parent && uniqueSelector(entry.parent.element);
      var previousParent = entry.parent?.steps[0].selector;
      var currentSteps = entry.steps.map(function(step){
        var trigger = step.trigger;
        if (previousParent && parentSelector && trigger?.startsWith(previousParent + ' > ')) {
          trigger = parentSelector + trigger.slice(previousParent.length);
        } else if (trigger?.startsWith(step.selector + ' > ')) {
          trigger = currentSelector + trigger.slice(step.selector.length);
        }
        return { ...step, selector:currentSelector, trigger:trigger };
      });
      var last = currentSteps.at(-1);
      if (matchesLayer(entry.element, last)) {
        var dismiss = entry.kind === 'dialog' && closedDialogs.get(layerContentKey(entry.element));
        if (dismiss && resolveDialogClose(entry.element, dismiss)) nested.unshift({ ...last, dismiss:dismiss });
        else nested.unshift(...currentSteps);
      }
      else {
        if (!last.contentKey || child?.parentContentKey !== last.contentKey || !entry.element.contains(child.element)) return visibleOnly;
        nested.unshift(...currentSteps.slice(0, -1), { ...last, nestedContentKey:layerContentKey(entry.element) });
      }
      child = entry;
    }
    var steps = [];
    if (observedRoutes.size || (captureCurrentRoute && (initialRoute || replayedRoute))) {
      var current = routeState();
      var insideRoute = current.main && (current.main.contains(target) || layer);
      var knownRoute = observedRoutes.get(current.href) || (captureCurrentRoute
        && (replayedRoute?.routeHash === current.href ? replayedRoute : initialRoute));
      if (insideRoute && knownRoute && current.link && matchesLabel(current.link, knownRoute.triggerLabel)
        && activeRouteMatches(knownRoute, current.link, current)) {
        var currentTrigger = uniqueSelector(current.link);
        if (currentTrigger) steps.push({ ...knownRoute, trigger:currentTrigger });
      }
    }
    var hashView = !steps.length && (child?.originView || (captureCurrentRoute && hashViewStep(target)));
    if (hashView) steps.push(hashView);
    var viewStep = view && viewSteps.get([activeRouteHref, view.key].join(' '));
    if (viewStep?.routeHash !== undefined && viewStep.routeHash !== view.route) viewStep = null;
    if (viewStep && viewStep.contentKey === view?.key && (view.main.contains(target) || layer)) steps.push(viewStep);
    var selector = !hashView && !viewStep && layer && view && uniqueSelector(view.main);
    if (selector) steps.push({ kind:'view', selector:selector, contentKey:view.key,
      routeHash:hasDefaultViewRoute(view.main) ? '' : undefined });
    var seenContainers = new Set();
    function addAncestorSteps(el){
      var chain = [];
      for (var panel = el; panel && panel !== document.body; panel = panel.parentElement) {
        if (seenContainers.has(panel)) continue;
        var step = tabs.get(panel);
        if (panel.matches(expandedCell)) {
          var row = panel.parentElement?.previousElementSibling;
          var table = row?.closest('table');
          var tableSelector = table && uniqueSelector(table);
          var record = tableSelector && expansionRecordKey(tableSelector, expansionKey(row));
          step = record && rowExpansions.get(record);
          var restored = captureCurrentRoute && record && replayedExpansions.get(record);
          if (restored && (!restored.pager || isActivePager?.(table, restored.pager))) {
            if (!step) step = restored;
            else if (!step.pager && restored.pager) step = { ...step, pager:restored.pager };
          }
          if (!step || expansionState(step, table)?.panel !== panel) continue;
        }
        if (!step || !rendered(panel)) continue;
        seenContainers.add(panel);
        chain.unshift(step);
      }
      steps.push(...chain);
    }
    for (var step of nested) {
      if (step.trigger) addAncestorSteps(document.querySelector(step.trigger));
      steps.push(step);
    }
    addAncestorSteps(target);
    return steps;
  }
  initialRouteObserver = new MutationObserver(function(){ observeInitialRoute(); });
  initialRouteObserver.observe(document.documentElement, { subtree:true, childList:true, attributes:true,
    attributeFilter:['aria-current', 'aria-busy', 'class', 'hidden', 'inert', 'data-od-route-key'] });
  observeInitialRoute();
  window.setTimeout(stopInitialRouteObservation, 5000);
  return { observe:observe, stepsFor:stepsFor, allows:allows, label:label, matchesLabel:matchesLabel, scopedTrigger:scopedTrigger,
    passiveAction:passiveAction, allowsPassiveKey:allowsPassiveKey, ownsTooltip:ownsTooltip, observeDrag:observeDrag, replayDrop:replayDrop,
    endPress:function(cancelled){
      var press = pending;
      if (press?.action !== 'pointerdown') return;
      if (!cancelled) press.confirm();
      if (pending === press) press.stop();
    },
    matchesLayer:matchesLayer, visibleLayers:visibleLayers, dialogSurface:dialogSurface, ownsTabPanel:ownsTabPanel,
    disclosurePanel:disclosurePanel, disclosureLayer:disclosureLayer, disclosureStep:disclosureStep,
    matchesDisclosureOpener:matchesDisclosureOpener,
    abilityKey:abilityKey, isAbilityControl:isAbilityControl, specializedControl:specializedControl,
    hasDefaultViewRoute:hasDefaultViewRoute,
    routeHref:routeHref, routeState:routeState, hashViewStep:hashViewStep, hashViewMatches:hashViewMatches,
    routeContentChanged:routeContentChanged, routeSurfaceReady:routeSurfaceReady,
    routeMatches:routeMatches, activeRouteMatches:activeRouteMatches,
    confirmRoutePage:confirmRoutePage, routePageConfirmed:routePageConfirmed,
    observedDialogClose:observedDialogClose, resolveDialogClose:resolveDialogClose,
    expansionState:expansionState, confirmReplayedExpansion:confirmReplayedExpansion,
    beginReplay:function(control){
      pending?.stop();
      stopDropObservation?.();
      if (routeHref(control)) {
        stopInitialRouteObservation();
        activeRouteHref = null;
      }
    } };
}`;
