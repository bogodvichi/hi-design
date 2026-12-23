// Shared by the authoring frame, isolated verifier and both preview hosts.
export const REPLAY_OBSERVER = String.raw`
  var displayHistory = [], pendingDisplay;
  function digestDisplay(value){ return automaticAnchorId(value).slice(5); }
  function displayKey(el, fingerprint){
    var key = fingerprint?.key;
    if (key?.attribute === 'id' && (hui.generatedId(key.value) || hui.generatedFieldId(el.localName, key.value))) return;
    return key;
  }
  function displayNode(el, rowText){
    var fingerprint = commentFingerprint(el);
    var row = el.closest('tr, [role="row"]');
    var header = el.closest('th, [role="columnheader"]');
    var field = el.closest(hui.selectors.formGroup)?.querySelector('label');
    var key = displayKey(el, fingerprint);
    var text = el.childElementCount > 4 || el.matches('html,body,main,aside,section,form,' + hui.selectors.fields)
      ? '' : commentTargetContent(el).replace(/(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g, '');
    var popup = owningDisplayPopup(el);
    // A composite field exposes its name on the inner input. Its wrapper
    // and siblings can all be empty divs, even in the same form group.
    var composite = el.matches(hui.selectors.fields + ', [role="combobox"]');
    var input = composite && el.querySelector('input, textarea');
    var fieldHint = composite ? [el.matches(hui.selectors.selects), input?.getAttribute('placeholder'),
      input?.getAttribute('aria-label'), input?.getAttribute('name'), el.getAttribute('placeholder')] : el.getAttribute('placeholder');
    // Parent and child wrappers often have identical aggregate text. The
    // immediate structure distinguishes them without using sibling indices.
    // The document roots also contain the host's temporary picker and pin layers.
    if (!key && el.childElementCount && !composite && !row && !popup && !el.matches('html,body')) {
      text = [text, childTags(el)];
    }
    var ownerKeys = recordKeys(el);
    var table = row && row.closest('table, [role="table"], [role="grid"]');
    var tableKey = table && commentFingerprint(table)?.key;
    return { tag:el.localName, path:digestDisplay(domSelectorFor(el) || el.localName),
      identity:digestDisplay([el.localName, key, fingerprint?.attributes, fingerprint?.label,
        fingerprint?.resourceHash, fieldHint, field && commentTargetContent(field), text,
        ownerKeys, tableKey, header ? commentTargetContent(header) : row && !ownerKeys.length && (rowText ?? commentTargetContent(row)),
        popup && [displayPopupKind(popup), popupLabel(popup), childTags(el)]]) };
  }
  var dropdownSelector = '[role="listbox"], [role="menu"], ' + hui.selectors.selectMenus + ', ' + hui.selectors.menus;
  function backgroundState(){
    return displayState(null, true, true);
  }
  function displayState(expected, requirePage, ignoreDropdowns, previousLandmark, point, gapForm){
    var view = readDisplayView();
    var choices = 'input:checked, select, [aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], [aria-current="page"], main h2, [role="tabpanel"]';
    var selected = Array.from(document.querySelectorAll(choices + ', [aria-expanded="true"]')).filter(commentElementRendered).filter(function(el){
      if (gapForm && el.form === gapForm && gapForm.contains(el)
        && el.matches('select,input[type="checkbox"]') && !el.matches('[aria-controls],[aria-owns],[aria-expanded],[aria-current],[role]')) return false;
      if (!ignoreDropdowns) return true;
      if (el.closest(dropdownSelector)) return false;
      return el.matches(choices) || !dropdownTrigger(el);
    });
    var selection = selected.map(function(el){
      return el.matches('select') ? [displayNode(el).identity, el.selectedIndex] : displayNode(el).identity;
    });
    var layers = visibleDisplayPopups().filter(function(el){
      return !ignoreDropdowns || !el.matches(dropdownSelector);
    }).map(function(el){
      return [displayPopupKind(el), popupLabel(el), Array.from(el.querySelectorAll(displayOptionSelector))
        .map(function(option){ return [displayOptionValue(option), commentTargetContent(option)]; })];
    });
    var state = [view.hash,view.pageId,view.tabs,applicationDocument && view.route,
      view.pageId ? undefined : previousLandmark ?? view.landmark,selection,layers];
    // Older digests can identify intermediate controls and anchored elements,
    // but cannot prove which page a coordinate belonged to.
    if (expected && !requirePage) {
      var legacy = digestDisplay(state);
      if (Array.isArray(expected) ? expected.includes(legacy) : expected === legacy) return legacy;
    }
    for (var pager of document.querySelectorAll(hui.selectors.pager)) {
      if (!commentElementRendered(pager) || pager.querySelector('[aria-current="page"]')) continue;
      var number = hui.displayedPage(pager);
      if (Number.isSafeInteger(number) && number > 0) selection.push([domSelectorFor(pager), number]);
      else if (requirePage) return null;
    }
    var current = digestDisplay(state);
    if (point && current !== expected && independentSelectionMatches(point, selected, selection, state, expected)) return expected;
    return current;
  }
  // Old captures only store the whole view digest. For a verified point,
  // substitute one sibling choice in memory. Everything else (including
  // headings, pagination and overlays) must still match the original view.
  function independentSelectionMatches(point, selected, selection, state, expected){
    var el = point.el, position = point.position, plan = position.replay;
    var region = el.closest(pinRegionSelector);
    if (!region || activeCommentModal() || owningDisplayPopup(el)
      || plan.sourceRevision === artifactSourceRevision && pinRegionElement(position.contentPoint.region, activeCommentPage()) !== region
      || plan.layoutHash && pointLayoutHash(el) !== plan.layoutHash) return false;
    // A passive page wrapper can itself be the blank surface around panels.
    var wrapper = region.childElementCount === 1 && region.firstElementChild === el && passiveLayout(el);
    for (var [index, active] of selected.entries()) {
      var attr = active.matches('[aria-pressed="true"]') ? 'aria-pressed'
        : active.matches('[role="radio"][aria-checked="true"]') ? 'aria-checked' : null;
      if (!attr || active.closest('nav,[role="navigation"],[role="tablist"]') || owningDisplayPopup(active)) continue;
      var owner = active.closest('section,article,[role="region"],[data-comment-container]');
      if (!owner || owner.contains(el) || region.contains(owner) && !wrapper) continue;
      var peers = Array.from(active.parentElement.children).filter(commentElementRendered);
      if (peers.length < 2 || peers.length > 32 || peers.some(function(peer){
        return peer.getAttribute(attr) !== (peer === active ? 'true' : 'false')
          || peer.matches('[aria-current],[aria-controls],[aria-owns],[href],[aria-haspopup],[aria-expanded]');
      })) continue;
      var original = selection[index];
      for (var peer of peers) {
        if (peer === active) continue;
        var candidate = displayNode(peer);
        selection[index] = candidate.identity;
        var matches = digestDisplay(state) === expected;
        selection[index] = original;
        if (matches && displayCandidate(candidate) === peer) return true;
      }
    }
    return false;
  }
  function controlRegion(el){
    var region = el.parentElement?.closest(pinRegionSelector);
    var title = region && pinRegionTitle(region);
    if (title) return digestDisplay([region.localName, title]);
  }
  function displayControlNode(control){
    var node = displayNode(control);
    // A repeated filter can occur in several independently titled sections.
    // Keep the region only when the control alone is ambiguous.
    if (control.matches('button, [role="button"]') && !control.closest('tr, [role="row"]')) {
      var region = controlRegion(control);
      if (region && displayCandidate(node) !== control) node.region = region;
    }
    return node;
  }
  function matchesDisplayNode(el, node, candidate = displayNode(el)){
    return candidate.identity === node.identity && (!node.region || controlRegion(el) === node.region);
  }
  function displayCandidate(node, { ambiguous, target } = {}){
    var found, nested, pathMatch;
    for (var el of document.getElementsByTagName(node.tag)) {
      if (!commentElementRendered(el)) continue;
      var candidate = displayNode(el);
      if (!matchesDisplayNode(el, node, candidate)) continue;
      // Nested wrappers can share all text and child tags. A saved path may
      // distinguish their depth, never sibling targets or controls to click.
      if (found) {
        if (!target || !found.contains(el)) return ambiguous || null;
        nested = true;
      }
      if (target && candidate.path === node.path) {
        if (pathMatch) return null;
        pathMatch = el;
      }
      found = el;
    }
    return nested ? pathMatch : found;
  }
  // A page wrapper inherits its descendants' changing readings. Only accept
  // the sole passive surface of a verified region, with the same local point.
  var liveReadings = new WeakSet();
  function observeReading(record){
    var text = record.type === 'characterData' ? record.target : record.addedNodes[0];
    var previous = record.type === 'characterData' ? record.oldValue : record.removedNodes[0]?.nodeValue;
    if (text?.nodeType !== 3 || !previous || previous === text.nodeValue
      || !text.parentElement?.matches('dd,span,time,td')) return;
    var shape = readingShape(previous);
    if (shape !== previous && shape === readingShape(text.nodeValue)
      || text.parentElement.localName === 'td' && /^\d+\.\d+$/.test(previous) && /^\d+\.\d+$/.test(text.nodeValue)) {
      liveReadings.add(text.parentElement);
    }
  }
  // Keep record keys, local headings and structure separate from the text
  // inherited by a layout wrapper. Only a digest leaves the preview.
  function pointLayoutHash(el){
    var root = el.closest(pinRegionSelector);
    if (!root || root.childElementCount !== 1 || root.firstElementChild !== el || !passiveLayout(el)) return;
    var headings = Array.from(el.querySelectorAll('h2,h3,h4,h5,h6,[role="heading"]'))
      .filter(commentElementRendered).map(commentTargetText);
    var records = Array.from(el.querySelectorAll(recordAttributes.map(name => '[' + name + ']').join(',')), recordKey);
    var owners = recordKeys(el);
    if (!owners.length && !records.length && !headings.some(Boolean)) return;
    return digestDisplay([scopeIdentity(root)?.key, displayKey(el, commentFingerprint(el)), childTags(el),
      owners, records, headings]);
  }
  function liveLayoutTarget(position, verifiedRoot){
    var plan = position.replay, region = position.contentPoint?.region;
    if (!region || position.anchorId || plan.kind !== 'point' || plan.steps.length || plan.target.region
      || activeCommentModal() || !verifiedRoot && (plan.sourceRevision !== artifactSourceRevision
        || !position.homePoint?.view || !displayViewMatches(position.homePoint.view))) return;
    var root = verifiedRoot || pinRegionElement(region, activeCommentPage());
    var el = root?.childElementCount === 1 && root.firstElementChild;
    var verifiedLayout = verifiedRoot && plan.layoutHash;
    if (!el || el.localName !== plan.target.tag || !passiveLayout(el) || !verifiedLayout && recordKeys(el).length
      || Array.from(el.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim())
      || el.closest(pinRegionSelector) !== root || displayNode(el).path !== plan.target.path
      || !verifiedLayout && !Array.from(el.querySelectorAll('dd,span,time,td')).some(node => liveReadings.has(node))) return;
    var point = projectCommentElementPoint(root.getBoundingClientRect(), region);
    var local = projectCommentElementPoint(el.getBoundingClientRect(), plan.offset);
    if (point && local && Math.abs(point.x - local.x) <= 1 && Math.abs(point.y - local.y) <= 1) return el;
  }
  function isPassivePoint(position){
    var plan = position.replay;
    return !!artifactSourceRevision && plan.kind === 'point' && !plan.steps.length && !position.anchorId
      && !position.reference && !position.presentation && !!position.contentPoint?.region && !!position.homePoint?.view;
  }
  // Across edits the old source cannot authorize actions. Verify the current
  // page, unique region and local target before projecting a passive point.
  function revisedPointTarget(position, target){
    var plan = position.replay, home = position.homePoint.view, page = activeCommentPage();
    if (activeCommentModal() || !commentViewMatches({ view:home }, page)) return;
    var region = position.contentPoint.region;
    var landmark = displayLandmark();
    var renamed = home.landmark !== landmark;
    var root = pinRegionElement(region, page);
    if (renamed && region.heading === home.landmark) {
      if (root || !landmark) return;
      root = pinRegionElement({ ...region, heading:landmark }, page);
    }
    if (!root) return;
    if (plan.layoutHash && (!root.firstElementChild || pointLayoutHash(root.firstElementChild) !== plan.layoutHash
      || target && target !== root.firstElementChild)) return;
    // The saved view digest also covers visible detail headings, tabs,
    // selections and pagination. Only substitute the page title itself.
    if (renamed && (!home.landmark || !landmark || currentPageNavigation().length
      || !plan.layoutHash && !Array.from(document.querySelectorAll('main h2')).some(function(heading){
        return root.contains(heading) && commentElementRendered(heading) && commentTargetText(heading);
      }))) return;
    if (!target) return liveLayoutTarget(position, root);
    if (target.closest(pinRegionSelector) !== root || owningDisplayPopup(target)
      || displayNode(target).path !== plan.target.path) return;
    return target;
  }
  function displayTarget(plan, position){
    var ambiguous = {};
    var target = displayCandidate(plan.target, { target:true, ambiguous:ambiguous });
    if (target === ambiguous) return null;
    if (plan.sourceRevision !== artifactSourceRevision) {
      return position && isPassivePoint(position) ? revisedPointTarget(position, target) : null;
    }
    return target || (position && liveLayoutTarget(position));
  }
  function revealedBranch(target, pending){
    var visible = pending.visible;
    if (!visible || !target?.isConnected || visible.has(target)) return;
    var branch = target;
    while (branch.parentElement && !visible.has(branch.parentElement)) branch = branch.parentElement;
    for (var scope = branch.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      if (scope.contains(pending.element) && commentElementRendered(branch)) return displayNode(branch);
    }
  }
  // Escape and outside dismissals can return to a previously observed view
  // without a replayable input. Never join actions across an unexplained gap.
  function stepsThroughView(steps, view){
    var end = 0;
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      if (!step.before || i && steps[i - 1].effect !== step.before) break;
      if (step.effect === view) end = i + 1;
    }
    return end && end < steps.length ? steps.slice(0, end) : steps;
  }
  function paginationBinding(host, pager){
    return digestDisplay([domSelectorFor(host), domSelectorFor(pager.root)]);
  }
  function boundPagination(root, binding){
    var owner = activeCommentPage() || document, found;
    for (var host of hui.tableHosts(owner)) {
      if (!commentElementRendered(host)) continue;
      var table = hui.table(host), pager = table?.pager(owner);
      if (!pager || root && pager.root !== root || !Number.isSafeInteger(pager.size) || pager.size < 1) continue;
      var key = paginationBinding(host, pager);
      if (binding && binding !== key) continue;
      if (found) return null;
      found = { table:table, pager:pager, binding:key, page:pager.page, size:pager.size };
    }
    return found;
  }
  // The same observed page change can lead to a menu option or a point
  // outside the menu. Keep both views locally until the target is known.
  var backgroundPages = new WeakMap();
  function appendDisplayStep(history, step){
    var previous = history.at(-1);
    if (step.pagination && previous?.pagination?.binding === step.pagination.binding
      && previous.pagination.size === step.pagination.size && previous.effect === step.before) {
      history.pop();
      step.before = previous.before;
      var background = backgroundPages.get(step);
      if (background) background.before = backgroundPages.get(previous)?.before || previous.before;
      if (step.before === step.effect) return;
    }
    history.push(step);
  }
  function finishDisplay(target){
    if (!pendingDisplay) return;
    var effect = displayState();
    // A shorter table page exposes an existing container, not a new branch.
    var reveals = effect === pendingDisplay.before && revealedBranch(target, pendingDisplay);
    if (effect !== pendingDisplay.before || reveals) {
      displayHistory = stepsThroughView(displayHistory, pendingDisplay.before);
      var step = { action:pendingDisplay.action, control:pendingDisplay.control, before:pendingDisplay.before,
        effect:effect, reveals:reveals || undefined };
      var page = pendingDisplay.pagination;
      if (page && step.action === 'click' && !reveals && page.pager.size === page.size
        && page.pager.page !== page.page && Number.isSafeInteger(page.pager.page)) {
        step.pagination = { binding:page.binding, page:page.pager.page, size:page.size };
        backgroundPages.set(step, { before:page.background, effect:backgroundState() });
      }
      appendDisplayStep(displayHistory, step);
    }
    pendingDisplay = null;
  }
  function replayableControl(el){
    return !!el && (el.matches(displayTriggerSelector + ', label, [role="radio"], input[type="radio"], input[type="checkbox"], ' + displayOptionSelector)
      || hui.control(el)?.directTrigger || commentPointer.controlAt(el) === el);
  }
  function observeDisplayChange(event){
    if (!artifactSourceRevision || !event.isTrusted || displayReplayControl || event.metaKey || event.ctrlKey) return;
    var target = event.target;
    if (!target?.closest || target.closest('[data-od-comment-pin-layer],.od-scrollbar-layer') || event.altKey) return;
    var kind = event.type;
    var option = target.closest(displayOptionSelector);
    var control = option || hui.fieldFor(target) || target.closest(hui.selectors.fields + ', ' + hui.selectors.picker)
      || target.closest('label, [role="radio"]') || target.closest(displayTriggerSelector) || commentPointer.controlAt(target);
    if (target?.onclick && hui.control(target)?.directTrigger) control = target;
    if (kind === 'pointerdown' && event.button !== 0) return;
    if (kind === 'keydown') {
      if (event.repeat || !['ArrowDown','ArrowRight','Enter',' '].includes(event.key)) return;
      kind = event.key;
    }
    if (kind === 'mouseover' && (!control?.matches('[aria-haspopup],[aria-expanded],[aria-describedby],[role^="menuitem"],' + hui.selectors.hovers)
      || event.relatedTarget?.nodeType && control.contains(event.relatedTarget))) return;
    if (kind === 'click' && pendingDisplay?.element === control && pendingDisplay.action === 'pointerdown') {
      if (displayState() === pendingDisplay.before) pendingDisplay.action = 'click';
      return;
    }
    if (kind === 'click' && !event.detail && pendingDisplay?.element === control) {
      if (['Enter',' '].includes(pendingDisplay.action) && displayState() === pendingDisplay.before) pendingDisplay.action = 'click';
      return;
    }
    if (kind === 'focus' && (pendingDisplay || !control?.matches('[role="combobox"],' + hui.selectors.fields))) return;
    if (kind === 'mouseover' && pendingDisplay && pendingDisplay.action !== 'hover') {
      // Hover from pointer movement may be incidental to a pending click. Keep the click unless it settled.
      if (displayState() === pendingDisplay.before) return;
    }
    finishDisplay(control);
    if (!replayableControl(control)) return;
    pendingDisplay = { action:kind === 'mouseover' ? 'hover' : kind, element:control, control:displayControlNode(control), before:displayState() };
    var pager = control.closest(hui.selectors.pager);
    if (pager) pendingDisplay.pagination = boundPagination(pager);
    if (pendingDisplay.pagination) pendingDisplay.pagination.background = backgroundState();
  }
  ['pointerdown','click','mouseover','focus','keydown','contextmenu','dblclick'].forEach(function(type){
    window.addEventListener(type, observeDisplayChange, true);
  });
  function displayBox(el){
    var box = el.getBoundingClientRect();
    if (el !== document.documentElement) return box;
    // The root also receives blank clicks below a short document.
    return { left:box.left, top:box.top, width:Math.max(box.width,window.innerWidth),
      height:Math.max(box.height,window.innerHeight) };
  }
  function captureDisplayPosition(payload, el, event, kind){
    if (!artifactSourceRevision || !event.isTrusted || !el?.isConnected || !payload.position || payload.position.noticePresentation || el.closest(transientNotice)) return;
    finishDisplay(el);
    var view = displayState();
    displayHistory = stepsThroughView(displayHistory, view);
    var steps = displayHistory;
    if (!el.closest(dropdownSelector)) {
      var background = backgroundState();
      var end = steps.at(-1)?.effect;
      var compact = background && (end === background || end === view || !steps.length)
        && continuousReplay({ steps:steps, view:end }) && compactReplaySteps(steps, background);
      if (compact && continuousReplay({ steps:compact, view:background })) {
        steps = compact;
        view = background;
      }
    }
    var rect = displayBox(el);
    if (!rect.width || !rect.height || steps.length > 24) return;
    var offset = { x:(event.clientX - rect.left)/rect.width, y:(event.clientY - rect.top)/rect.height };
    if ([offset.x,offset.y].some(function(v){return v < 0 || v > 1;})) return;
    var hit = event.target?.nodeType === 1 && event.target;
    payload.position.replay = { version:1, sourceRevision:artifactSourceRevision,
      target:displayNode(el), kind:kind, offset:offset,
      hit:kind === 'element' && hit && hit !== el && el.contains(hit) ? displayNode(hit).identity : undefined,
      view:view, steps:steps.slice() };
    var point = payload.position.contentPoint;
    if (kind === 'point' && point?.region && decorativeBackground(el)) {
      payload.position.replay.target.region = controlRegion(el);
    } else if (kind === 'point' && point?.region && !steps.length) {
      var layout = pointLayoutHash(el);
      if (layout) payload.position.replay.layoutHash = layout;
    }
    if (point) { point.viewportWidth = window.innerWidth; point.viewportHeight = window.innerHeight; }
  }
  // Older captures bound a form's outer margin to all of the form text.
  // Remember only exact, direct hits in this document. Keep page, tab, pager
  // and overlay evidence when comparing the layout after a form remount.
  var verifiedFormGaps = new Map();
  function marginForm(el){
    if (!el?.matches('section,article') || el.childElementCount !== 1
      || el.matches('[role],[aria-label],[title],[tabindex],[data-screen-label],[data-od-id]:not([data-od-id^="path-"])') || el.onclick
      || el.closest('form,table,[role="tabpanel"],[role="grid"],[data-comment-container],' + displayPopupSelector)
      || Array.from(el.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim())) return;
    var form = el.firstElementChild;
    if (form.matches('form[id]') && !hui.generatedId(form.id) && declaredNodes('id', form.id).length === 1
      && !recordKeys(form).length) return form;
  }
  function formGapSignature(position, el){
    var plan = position.replay, anchor = position.artifactAnchor;
    if (!el?.matches('section,article') || plan.sourceRevision !== artifactSourceRevision
      || plan.hit || position.presentation || position.containerId || position.semantics
      || plan.kind === 'point' && (position.anchorId || position.reference)) return;
    var form = marginForm(el);
    if (plan.kind === 'element') {
      if (!form || plan.steps.length || !anchor?.target.text || anchor.sourceMarked || anchor.sourceRevision !== artifactSourceRevision
        || anchor.owner || anchor.scope || anchor.row || anchor.display || anchor.objectView || anchor.view.choices
        || anchor.target.selector !== domSelectorFor(el) || declaredNodes('data-comment-anchor', position.anchorId).some(node => node !== el)) return;
    } else if (!form) {
      var forms = el.parentElement.querySelectorAll(':scope > :is(section,article) > form[id]:only-child');
      if (forms.length !== 1 || forms[0].parentElement === el) return;
      form = marginForm(forms[0].parentElement);
      if (!form || el.closest('form,table,[role="tabpanel"],[role="grid"],[data-comment-container]')
        || recordKeys(el).length || owningDisplayPopup(el)
        || pinRegionElement(position.contentPoint?.region, activeCommentPage()) !== el) return;
    }
    if (activeCommentModal() || !position.homePoint?.view || !displayViewMatches(position.homePoint.view)) return;
    if (plan.steps.some(step => step.action !== 'click' || step.control.tag !== 'button'
      || !form.contains(displayCandidate(step.control)))) return;
    var node = displayNode(el);
    if (node.path !== plan.target.path || node.identity !== plan.target.identity) return;
    var point = projectCommentElementPoint(el.getBoundingClientRect(), plan.offset);
    if (!point || displayHitNode(point) !== el) return;
    var view = displayState(null, true, false, undefined, undefined, form);
    return view && digestDisplay([plan, displayNode(form), view, form.parentElement === el ? null : commentTargetContent(el)]);
  }
  function displayPositionMatches(data, el){
    var plan = data.position.replay;
    var gap = verifiedFormGaps.get(data.commentId || data.id);
    if (gap && plan.kind === 'element') return formGapSignature(data.position, el) === gap;
    var point = plan.kind === 'point' && !data.position.anchorId && data.position.contentPoint?.region
      && { el:el, position:data.position };
    if (plan.sourceRevision !== artifactSourceRevision) {
      if (!isPassivePoint(data.position)) return false;
      var landmark = data.position.homePoint.view.landmark;
      return plan.view === displayState(null, true, false, landmark)
        || plan.view === displayState(plan.view, true, true, landmark, point);
    }
    var focused = focusedCommentDisplay;
    if (focused?.liveKey && focused.id === (data.commentId || data.id)
      && !dialogHasRowKey(owningDisplayPopup(el), focused.liveKey)) return false;
    var anchor = data.position.artifactAnchor;
    // A matching global view cannot prove which record or opener owns a
    // rendered target. Use the same scoped verification as marker refresh.
    if (anchor?.row) return declaredCommentTarget(data.position).el === el;
    if (plan.kind === 'element' && data.position.anchorId && anchor && unscopedContext(anchor)
      && declaredCommentTarget(data.position).el !== el) return false;
    var entry = popupEntry(anchor?.display);
    if (entry && !navigatesToPopup(entry)) {
      if (declaredCommentTarget(data.position).el === el) return true;
      // Unlinked popups may need the witnessed input sequence. A known
      // binding or owner conflict must never fall back to the global view.
      var control = resolveDisplayStep(entry, null);
      if (!verifyOpener(anchor, entry, control) || linkedDisplayPopup(control)
        || displayOpenings.has(owningDisplayPopup(el))) return false;
    }
    if (!entry && anchor && (anchor.owner || anchor.objectView || anchor.view.choices)
      && !matchesContext(anchor, el, anchor.owner && readOwner(anchor.owner))) return false;
    if (!entry && anchor?.scope && !uniqueScopeTarget(document, anchor.scope, 'scope')?.contains(el)) return false;
    // An independent title may use a heading group instead of a banner.
    var view = anchor?.display?.view || data.position.homePoint?.view;
    var tables = 'table, [role="grid"], [role="row"], ' + hui.selectors.tables;
    if (view && (el.closest('header, [role="banner"]')
        || view.landmark && el.querySelector(':scope > h1, :scope > div > h1') && !el.querySelector(tables))
      && !owningDisplayPopup(el) && !el.closest(tables)) {
      return displayViewMatches(view) && !activeCommentModal();
    }
    return plan.view === displayState(plan.view, !data.position.anchorId)
      || !el.closest(dropdownSelector) && plan.view === displayState(plan.view, true, true, undefined, point)
      || !!gap && formGapSignature(data.position, el) === gap;
  }
  function displayHitNode(point){
    // The marker host covers its own point while the pins are visible.
    var hits = document.elementsFromPoint?.(point.x,point.y) || [document.elementFromPoint?.(point.x,point.y)];
    return hits.find(function(node){ return node && !pinLayer.ownsHost(node); });
  }
  // Earlier captures stored the wrapper and a separate digest of the actual
  // hit. Verify the complete local caption when the wrapper's readings change.
  function inheritedLayoutPoint(data){
    var position = data.position, plan = position.replay, anchor = position.artifactAnchor;
    if (!plan?.hit || plan.steps.length || !anchor?.target?.key || !anchor.target.text || !anchor.target.textHash
      || anchor.sourceRevision !== artifactSourceRevision || anchor.display || anchor.scope || anchor.row
      || anchor.objectView || anchor.view.choices || savedCommentOwner(position) || activeCommentModal()) return;
    var wrapper = scopeElement(anchor.target);
    if (!wrapper || wrapper.childElementCount !== 1 || !matchesAttributes(wrapper, anchor.target)
      || domSelectorFor(wrapper) !== anchor.target.selector || displayNode(wrapper).path !== plan.target.path) return;
    var payload = displayHit(data, wrapper);
    if (!payload) return;
    var section = backgroundRegion(wrapper, displayHitNode(payload.hoverPoint));
    if (!section || !capturePinRegion(section, payload.hoverPoint, activeCommentPage())) return;
    var caption = readingShape(commentTargetContent(section));
    var text = readingShape(commentTargetContent(wrapper));
    var start = text.indexOf(caption);
    if (caption && start >= 0 && start === text.lastIndexOf(caption)
      && readingShape(anchor.target.text).startsWith(text.slice(0, start + caption.length))) return payload;
  }
  function displayHit(data, el){
    var plan = data.position.replay;
    el = el || displayTarget(plan, data.position);
    if (!el || !mediaReady(el) || !displayPositionMatches(data, el)) return null;
    if (plan.kind === 'point' && !displayKey(el, commentFingerprint(el)) && displayNode(el).path !== plan.target.path) return null;
    var r = displayBox(el);
    var point = { x:r.left + r.width*plan.offset.x, y:r.top + r.height*plan.offset.y };
    // A transformed background may extend well beyond the section that clips it.
    if (plan.kind === 'point' && plan.target.region) {
      var region = data.position.contentPoint?.region;
      var section = pinRegionElement(region, activeCommentPage());
      if (!section || el.closest(pinRegionSelector) !== section || !decorativeBackground(el)) return null;
      point = projectCommentElementPoint(section.getBoundingClientRect(), region);
      if (!point) return null;
    }
    var hit = displayHitNode(point);
    if (plan.kind === 'element' && imageUnderDecoration(el, hit, point)) hit = el;
    if (!hit || (plan.kind === 'point' ? hit !== el : !el.contains(hit))
      || plan.hit && displayNode(hit).identity !== plan.hit) return null;
    var selector = plan.kind === 'point' ? coordinatePinSelector(data) : data.selector;
    return { elementId:data.elementId, selector:selector, label:data.label, hoverPoint:point, locationKind:'exact',
      position:Object.assign({}, data.position, { x:r.left, y:r.top, width:r.width, height:r.height,
        mx:point.x - r.left, my:point.y - r.top,
        contentPoint:commentContentPointFromClick(el,point) }) };
  }
  function continuousReplay(plan){
    return plan.steps.every(function(step, index){
      return step.before && (!index || plan.steps[index - 1].effect === step.before);
    }) && (!plan.steps.length || plan.steps.at(-1).effect === plan.view);
  }
  function dropdownTrigger(el){
    return el && !el.matches(displayOptionSelector) && (el.matches('[aria-haspopup="listbox"], [aria-haspopup="menu"], [role="combobox"], ' + hui.selectors.selects)
      || hui.control(el)?.kind === 'select' || linkedDisplayPopup(el)?.matches(dropdownSelector));
  }
  // Keep the recorded route for fallback. Only discard confirmed dropdown
  // toggles at capture. Other round trips are shortcuts to try during replay.
  function compactReplaySteps(steps, background){
    function toggle(item){
      return !item.pagination && !item.reveals && ['click','pointerdown','hover','focus'].includes(item.action)
        && dropdownTrigger(displayCandidate(item.control));
    }
    var result = [];
    function trimToggles(view){
      var start = result.findLastIndex(function(item){ return item.before === view; });
      if (start < 0) return;
      var segment = result.slice(start);
      if (background ? segment.every(toggle) : !segment[0].reveals) {
        result.length = start;
      }
    }
    for (var step of steps) {
      var page = background && backgroundPages.get(step);
      if (page?.before && page.effect && page.before !== page.effect) {
        trimToggles(page.before);
        step = { ...step, ...page };
      }
      result.push(step);
      if (step.before !== step.effect) trimToggles(step.effect);
    }
    if (background) trimToggles(background);
    return result;
  }
  // Synthetic inputs deliberately bypass the trusted-event observer. Keep
  // their verified transitions private to this request until the final hit.
  var restoredDisplays = new WeakMap();
  function restoredInput(signal, control, action, observed){
    if (!restoredDisplays.has(signal) || !observed && !replayableControl(control)) return;
    var trigger = validDisplayTrigger(control, action === 'click') && !owningDisplayPopup(control) && displayIdentity(control);
    return {
      step:observed || { action:action, control:displayControlNode(control), before:displayState() },
      view:trigger && readDisplayView(),
      entry:trigger && { kind:'view', trigger:trigger, ...displayTriggerOwner(control, trigger) },
    };
  }
  function confirmRestoredInput(signal, input, restored = restoredDisplays.get(signal)){
    if (!input || signal.aborted) return;
    var step = input.step;
    if (!step.effect) {
      var effect = displayState();
      if (effect !== step.before) appendDisplayStep(restored.steps, { ...step, effect:effect });
    }
    if (!input.entry) return;
    var view = readDisplayView();
    if (JSON.stringify(view) !== JSON.stringify(input.view)) {
      restored.path.push({ ...input.entry, action:step.action, view:view });
    }
  }
  function adoptRestoredDisplay(signal){
    var restored = restoredDisplays.get(signal);
    if (signal.aborted || !restored?.steps.length) return;
    if (!continuousReplay({ steps:restored.steps, view:displayState() })
      && !continuousReplay({ steps:restored.steps, view:backgroundState() })) return;
    pendingDisplay = null;
    displayHistory = restored.steps.slice();
    var path = restored.path;
    if (path.length && displayViewMatches(path.at(-1).view)) {
      rememberDisplayPath(readDisplayView(), compactDisplayTabSteps(path));
    }
  }
  function followObservedTarget(data, el){
    // A reconstructed display need not have a trusted opener in this frame.
    focusedCommentDisplay = { id:data.commentId, observed:el, view:readDisplayView(),
      popup:owningDisplayPopup(el) || declaredContainerChain(el)[0]?.element };
  }
  function replayCandidates(data, preferEntry){
    var saved = data.position.replay;
    var routes = [];
    if (!data.staged || saved.steps.length > 24) return routes;
    if (saved.sourceRevision !== artifactSourceRevision) {
      // Allow the first live reading to arrive in a cold frame. Never
      // execute an old gesture, even when the view happens to match.
      return isPassivePoint(data.position) ? [{ kind:'full', plan:saved }] : routes;
    }
    var plan = { ...saved, steps:stepsThroughView(saved.steps, saved.view) };
    if (!continuousReplay(plan)) return routes;
    if (data.replayAttempt !== 'full') {
      var steps = compactReplaySteps(plan.steps);
      var anchor = data.position.artifactAnchor;
      var entry = anchor?.display?.steps;
      var home = data.position.homePoint?.view;
      // A short observed path can already lead straight to the target.
      // Prefer declared navigation when it cuts out more steps or the
      // recorded route starts on a view that is not mounted here.
      var navigation = entry?.[0]?.kind === 'view' && !anchor.row && anchor.sourceRevision === artifactSourceRevision
        && home && (home.pageId !== anchor.display.view.pageId || home.landmark !== anchor.display.view.landmark)
        && entry.length < plan.steps.length && !plan.steps.at(-1).reveals
        && (entry.length < steps.length || !steps.length || !displayCandidate(steps[0].control))
        && (resolveDisplayStep(entry[0], null) || !displayCandidate(plan.steps[0].control));
      if ((preferEntry || navigation) && !data.replayAttempt) routes.push({ kind:'entry' });
      var sameEntry = routes.length && entry?.length === steps.length && steps.every(function(step, i){
        var control = resolveDisplayStep(entry[i], null);
        return control && entry[i].action === step.action && matchesDisplayNode(control, step.control);
      });
      if (!sameEntry && steps.length && steps.length < plan.steps.length) {
        routes.push({ kind:'observed', plan:{ ...plan, steps:steps } });
      }
    }
    if (plan.steps.length || !routes.length) routes.push({ kind:'full', plan:plan });
    return routes;
  }
  // Legacy clicks hashed the whole row. Check the already rendered cells
  // against the old text, never using a candidate path or action for replay.
  function matchesLiveRow(row, owner){
    if (owner?.tag !== 'tr' || !owner.text || owner.textHash) return false;
    var current = '';
    for (var cell of row.cells) {
      var value = commentTargetContent(cell);
      var saved = owner.text.slice(current.length, current.length + value.length);
      if (value !== saved && !(liveReadings.has(cell) && /^(?:\d\d:\d\d:\d\d|\d+\.\d+)$/.test(value)
        && value.replace(/\d/g, '#') === saved.replace(/\d/g, '#'))) return false;
      current += value;
    }
    return current.length === owner.text.length && current === commentTargetContent(row);
  }
  function liveReplayButton(position, step){
    var saved = position.reference;
    if (position.anchorId || saved?.unresolved?.reason !== 'missingEntry'
      || saved.unresolved.sourceRevision !== artifactSourceRevision || position.replay.steps.length !== 1
      || step.action !== 'click' || step.control.tag !== 'button') return;
    var detail = saved.ancestorChain.find(item => item.identity.tag === 'dl')?.identity.text;
    if (!detail) return;
    var owner = saved.unresolved.candidate?.steps[0]?.owner;
    var found;
    for (var button of document.querySelectorAll('tbody tr button')) {
      var row = button.closest('tr');
      if (!Array.from(row.cells).some(td => liveReadings.has(td)) || !commentElementRendered(button)) continue;
      var key = labelledRowKey(row);
      if (!key || uniqueLabelledRow(row.closest('table'), key) !== row
        || !nativeHeaders(row).some(label => 'header-' + digestDisplay(label) === key.property
        && detail.includes(label + key.value))) continue;
      var verified = matchesLiveRow(row, owner) && matchesDisplayNode(button, step.control, displayNode(button, owner.text));
      if (!verified && displayNode(button).path !== step.control.path) continue;
      if (found) return;
      found = { button:button, key:key, verified:verified };
    }
    if (found && displayNode(found.button).path === step.control.path) return found;
  }
  async function replayDisplayPosition(data, request, signal, plan){
    // Navigation can reveal identical controls in separate groups. Recheck
    // the saved scope before taking another action or waiting for a global match.
    function replayTarget(){
      var anchor = data.position.artifactAnchor;
      if (plan.kind === 'element' && anchor?.scope && !anchor.row && !popupEntry(anchor.display)
        && anchor.sourceRevision === artifactSourceRevision) {
        var scoped = declaredCommentTarget(data.position).el;
        if (scoped?.localName === plan.target.tag && matchesDisplayNode(scoped, plan.target)) return scoped;
      }
      return displayTarget(plan, data.position);
    }
    async function until(read){
      var end = performance.now() + commentRenderWait;
      while (!signal.aborted && performance.now() < end) {
        var result = await read();
        if (result) return result;
        await nextGeometrySample();
      }
    }
    function reached(step, view){
      return step.effect === view && (!step.reveals || !!displayCandidate(step.reveals));
    }
    function replayState(expected){
      var view = displayState(expected, !data.position.anchorId);
      if (Array.isArray(expected) ? expected.includes(view) : expected === view) return view;
      return backgroundState();
    }
    var states = [plan.view, plan.steps[0]?.before, ...plan.steps.map(function(step){ return step.effect; })];
    var start = await until(function(){
      var view = replayState(states);
      // The page shell may mount before the target. Recheck local evidence
      // while waiting, even if unrelated controls changed the global digest.
      var target = replayTarget();
      if (target && displayPositionMatches(data, target)) {
        var page = activeCommentPage();
        if (page?.contains(target) && commentPageId(page) === data.position.pageId) shortenReplayMotion(page, 'page');
        return { next:plan.steps.length };
      }
      if (target && view === plan.view) return { mismatch:true };
      if (!plan.steps.length || !plan.steps[0].before || view === plan.steps[0].before) return { next:0 };
      var matches = plan.steps.map(function(step, index){ return reached(step, view) ? index + 1 : null; })
        .filter(function(index){ return index !== null; });
      if (matches.length === 1) return { next:matches[0] };
    });
    if (!start || start.mismatch) return null;
    var replayed = { steps:plan.steps.slice(0, start.next), path:[] };
    for (var step of plan.steps.slice(start.next)) {
      var current = replayTarget();
      if (current && displayHit(data, current)) break;
      if (step.reveals && reached(step, replayState(step.effect))) {
        replayed.steps.push(step);
        continue;
      }
      if (step.pagination) {
        var destination = step.pagination;
        var context = await until(function(){
          if (replayState(step.before) === step.before) return boundPagination(null, destination.binding);
        });
        if (!context || context.size !== destination.size || signal.aborted) return null;
        if (!await restoreTablePage(data.position, signal, function(){ return replayState(step.effect) === step.effect; },
          context.pager, context.table, destination.page)) return null;
        replayed.steps.push(step);
        continue;
      }
      // Duplicate controls (including fixed table columns) need the scoped
      // row/header adapter. Waiting for a missing control cannot resolve them.
      var ambiguous = {};
      var live = null;
      var findControl = function(){
        if (step.before && replayState(step.before) !== step.before) return;
        var exact = displayCandidate(step.control, { ambiguous });
        if (exact || !step.before) return exact;
        var candidate = liveReplayButton(data.position, step);
        if (candidate?.verified) {
          live = candidate;
          return live.button;
        }
      };
      var control = await until(findControl);
      // Without the original row text, allow another tick for an exact match.
      if (!control && !signal.aborted) {
        live = liveReplayButton(data.position, step);
        if (live) {
          var expectedButton = live.button;
          control = await until(findControl);
          if (control !== expectedButton) return null;
        }
      }
      if (control === ambiguous || !replayableControl(control) || signal.aborted) return null;
      control.scrollIntoView({ block:'nearest', behavior:'instant' });
      var before = new Set(visibleDisplayPopups());
      var motion = new WeakSet(document.getAnimations?.());
      var input = restoredInput(signal, control, step.action, step);
      var prior = displayState();
      activateDisplayControl(control, step.action, !hui.control(control)?.expanded);
      if (!await until(function(){ return reached(step, replayState(step.effect)); })) return null;
      // A new pin in this frame needs the observed page transitions even
      // when the saved plan was recorded without page numbers.
      var effect = displayState();
      replayed.steps.push({ ...step, before:prior, effect:effect, reveals:prior === effect ? step.reveals : undefined });
      confirmRestoredInput(signal, input, replayed);
      for (var popup of visibleDisplayPopups()) {
        if (!before.has(popup)) shortenReplayMotion(popup, displayPopupKind(popup), motion);
      }
    }
    if (plan.steps.length && !signal.aborted && request === commentFocusRequest) {
      restoredDisplays.set(signal, replayed);
    }
    // After routing, filters and pagination belong to the table adapter.
    if (data.position.artifactAnchor?.row && !displayTarget(plan)) return null;
    var previous, scrolled;
    return until(async function(){
      var el = replayTarget();
      if (!el) return;
      if (live && !dialogHasRowKey(owningDisplayPopup(el), live.key)) return;
      var payload = displayHit(data, el);
      if (!payload && el !== scrolled && mediaReady(el)) {
        scrolled = el;
        var box = displayBox(el);
        if (el === document.documentElement) {
          window.scrollTo({ top:window.scrollY + box.top + box.height * plan.offset.y - window.innerHeight / 2, behavior:'instant' });
        } else {
          await revealCommentAnchor(el, request, {
            width:box.width, height:box.height, mx:box.width * plan.offset.x, my:box.height * plan.offset.y
          }, true);
        }
        return;
      }
      var key = payload && JSON.stringify(payload.hoverPoint);
      if (key && key === previous && !commentGeometryAnimating(el)) {
        if (data.position.anchorId && !declaredNodes('data-comment-anchor', data.position.anchorId).some(function(node){return node !== el;})) {
          el.setAttribute('data-comment-anchor', data.position.anchorId);
        }
        followObservedTarget(data, el);
        if (live) focusedCommentDisplay.liveKey = live.key;
        return payload;
      }
      previous = key;
    });
  }
`;
