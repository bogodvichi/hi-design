// Shared by the authoring frame, isolated verifier and both preview hosts.
export const REPLAY_OBSERVER = String.raw`
  var displayHistory = [], pendingDisplay;
  function digestDisplay(value){ return automaticAnchorId(value).slice(5); }
  function displayKey(el, fingerprint){
    var key = fingerprint?.key;
    if (key?.attribute === 'id' && (hui.generatedId(key.value) || hui.generatedFieldId(el.localName, key.value))) return;
    return key;
  }
  // A chart redraw replaces the marks (including axes and hover cursors).
  // Ordinary SVG icons still use the complete resource fingerprint.
  var chartSelector = 'canvas, svg[role="graphics-document"], svg[data-chart-type], svg[data-chart-id], '
    + '.recharts-wrapper > svg.recharts-surface, svg.recharts-surface[role="application"], [_echarts_instance_] > div > svg';
  function chartScope(el){
    var host = el.closest('[_echarts_instance_]') || el.parentElement;
    var card = host?.closest('article[id],section[id],[data-comment-key],[data-record-id],[_echarts_instance_],div[id]');
    if (card && card !== host && card.querySelectorAll(chartSelector).length === 1) host = card;
    return host && scopeIdentity(host);
  }
  function displayNode(el, rowText, region = false, originalResource){
    var chart = el.matches(chartSelector);
    var fingerprint = chart ? scopeIdentity(el) : commentFingerprint(el);
    if (chart && fingerprint) {
      var attributes = {};
      for (var name of ['role','data-chart-type','data-chart-id','data-testid']) {
        if (el.hasAttribute(name)) attributes[name] = el.getAttribute(name);
      }
      if (Object.keys(attributes).length) fingerprint.attributes = attributes;
    }
    var row = el.closest('tr, [role="row"]');
    var header = el.closest('th, [role="columnheader"]');
    var field = el.closest(hui.selectors.formGroup)?.querySelector('label');
    var key = displayKey(el, fingerprint);
    var children = chart ? [] : region ? Array.from(el.children).filter(child => !child.matches(floatingDisplaySelector)) : el.children;
    if (pickedCaption?.parentElement === el) children = Array.from(children).filter(child => child !== pickedCaption);
    var text = chart || children.length > 4 || el.matches('html,body,main,aside,section,form,' + hui.selectors.fields)
      ? '' : ((region ? regionContent(el) : undefined) ?? commentTargetContent(el)).replace(/(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g, '');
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
    if (!key && children.length && !composite && !row && !popup && !el.matches('html,body')) {
      text = [text, region ? children.map(child => child.localName).join(' ') : childTags(el)];
    }
    var ownerKeys = recordKeys(el);
    var table = row && row.closest('table, [role="table"], [role="grid"]');
    var tableKey = table && commentFingerprint(table)?.key;
    return { tag:el.localName, path:digestDisplay(domSelectorFor(el) || el.localName),
      identity:digestDisplay([el.localName, key, fingerprint?.attributes, fingerprint?.label,
        originalResource ?? fingerprint?.resourceHash, fieldHint, field && commentTargetContent(field), text,
        ownerKeys, tableKey, header ? commentTargetContent(header) : row && !ownerKeys.length && (rowText ?? commentTargetContent(row)),
        popup && [displayPopupKind(popup), popupLabel(popup), childTags(el)]]) };
  }
  var dropdownSelector = '[role="listbox"], [role="menu"], ' + hui.selectors.selectMenus + ', ' + hui.selectors.menus;
  function backgroundState(){
    return displayState(null, true, true);
  }
  // Some switches reuse the entire panel and only change an active class.
  // A set of distinct sibling choices is required. Never infer a click from it.
  function activeSwitches(radio){
    var switches = [];
    for (var active of document.querySelectorAll('.active,.is-active,.selected,.is-selected')) {
      if (!commentElementRendered(active) || !replayableControl(active) || active.closest('table,form,[role="tablist"]')) continue;
      var peers = Array.from(active.parentElement.children);
      if (peers.length < 2 || peers.length > 32 || peers.some(peer => peer !== active
        && (peer.matches('.active,.is-active,.selected,.is-selected') || !replayableControl(peer)))) continue;
      var attr = Array.from(active.attributes).find(({ name }) => name.startsWith('data-')
        && !name.startsWith('data-od-') && !name.startsWith('data-comment-')
        && peers.every(peer => peer.getAttribute(name)) && new Set(peers.map(peer => peer.getAttribute(name))).size === peers.length);
      if (attr) switches.push([domSelectorFor(active.parentElement), attr.name, attr.value]);
      else if (peers.every(peer => peer.matches('button,[role="button"]') && commentTargetText(peer))
        && new Set(peers.map(commentTargetText)).size === peers.length) {
        switches.push([domSelectorFor(active.parentElement), displayNode(active === radio?.active ? radio.control : active).identity]);
      }
    }
    return switches;
  }
  // A toggle's hint can appear between pointerdown and click. Keep the
  // actual expansion, interactive panels and pins inside the hint observable.
  function toggleHint(el, target){
    if (!el.matches(hui.selectors.tooltip + ', [role="tooltip"]') || el.contains(target)
      || el.matches(hui.selectors.popoverPanels + ', ' + dropdownSelector + ', [popover], [role]:not([role="tooltip"])')) return false;
    var actions = displayTriggerSelector + ', ' + displayOptionSelector
      + ', input, textarea, select, [contenteditable], [tabindex], [onclick], [onpointerdown]';
    if (el.matches(actions) || el.querySelector(actions + ', [role]')) return false;
    var control = pendingDisplay?.element;
    if (control?.matches('[aria-expanded]') && linkedDisplayPopup(control) === el) return true;
    control = controlForDisplayPopup(el);
    return control?.matches('[aria-expanded]') && linkedDisplayPopup(control) === el;
  }
  function displayState(expected, requirePage, ignoreDropdowns, previousLandmark, point, gapForm, omitFrames){
    var view = readDisplayView();
    var panel = point?.chart?.closest('section,article,[role="region"]');
    var choices = 'input:checked, select, [aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], [aria-current="page"], main h2, [role="tabpanel"]';
    var selected = Array.from(document.querySelectorAll(choices + ', [aria-expanded="true"]')).filter(commentElementRendered).filter(function(el){
      if (panel && el.localName === 'h2' && el.closest('section,article,[role="region"]') === panel) return false;
      if (gapForm && el.form === gapForm && gapForm.contains(el)
        && el.matches('select,input[type="checkbox"]') && !el.matches('[aria-controls],[aria-owns],[aria-expanded],[aria-current],[role]')) return false;
      if (!ignoreDropdowns) return true;
      if (el.closest(dropdownSelector)) return false;
      return el.matches(choices) || !dropdownTrigger(el);
    });
    var selection = selected.map(function(el){
      if (el === point?.radio?.active) el = point.radio.control;
      return el.matches('select') ? [displayNode(el).identity, el.selectedIndex] : displayNode(el).identity;
    });
    var popups = visibleDisplayPopups().filter(function(el){
      // Menu flyouts outside a child can fade after pointer entry. They
      // are not part of the child route. Keep all modal evidence.
      if (point?.frame && !el.contains(point.frame) && displayPopupKind(el) === 'popover') return false;
      return !ignoreDropdowns || !el.matches(dropdownSelector);
    });
    var layers = popups.map(function(el){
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
    // Older comments predate class-based switches. Still require the saved
    // target and local context before accepting their original view digest.
    var switches = activeSwitches(point?.radio);
    if (switches.length) {
      var previous = expected && digestDisplay(state);
      if (previous && (Array.isArray(expected) ? expected.includes(previous) : previous === expected)) return previous;
      state.push(switches);
    }
    // The viewer can navigate without changing any outer text or controls.
    var pages = window.__odNestedFramePages?.(omitFrames);
    if (pages?.length) {
      var withoutPages = expected && digestDisplay(state);
      if (withoutPages && (Array.isArray(expected) ? expected.includes(withoutPages) : expected === withoutPages)) return withoutPages;
      state.push(pages);
    }
    // A pin inside the hint still requires the full recorded view.
    var current = digestDisplay(state);
    if (Array.isArray(expected) ? expected.includes(current) : expected === current) return current;
    for (var i = popups.length - 1; i >= 0; i--) {
      if (toggleHint(popups[i], point?.target)) layers.splice(i, 1);
    }
    if (layers.length !== popups.length) current = digestDisplay(state);
    if (point?.el && current !== expected && independentSelectionMatches(point, selected, selection, state, expected)) return expected;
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
    // ZRender layers repeat across charts. Scope by host, never the generated
    // instance ID, accessible summary or chart text.
    if (el.matches(chartSelector)) {
      var scope = chartScope(el);
      return scope && digestDisplay(scope);
    }
    var region = el.parentElement?.closest(pinRegionSelector);
    var title = region && pinRegionTitle(region);
    if (title) return digestDisplay([region.localName, title]);
  }
  // A local group can be unnamed or have the same name in every card.
  // Walk outward until one identity singles out this control among its peers.
  function* controlRegions(control){
    for (var el = control.parentElement; el && el !== document.body; el = el.parentElement) {
      var key = scopeIdentity(el)?.key;
      if (key) yield digestDisplay([el.localName, key]);
      var label = el.getAttribute('aria-label')?.trim();
      if (label) yield digestDisplay([el.localName, 'aria-label', label]);
      var title = el.matches(pinRegionSelector) && pinRegionTitle(el);
      if (title) yield digestDisplay([el.localName, title]);
    }
  }
  function displayControlNode(control){
    var node = displayNode(control);
    if (control.closest('tr, [role="row"]')) return node;
    var uniqueRegions;
    for (var other of document.getElementsByTagName(node.tag)) {
      if (other === control || !commentElementRendered(other) || !matchesDisplayNode(other, node)) continue;
      if (!uniqueRegions) uniqueRegions = new Set(controlRegions(control));
      for (var region of controlRegions(other)) uniqueRegions.delete(region);
      if (!uniqueRegions.size) return node;
    }
    if (uniqueRegions) node.region = uniqueRegions.values().next().value;
    return node;
  }
  // A caption is evidence for the actual node. Never select the caption
  // or use the ordinal of a repeated group to break a tie.
  function localCaption(el){
    if (el.matches('dd,[role="definition"]')) {
      var term = el.previousElementSibling;
      if (term?.matches('dt,[role="term"]') && commentTargetText(term)) {
        return digestDisplay(['term', commentTargetText(term)]);
      }
    }
    var group = el.parentElement;
    if (!group?.parentElement || group.children.length !== 2 || !el.childElementCount
      || !passiveLayout(el) || el.closest('table,form,[role="grid"]')) return;
    var other = el.nextElementSibling || el.previousElementSibling;
    var label = commentTargetText(other);
    if (other.childElementCount || !label || label.length > 100 || replayableControl(other)) return;
    var shape = childTags(group);
    if (!Array.from(group.parentElement.children).some(peer => peer !== group && peer.localName === group.localName
      && childTags(peer) === shape)) return;
    return digestDisplay(['group', shape, label]);
  }
  function matchesDisplayNode(el, node, candidate = displayNode(el)){
    if (candidate.identity !== node.identity || node.context && localCaption(el) !== node.context) return false;
    if (!node.region) return true;
    if (el.matches(chartSelector)) return controlRegion(el) === node.region;
    for (var region of controlRegions(el)) if (region === node.region) return true;
    return false;
  }
  // Legacy radios lack a region. Predict the single selection change without
  // clicking. Both the saved outcome and path must identify the same option.
  function legacyRadio(step){
    if (step.control.region || !step.before || step.before === step.effect || step.reveals) return;
    var match;
    for (var control of document.querySelectorAll('[role="radiogroup"] > [role="radio"][aria-checked="false"]')) {
      if (control.localName !== step.control.tag || !commentElementRendered(control)
        || !matchesDisplayNode(control, step.control)) continue;
      var checked = control.parentElement.querySelectorAll(':scope > [role="radio"][aria-checked="true"]');
      if (checked.length !== 1 || !commentElementRendered(checked[0])) continue;
      var radio = { active:checked[0], control:control };
      if (displayState(step.effect, false, false, undefined, { radio }) !== step.effect) continue;
      if (match || displayNode(control).path !== step.control.path || !displayControlNode(control).region) return;
      match = control;
    }
    return match;
  }
  function displayCandidate(node, { ambiguous, target, fromFrame, scope } = {}){
    var found, nested, pathMatch;
    for (var el of document.getElementsByTagName(node.tag)) {
      if (scope && (!scope.contains(el) || el.closest(pinRegionSelector) !== scope)) continue;
      if (!commentElementRendered(el)) continue;
      var candidate = displayNode(el);
      if (!matchesDisplayNode(el, node, candidate)
        && !(target && !node.region && !node.context && candidate.path === node.path && metricTarget(el, node.identity))) continue;
      if (fromFrame && (frameClickOwner(el) !== fromFrame.owner || !validDisplayTrigger(el, true))) continue;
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
  var liveReadings = new WeakSet();
  function readingFormat(text){
    var match = /^[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s*(?:[%°]|\p{L}){1,10})?$/u.exec(text.trim());
    return match && (match[1] ? '#.#' : '#') + (match[2] || '');
  }
  // Bind a reading to its local caption, keeping all other text and record keys.
  // An observed change authorizes capture. On reload the digest proves which
  // single child may vary, even before the first update in the new document.
  function metricCaption(value, replacement){
    return Array.from(value.parentElement.childNodes, node => node === value ? replacement
      : node.nodeType === 3 ? node.nodeValue : node.nodeType === 1 ? regionText(node) : '').join('').replace(/\s+/g, ' ').trim();
  }
  function metricIdentity(value){
    if (!value || value.childElementCount || value.closest(privateText + ',button,a,input,select,form,table,[role="row"],[role="listitem"],li')) return;
    var text = commentTargetContent(value), format = readingFormat(text);
    var label = value.previousElementSibling, parent = value.parentElement;
    if (!format || !label || !commentElementRendered(label) || !commentElementRendered(value)
      || recordKeys(value).length || owningDisplayPopup(value)) return;
    var name = commentTargetText(label);
    if (!/\p{L}/u.test(name) || /(?:\b(?:id|no|serial|code|sku|uuid)\b|编号|序号|单号|编码|标识)/i.test(name)) return;
    var key = displayKey(value, commentFingerprint(value));
    if (key ? declaredNodes(key.attribute, key.value).length !== 1
      : Array.from(document.getElementsByTagName(label.localName)).some(other =>
          other !== label && other.nextElementSibling?.localName === value.localName
          && commentTargetText(other) === name && commentElementRendered(other))) return;
    var caption = metricCaption(value, format);
    if (caption.length > 160) return;
    return digestDisplay([displayNode(label).identity, childTags(parent), value.localName, key, caption]);
  }
  function metricTarget(el, expected){
    var values = el.childElementCount ? el.children : [el];
    for (var value of values) {
      if (!expected && !liveReadings.has(value)) continue;
      var identity = metricIdentity(value);
      if (identity && (!expected || identity === expected)) return identity;
    }
  }
  function observeReading(record){
    var text = record.type === 'characterData' ? record.target : record.addedNodes[0];
    var previous = record.type === 'characterData' ? record.oldValue : record.removedNodes[0]?.nodeValue;
    var node = text?.parentElement;
    if (text?.nodeType !== 3 || !previous || previous === text.nodeValue || !node
      || node.closest(privateText + ',input,select,option')) return;
    var shape = readingShape(previous), format = readingFormat(previous);
    if (shape !== previous && shape === readingShape(text.nodeValue)
      || !node.childElementCount && format && format === readingFormat(text.nodeValue)) {
      liveReadings.add(node);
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
  // A page wrapper inherits its descendants' changing readings. Only accept
  // the sole passive surface of a verified region, with the same local point.
  function layoutSurface(position, verifiedRoot){
    var plan = position.replay, region = position.contentPoint?.region;
    if (!region || position.anchorId || plan.kind !== 'point' || plan.target.region
      || activeCommentModal() || !verifiedRoot && (plan.sourceRevision !== artifactSourceRevision
        || !position.homePoint?.view || !displayViewMatches(position.homePoint.view))) return;
    // A round trip can leave the original surface visible. Never discard a
    // reveal, pagination or a discontinuous path just because the view matches.
    if (plan.steps.length && (plan.steps[0].before !== plan.view || !continuousReplay(plan)
      || plan.steps.some(step => step.reveals || step.pagination || step.before === step.effect))) return;
    var root = verifiedRoot || pinRegionElement(region, activeCommentPage());
    var el = root?.childElementCount === 1 && root.firstElementChild;
    var verifiedLayout = verifiedRoot && plan.layoutHash;
    if (!el || el.localName !== plan.target.tag || !passiveLayout(el) || !verifiedLayout && recordKeys(el).length
      || Array.from(el.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim())
      || el.closest(pinRegionSelector) !== root || displayNode(el).path !== plan.target.path) return;
    var point = projectCommentElementPoint(root.getBoundingClientRect(), region);
    var local = projectCommentElementPoint(el.getBoundingClientRect(), plan.offset);
    if (point && local && Math.abs(point.x - local.x) <= 1 && Math.abs(point.y - local.y) <= 1) return el;
  }
  function liveLayoutTarget(position, verifiedRoot){
    var el = layoutSurface(position, verifiedRoot);
    if (el && (verifiedRoot && position.replay.layoutHash
      || Array.from(el.querySelectorAll('*')).some(node => liveReadings.has(node)))) return el;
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
  // A portal can remove option text from a wrapper without changing its
  // content. Older plans hashed that text, but also saved the region and
  // a separate hit. Never use this shortcut to resolve a control to click.
  function inlineRegionTarget(plan, position, reflow = false){
    var ref = position?.reference, saved = ref?.fingerprint, pending = ref?.unresolved;
    if (plan.kind !== 'element' || position?.anchorId || position?.artifactAnchor
      || plan.sourceRevision !== artifactSourceRevision || !saved?.text || !ref.ancestorChain?.length
      || pending?.reason || pending?.owner || pending?.display || pending?.candidate || ref.view?.choices) return;
    var el = queryCommentElement(saved.selector);
    if (!el?.firstElementChild || el.localName !== plan.target.tag || el.localName !== saved.tag || !passiveLayout(el)
      || !inlineRegions.has(el) && !el.querySelector(floatingDisplaySelector) && !(reflow && matchesDisplayNode(el, plan.target))
      || el.closest('table, [role="grid"], [role="row"]') || recordKeys(el).length
      || !commentElementRendered(el) || !commentViewMatches(ref, activeCommentPage())) return;
    var current = commentFingerprint(el, true);
    if (!current || current.selector !== saved.selector || digestDisplay(current.selector) !== plan.target.path
      || current.text !== saved.text || current.textHash !== saved.textHash || current.label !== saved.label
      || current.resourceHash !== saved.resourceHash || !sameKeys(current.key, saved.key)
      || !sameKeys(current.attributes, saved.attributes) || resolveCommentFingerprint(ref.ancestorChain[0].identity) !== el.parentElement) return;
    // Check siblings of the same structure without fingerprinting every
    // generic wrapper in the document. A path alone cannot break a tie.
    var tags = childTags(el);
    for (var child of document.getElementsByTagName(el.firstElementChild.localName)) {
      var peer = child.parentElement;
      if (peer !== el && peer?.localName === el.localName && peer.firstElementChild === child
        && !peer.contains(el) && !el.contains(peer) && childTags(peer) === tags
        && commentElementRendered(peer) && matchesFingerprint(peer, saved)) return null;
    }
    return el;
  }
  function legacyCanvasTarget(plan, position){
    var content = position?.contentPoint;
    if (plan.kind !== 'point' || plan.target.tag !== 'canvas' || plan.target.region
      || plan.sourceRevision !== artifactSourceRevision || content?.viewportWidth !== innerWidth
      || content.viewportHeight !== innerHeight) return;
    // Older pins have no host digest. Never break a tie by path alone.
    var saved = projectCommentContentPoint(content);
    if (!saved) return;
    var el = displayHitNode(saved);
    if (!el?.matches('[_echarts_instance_] canvas[data-zr-dom-id]')) return;
    var node = displayNode(el);
    if (node.path !== plan.target.path || node.identity !== plan.target.identity) return;
    var point = projectCommentElementPoint(displayBox(el), plan.offset);
    if (point && Math.abs(point.x - saved.x) <= 1 && Math.abs(point.y - saved.y) <= 1) return el;
  }
  // Old header comments have no column key. Recheck the complete saved tier
  // and the original target within the column actually rendered on this side.
  function legacyHeaderTarget(position){
    var reference = position?.reference, saved = reference?.unresolved;
    if (position?.anchorId || saved?.reason !== 'targetInsufficient'
      || !reference.fingerprint?.selector.includes(' > thead:')) return;
    var target = resolveCommentFingerprint(reference.fingerprint);
    var cell = target?.closest('thead th'), row = cell?.closest('tr');
    if (row && !hui.tableHost(row)) return;
    if (saved.sourceRevision !== artifactSourceRevision || position.replay.sourceRevision !== artifactSourceRevision
      || !saved.owner || saved.candidate) return null;
    var tier = reference.ancestorChain.find(item => item.identity.tag === 'tr');
    if (!row || !tier || !matchesFingerprint(row, tier.identity)
      || artifactRowCells(row).filter(text => text === commentTargetText(cell)).length !== 1
      || owningDisplayPopup(row) || !displayViewMatches(reference.view)
      || !commentElementRendered(target) || !matchesDisplayNode(target, position.replay.target)
      || displayNode(target).path !== position.replay.target.path) return null;
    var binding = readOwner(saved.owner);
    var evidence = { sourceRevision:artifactSourceRevision, owner:saved.owner, view:reference.view, target:reference.fingerprint };
    if (!binding.root?.contains(row) || !captureTableRow(evidence, row, cell, evidence.target, binding.root)
      || !matchesContext(evidence, target, binding)) return null;
    return target;
  }
  // Ordinary points carry a verified region separate from the target.
  // Charts and transformed backgrounds have their own projection rules.
  function pointRegion(plan, position){
    if (plan.kind === 'point' && !plan.target.region && plan.sourceRevision === artifactSourceRevision) {
      return position?.contentPoint?.region;
    }
  }
  function displayTarget(plan, position){
    if (plan.captionOnTarget) return directCaptionTarget(plan);
    var header = legacyHeaderTarget(position);
    if (header !== undefined) return header;
    var owner = pointRegion(plan, position);
    var scope = owner && pinRegionElement(owner, activeCommentPage());
    if (owner && !scope) return null;
    if (plan.target.context) return plan.sourceRevision === artifactSourceRevision && displayCandidate(plan.target, { target:true, scope }) || null;
    var region = inlineRegionTarget(plan, position);
    // A proven ambiguity must also block the older, popup-dependent digest.
    if (region !== undefined) return region;
    var ambiguous = {};
    var target = displayCandidate(plan.target, { target:true, ambiguous:ambiguous, scope });
    if (target === ambiguous) return legacyCanvasTarget(plan, position) || null;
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
    // Returning to the initial view is a valid empty prefix. A later
    // matching effect still wins, including same-view reveals and choices.
    var end = view && steps[0]?.before === view ? 0 : -1;
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      if (!step.before || i && steps[i - 1].effect !== step.before) break;
      if (step.effect === view) end = i + 1;
    }
    return end >= 0 && end < steps.length ? steps.slice(0, end) : steps;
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
  var dropdownOpenings = new WeakMap(), outsideDismissals = new WeakSet();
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
  // A selection is a dependency only if a real gesture transferred the
  // selection between peers AND changed the content containing the pin.
  var choiceEffects = new WeakMap();
  function peerChoice(control){
    if (!control?.parentElement || control.closest('tr,[role="row"]')) return;
    var peers = Array.from(control.parentElement.children);
    if (peers.length < 2 || peers.length > 32 || !peers.every(replayableControl)) return;
    var labels = peers.map(commentTargetText);
    if (labels.some(label => !label || label.length > 160) || new Set(labels).size !== peers.length) return;
    var selected = peers.map(function(peer){
      var radio = peer.control || peer;
      if (radio.matches('input[type="radio"]')) return radio.checked;
      for (var attr of ['aria-pressed','aria-selected','aria-checked']) {
        if (peer.hasAttribute(attr)) return peer.getAttribute(attr) === 'true';
      }
    });
    var declared = selected.every(value => value !== undefined);
    var state = declared ? selected : peers.map(peer => [peer.className, peer.getAttribute('style')]);
    return { index:peers.indexOf(control), state:state.map(value => JSON.stringify(value)), declared:declared,
      group:digestDisplay(labels), digest:digestDisplay([labels, state]) };
  }
  function observePeerChoice(control){
    var prior = peerChoice(control);
    if (!prior) return;
    var changed = new Set(), parent = control.parentElement;
    function collect(records){
      for (var record of records) {
        var el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (!el || parent.contains(el) || el.contains(parent) || changed.size >= 512) continue;
        if (el.closest('[role="tooltip"],[data-od-comment-pin-layer]')) continue;
        changed.add(el.closest('td,th,[role="gridcell"],[role="cell"]') || el);
      }
    }
    var observer = new MutationObserver(collect);
    observer.observe(document.body, { subtree:true, characterData:true, childList:true });
    var timeout = setTimeout(() => observer.disconnect(), commentRenderWait);
    return function(){
      clearTimeout(timeout);
      collect(observer.takeRecords());
      observer.disconnect();
      var next = peerChoice(control), i = prior.index;
      if (!next || !changed.size || next.group !== prior.group || prior.digest === next.digest
        || next.index !== i || next.state[i] === prior.state[i]) return;
      if (prior.declared && next.declared) {
        if (next.state[i] !== 'true' || next.state.filter(v => v === 'true').length !== 1) return;
      } else if (!prior.state.some((value, j) => j !== i && value === next.state[i] && next.state[j] === prior.state[i])) return;
      return { changed:changed, group:parent, choice:{ before:prior.digest, after:next.digest } };
    };
  }
  // A selected control can commit a frame (or a fetch) before a reused
  // reading updates. Keep the old reading out of both focus and projection.
  var pendingChoiceReadings = new WeakMap();
  function choiceState(step){
    var el = displayCandidate(step.control);
    // Repeated radios may be disambiguated by the predicted selection
    // outcome. After activation the original path must still be selected.
    if (!el && !step.control.region && step.before !== step.effect) {
      el = legacyRadio(step);
      if (!el && displayState(step.effect) === step.effect) {
        var matches = Array.from(document.querySelectorAll('[role="radio"][aria-checked="true"]')).filter(function(radio){
          return commentElementRendered(radio) && matchesDisplayNode(radio, step.control) && displayNode(radio).path === step.control.path;
        });
        if (matches.length === 1) el = matches[0];
      }
    }
    var state = peerChoice(el)?.digest;
    var pending = pendingChoiceReadings.get(el);
    if (pending && state === pending.after) {
      var reading = pending.target.deref();
      if (reading?.isConnected && digestDisplay(commentTargetContent(reading)) === pending.content) return;
      pendingChoiceReadings.delete(el);
    }
    return state;
  }
  function replayChoicesMatch(plan){
    return !plan || plan.steps.every(step => !step.choice || choiceState(step) === step.choice.after);
  }
  function targetSteps(steps, el){
    return steps.flatMap(function(step){
      var effect = choiceEffects.get(step);
      if (!effect) return [step];
      // A pin can belong to the scroller around the changed cells. Do not
      // extend that dependency to the shell containing the control itself.
      if (choiceState(step) === effect.choice.after && Array.from(effect.changed).some(node =>
        node.contains(el) || el.contains(node) && !el.contains(effect.group))) {
        return [{ ...step, choice:effect.choice }];
      }
      return step.effect === step.before && !step.reveals ? [] : [step];
    });
  }
  function finishDisplay(target){
    completeFrameNavigation(displayHistory);
    if (!pendingDisplay) return;
    var effect = displayState(null, false, false, undefined, { target });
    if (pendingDisplay.fromFrame) {
      var pages = window.__odNestedFramePages?.();
      if (pages?.length === 1 && pages[0][1] === pendingDisplay.fromFrame.page) {
        pendingDisplay = pendingDisplay.parentHover;
        if (!pendingDisplay) return;
      } else if (pages?.length !== 1 || performance.now() > pendingDisplay.deadline) {
        pendingDisplay = null;
        return;
      }
    }
    // A shorter table page exposes an existing container, not a new branch.
    var reveals = effect === pendingDisplay.before && revealedBranch(target, pendingDisplay);
    var choice = pendingDisplay.choice?.();
    if (effect !== pendingDisplay.before || reveals || choice) {
      displayHistory = stepsThroughView(displayHistory, pendingDisplay.before);
      var step = { action:pendingDisplay.action, control:pendingDisplay.control, before:pendingDisplay.before,
        effect:effect, reveals:reveals || undefined };
      if (choice) choiceEffects.set(step, choice);
      if (pendingDisplay.fromFrame) step.fromFrame = pendingDisplay.fromFrame;
      var page = pendingDisplay.pagination;
      if (page && step.action === 'click' && !reveals && page.pager.size === page.size
        && page.pager.page !== page.page && Number.isSafeInteger(page.pager.page)) {
        step.pagination = { binding:page.binding, page:page.pager.page, size:page.size };
        backgroundPages.set(step, { before:page.background, effect:backgroundState() });
      }
      if (pendingDisplay.precedingActions && !step.pagination && !choice) step.precedingActions = pendingDisplay.precedingActions;
      if (!step.pagination && !step.reveals && pendingDisplay.visible && dropdownTrigger(pendingDisplay.element)) {
        dropdownOpenings.set(step, pendingDisplay.visible);
      } else if (step.action === 'click' && !step.pagination && !step.reveals
        && dropdownOpenings.has(displayHistory.at(-1))
        && !pendingDisplay.element.closest(displayPopupSelector + ', ' + displayOptionSelector)) {
        outsideDismissals.add(step);
      }
      appendDisplayStep(displayHistory, step);
    }
    pendingDisplay = null;
    return effect;
  }
  function replayableControl(el){
    return !!el && (el.matches(displayTriggerSelector + ', label, [role="radio"], input[type="radio"], input[type="checkbox"], ' + displayOptionSelector)
      || hui.control(el)?.directTrigger || commentPointer.controlAt(el) === el);
  }
  // A portal action may live in the outgoing document. Repeated buttons
  // need their own record's content, never a sibling index, to qualify.
  function frameClickOwner(control){
    var owner = control.parentElement;
    while (owner && owner !== document.body && owner.children.length === 1
      && commentTargetContent(owner) === commentTargetContent(control)) owner = owner.parentElement;
    return digestDisplay([controlRegion(control), owner && owner !== document.body && commentTargetContent(owner)]);
  }
  if (nestedPreview) {
    window.addEventListener('click', function(event){
      if (!event.isTrusted || !artifactSourceRevision || event.altKey || event.metaKey || event.ctrlKey
        || event.target.closest?.('[data-od-comment-pin-layer]')) return;
      var control = event.target.closest?.(clickTriggerSelector) || commentPointer.controlAt(event.target);
      if (!validDisplayTrigger(control, true)) return;
      var node = displayControlNode(control);
      var source = { sourceRevision:artifactSourceRevision, view:displayState(), owner:frameClickOwner(control) };
      if (displayCandidate(node, { fromFrame:source }) === control) {
        parent.postMessage({ type:'od:comment-frame-click', control:node, source:source }, '*');
      }
    }, true);
    window.addEventListener('message', function(event){
      if (event.source !== parent || event.data?.type !== 'od:comment-replay-frame-click') return;
      var step = event.data.step;
      if (!artifactSourceRevision || step?.fromFrame?.sourceRevision !== artifactSourceRevision
        || step.fromFrame.view !== displayState()) return;
      var control = displayCandidate(step.control, { fromFrame:step.fromFrame });
      if (control) activateDisplayControl(control, 'click', true);
    });
  }
  var frameEntries = new WeakMap();
  window.__odObserveFrameClick = function(frame, page, data){
    replayTakenOver = true;
    var pages = window.__odNestedFramePages?.();
    if (!page || pages?.length !== 1 || pages[0][0] !== frame.id) return;
    finishDisplay(frame);
    // A child can mirror its own popup or page id onto the parent. Freeze
    // the verified entry before that local action changes the shell.
    var view = displayState();
    var steps = stepsThroughView(displayHistory, view);
    if (continuousReplay({ steps, view })) frameEntries.set(frame, { page, view, steps:steps.slice(),
      destination:displayState(null, true, false, undefined, { frame }), target:displayNode(frame) });
    pendingDisplay = { element:frame, action:'click', control:data.control, before:displayState(),
      fromFrame:{ ...data.source, page:page }, deadline:performance.now() + commentRenderWait };
  };
  window.__odFramePresented = function(frame){
    frameEntries.delete(frame);
    completeFrameNavigation(displayHistory);
    if (pendingDisplay?.fromFrame && pendingDisplay.element !== frame) finishDisplay(frame);
  };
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
    // Native radio activation precedes the click listener. A label can
    // forward that click to its input without another pointerdown.
    if (kind === 'click' && pendingDisplay?.element?.control === target) {
      if (pendingDisplay.action === 'pointerdown') pendingDisplay.action = 'click';
      return;
    }
    if (kind === 'click' && pendingDisplay?.element === control && pendingDisplay.action === 'pointerdown') {
      if (control?.control?.type === 'radio' || displayState() === pendingDisplay.before) {
        pendingDisplay.precedingActions?.push('pointerdown');
        pendingDisplay.action = 'click';
      }
      return;
    }
    if (kind === 'click' && !event.detail && pendingDisplay?.element === control) {
      if (['Enter',' '].includes(pendingDisplay.action) && displayState() === pendingDisplay.before) pendingDisplay.action = 'click';
      return;
    }
    if (kind === 'focus' && (pendingDisplay || !control?.matches('[role="combobox"],' + hui.selectors.fields))) return;
    if (kind === 'mouseover' && pendingDisplay && pendingDisplay.action !== 'hover'
      && displayState() === pendingDisplay.before) {
      // A child click can still navigate. Keep the actual parent hover as
      // an alternative only while that same child page remains displayed.
      if (pendingDisplay.fromFrame && replayableControl(control)) {
        pendingDisplay.parentHover = { action:'hover', element:control, control:displayControlNode(control), before:pendingDisplay.before };
      }
      return;
    }
    // A flyout can still be transparent when the press arrives. Keep the
    // actual hover with that press only while its view is unchanged.
    var previous = pendingDisplay?.parentHover || pendingDisplay;
    var effect = finishDisplay(control);
    if (!replayableControl(control)) return;
    pendingDisplay = { action:kind === 'mouseover' ? 'hover' : kind, element:control, control:displayControlNode(control) };
    if (previous?.action === 'hover' && previous.element === control && previous.before === effect
      && (kind === 'pointerdown' || kind === 'click')) pendingDisplay.precedingActions = ['hover'];
    // HUI can show the hint before its opening has been observed.
    pendingDisplay.before = displayState();
    if (['pointerdown','click','Enter',' '].includes(kind)) pendingDisplay.choice = observePeerChoice(control);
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
    var view = finishDisplay(el) ?? displayState(null, false, false, undefined, { target:el });
    displayHistory = stepsThroughView(displayHistory, view);
    var steps = targetSteps(displayHistory, el);
    if (!el.closest(dropdownSelector)) {
      var background = backgroundState();
      var end = steps.at(-1)?.effect;
      var compact = background && (end === background || end === view || !steps.length)
        && continuousReplay({ steps:steps, view:end }) && compactReplaySteps(steps, background, event.target);
      if (compact && continuousReplay({ steps:compact, view:background })) {
        steps = compact;
        view = background;
      }
    }
    var rect = displayBox(el);
    if (!rect.width || !rect.height) return;
    // A parent menu can switch views in the same child document without a local gesture.
    if (nestedPreview && kind === 'element' && !steps.length && payload.position.homePoint) {
      var landmark = displayLandmark();
      if (landmark) payload.position.homePoint.view = { ...payload.position.homePoint.view, landmark:landmark };
    }
    var offset = { x:(event.clientX - rect.left)/rect.width, y:(event.clientY - rect.top)/rect.height };
    if ([offset.x,offset.y].some(function(v){return v < 0 || v > 1;})) return;
    var hit = event.target?.nodeType === 1 && event.target;
    payload.position.replay = { version:1, sourceRevision:artifactSourceRevision,
      target:displayNode(el), kind:kind, offset:offset,
      hit:kind === 'element' && hit && hit !== el && el.contains(hit) ? displayNode(hit).identity : undefined,
      view:view, steps:steps.slice() };
    if (inlineRegionTarget(payload.position.replay, payload.position) === el) {
      payload.position.replay.target = displayNode(el, undefined, true);
      if (payload.position.replay.hit && regionHit(hit)) payload.position.replay.hit = displayNode(hit, undefined, true).identity;
    }
    var metric = metricTarget(el);
    if (metric && (kind === 'point' && passiveLayout(el) || kind === 'element' && !el.childElementCount)) {
      payload.position.replay.target.identity = metric;
    }
    var point = payload.position.contentPoint, plan = payload.position.replay;
    var context = (kind === 'point' || el.matches('dd,[role="definition"]')) && localCaption(el);
    if (context) plan.target.context = context;
    if (pickedCaption && payload.position.anchorId && payload.position.artifactAnchor) {
      if (hit === el) {
        plan.captionOnTarget = true;
        plan.target.region = controlRegions(el).next().value;
        plan.target.identity = directCaptionIdentity(el);
        plan.captionHash = digestDisplay(regionText(pickedCaption));
        plan.hit = directCaptionHit(plan);
        rememberDirectCaption(el, plan);
      } else if (plan.hit) {
        plan.hit = captionHitIdentity(hit);
        plan.captionHash = digestDisplay(regionText(pickedCaption));
        if (pickedCaption.parentElement === el.parentElement) plan.captionOnParent = true;
        verifiedCaptions.set(hit, plan.captionHash);
      }
    }
    if (kind === 'point' && el.matches(chartSelector)) {
      // Only the destination view can omit this chart's caption. Keep the
      // original history intact for later pins outside the chart.
      plan.target.region = controlRegion(el);
      if (plan.target.region) plan.view = displayState(null, false, false, undefined, { chart:el });
      var last = plan.steps.at(-1);
      if (last && last.effect === view) plan.steps[plan.steps.length - 1] = { ...last, effect:plan.view };
    } else if (kind === 'point' && point?.region && decorativeBackground(el)) {
      plan.target.region = controlRegion(el);
    } else if (kind === 'point' && point?.region) {
      if (steps.length && layoutSurface(payload.position) === el) plan.steps = [];
      else if (steps.length > 1 && formGapSignature(payload.position, el)) plan.steps = compactReplaySteps(steps);
      if (!plan.steps.length) {
        var layout = pointLayoutHash(el);
        if (layout) plan.layoutHash = layout;
      }
    }
    // Apply the storage limit after stripping a verified round trip.
    if (payload.position.replay.steps.length > 24) {
      payload.position.replayIncomplete = true;
      delete payload.position.replay;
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
    var region = el?.closest(pinRegionSelector);
    if (!region?.matches('section,article') || plan.sourceRevision !== artifactSourceRevision
      || plan.hit || position.presentation || position.containerId || position.semantics
      || plan.kind === 'point' && (position.anchorId || position.reference)) return;
    // A blank surface inside an independent region can survive a sibling form
    // remount too. Never extend this to content revealed by an interaction.
    if (region !== el && (plan.kind !== 'point' || !passiveHit(el)
      || region.querySelector('form') || recordKeys(region).length)) return;
    var form = marginForm(el);
    if (plan.kind === 'element') {
      if (!form || plan.steps.length || !anchor?.target.text || anchor.sourceMarked || anchor.sourceRevision !== artifactSourceRevision
        || anchor.owner || anchor.scope || anchor.row || anchor.display || anchor.objectView || anchor.view.choices
        || anchor.target.selector !== domSelectorFor(el) || declaredNodes('data-comment-anchor', position.anchorId).some(node => node !== el)) return;
    } else if (!form) {
      var forms = region.parentElement.querySelectorAll(':scope > :is(section,article) > form[id]:only-child');
      if (forms.length !== 1 || forms[0].parentElement === region) return;
      form = marginForm(forms[0].parentElement);
      if (!form || el.closest('form,table,[role="tabpanel"],[role="grid"],[data-comment-container]')
        || recordKeys(el).length || owningDisplayPopup(el)
        || pinRegionElement(position.contentPoint?.region, activeCommentPage()) !== region) return;
    }
    if (activeCommentModal() || !position.homePoint?.view || !displayViewMatches(position.homePoint.view)) return;
    if (!continuousReplay(plan)) return;
    // Repeated toggles can refer to the same two buttons many times. Resolve
    // each distinct control once per check, without retaining remounted nodes.
    var checked = new Set();
    for (var step of plan.steps) {
      if (step.action !== 'click' || step.control.tag !== 'button' || step.reveals || step.pagination
        || step.before === step.effect) return;
      var key = JSON.stringify(step.control);
      if (checked.has(key)) continue;
      if (!form.contains(displayCandidate(step.control))) return;
      checked.add(key);
    }
    var node = displayNode(el);
    if (node.path !== plan.target.path || node.identity !== plan.target.identity) return;
    var point = projectCommentElementPoint(el.getBoundingClientRect(), plan.offset);
    if (!point || displayHitNode(point, plan.kind === 'point' ? el : null) !== el) return;
    var view = displayState(null, true, false, undefined, undefined, form);
    return view && digestDisplay([plan, displayNode(form), view, form.parentElement === el ? null : commentTargetContent(region)]);
  }
  function displayPositionMatches(data, el){
    if (!replayChoicesMatch(data.position.replay)) return false;
    if (data.position.replay.target.context && displayTarget(data.position.replay, data.position) !== el) return false;
    var plan = data.position.replay;
    if (plan.captionHash) {
      if (!data.position.anchorId || !data.position.artifactAnchor) return false;
      if (plan.captionOnTarget && (directCaptionTarget(plan) !== el
        || data.position.artifactAnchor.sourceRevision !== artifactSourceRevision || blockingCommentModal(el, new Set()))) return false;
      var outer = !plan.captionOnTarget && unscopedContext(data.position.artifactAnchor);
      if (plan.sourceRevision !== artifactSourceRevision || plan.view !== displayState(plan.view, false)
        || outer && !resolveCommentFingerprint(outer)?.contains(el)) return false;
    }
    // An automatically opened detail may show the same value for another record.
    var reference = data.position.reference;
    // A candidate may veto a mismatched month or picker, never open one.
    var calendar = calendarReference(data.position);
    if (calendar && !matchesCalendarReference(calendar, reference.fingerprint, el)) return false;
    if (nestedPreview && reference?.unresolved?.reason === 'missingEntry') {
      var detail = reference.ancestorChain?.find(entry => entry.identity.detailHash)?.identity;
      if (detail && !resolveCommentFingerprint(detail)?.contains(el)) return false;
    }
    if (plan.layoutHash && pointLayoutHash(el) !== plan.layoutHash) return false;
    var gap = verifiedFormGaps.get(data.commentId || data.id);
    if (gap && plan.kind === 'element') return formGapSignature(data.position, el) === gap;
    var chart = plan.kind === 'point' && plan.target.region && el.matches(chartSelector) && { chart:el };
    if (chart && controlRegion(el) !== plan.target.region) return false;
    var point = chart || plan.kind === 'point' && !data.position.anchorId && data.position.contentPoint?.region
      && { el:el, position:data.position };
    if (plan.sourceRevision !== artifactSourceRevision) {
      if (!isPassivePoint(data.position)) return false;
      var landmark = data.position.homePoint.view.landmark;
      return plan.view === displayState(null, true, false, landmark, chart)
        || plan.view === displayState(plan.view, true, true, landmark, point);
    }
    // Paging changes the view digest, but the verified header does not belong to a data page.
    var header = legacyHeaderTarget(data.position);
    if (header !== undefined) return header === el && !activeCommentModal();
    if (historicalRowDialog(data.position) && !historicalRowClick(data.position, plan.steps.at(-1), el)) return false;
    var focused = focusedCommentDisplay;
    if (focused?.liveKey && focused.id === (data.commentId || data.id)
      && !dialogHasRowKey(owningDisplayPopup(el), focused.liveKey)) return false;
    var anchor = data.position.artifactAnchor;
    // A matching global view cannot prove which record or opener owns a
    // rendered target. Use the same scoped verification as marker refresh.
    if (anchor?.row || anchor?.detail) return !blockingCommentModal(el, new Set()) && declaredCommentTarget(data.position).el === el;
    if (!plan.captionOnTarget && plan.kind === 'element' && data.position.anchorId && anchor && unscopedContext(anchor)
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
    var current = displayState(plan.view, !data.position.anchorId, false, undefined, chart);
    if (plan.view === current || !el.closest(dropdownSelector)
      && plan.view === displayState(plan.view, true, true, undefined, point)) return true;
    if (gap) return formGapSignature(data.position, el) === gap;
    // On first projection the form can still be in the witnessed starting
    // view. Verify the actual blank point without activating any controls.
    return !!point && !!current && plan.steps[0]?.before === current && !!formGapSignature(data.position, el);
  }
  function displayHitNode(point, surface){
    // The marker host covers its own point while the pins are visible.
    var hits = document.elementsFromPoint?.(point.x,point.y) || [document.elementFromPoint?.(point.x,point.y)];
    // A moving decoration can cross a blank point. The next real hit must still be the saved surface.
    return hits.find(function(node){
      return node && !pinLayer.ownsHost(node)
        && !(surface && node !== surface && surface.contains(node) && animatedDecoration(node));
    });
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
  // A responsive column can widen into a previously blank side margin.
  // Stay on the same edge of the verified wrapper, never through an overlay.
  function reflowSurfacePoint(position, el, hit, box, point){
    var width = position.contentPoint?.viewportWidth;
    if (!width || width === window.innerWidth) return;
    var plan = position.replay, direct = plan.kind === 'element';
    if (!direct && layoutSurface(position) !== el) {
      var region = el.closest(pinRegionSelector);
      if (plan.sourceRevision !== artifactSourceRevision || plan.target.region || !region || !passiveHit(el)
        || el.closest('table, [role="row"], ' + displayPopupSelector)
        || region !== pinRegionElement(position.contentPoint.region, activeCommentPage())) return;
      var current = displayNode(el);
      if (current.path !== plan.target.path || !matchesDisplayNode(el, plan.target, current)) return;
      // Once the gap is visible the original projection can be outside the
      // scrollport. Only infer its row when clipped, never through an overlay.
      if (!el.contains(hit)) {
        var visible = commentViewportBounds(el, box);
        if (point.y >= visible.top && point.y < visible.bottom) return;
        var rows = Array.from(el.children).filter(function(child){
          var rect = child.getBoundingClientRect();
          return point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom
            && commentElementRendered(child);
        });
        if (rows.length !== 1) return;
        hit = rows[0];
      }
      if (owningDisplayPopup(hit)) return;
      return reflowGapPoint(el, point, hit);
    }
    if (!el.contains(hit) || owningDisplayPopup(hit)) return;
    if (!direct && hit.closest(displayTriggerSelector + ', ' + displayPopupSelector + ', input,select,textarea,[contenteditable]')) return;
    for (var column = hit; column !== el; column = column.parentElement) {
      if (!['static','relative'].includes(getComputedStyle(column).position)) return;
      if (column.parentElement === el) break;
    }
    var inner = column.getBoundingClientRect();
    var left = inner.left - box.left, right = box.right - inner.right;
    if (Math.abs(left - right) > 1 || inner.width < box.width / 2) return;
    var start = position.replay.offset.x < 0.5;
    var margin = start ? left : right;
    if (direct) {
      // The saved wrapper box preserves the distance from the original edge.
      var inset = start ? position.mx : position.width - position.mx;
      if (el.childElementCount !== 1 || !(inset >= 1 && inset < margin)
        || Math.abs(position.mx - plan.offset.x * position.width) > 1) return;
      return { x:start ? box.left + inset : box.right - inset, y:point.y };
    }
    var overlap = start ? point.x - inner.left : inner.right - point.x;
    if (margin < 2 || overlap < 0 || overlap > margin) return;
    return { x:start ? inner.left - 1 : inner.right + 1, y:point.y };
  }
  function regionHit(hit){
    return hit.childElementCount && !hit.closest(displayTriggerSelector + ', ' + displayPopupSelector + ', table, [role="row"]')
      && hit.querySelector(floatingDisplaySelector);
  }
  // Legacy element pins have a descendant digest but no descendant selector.
  // Index a verified region only on demand. The observer invalidates this
  // index on content changes. Never cache geometry across layout changes.
  var reflowHits;
  function reflowDescendant(root, identity){
    if (!reflowHits) reflowHits = new WeakMap();
    var index = reflowHits.get(root);
    if (!index) {
      index = new Map();
      function add(key, node){
        if (!index.has(key)) index.set(key, node);
        else if (index.get(key) !== node) index.set(key, null);
      }
      for (var node of root.getElementsByTagName('*')) {
        add(displayNode(node).identity, node);
        if (regionHit(node)) add(displayNode(node, undefined, true).identity, node);
      }
      reflowHits.set(root, index);
    }
    return index.get(identity);
  }
  function reflowHitPoint(position, root, preferred){
    var plan = position.replay, width = position.contentPoint?.viewportWidth;
    if (!width || width === window.innerWidth || plan.kind !== 'element'
      || inlineRegionTarget(plan, position, true) !== root) return;
    var target = reflowDescendant(root, plan.hit);
    if (!target || !root.contains(target) || !commentElementRendered(target)
      || target.closest(displayPopupSelector + ', table, [role="row"]')) return;
    if (!target.childElementCount) {
      var center = declaredViewportPoint(target);
      if (center && displayHitNode(center) === target) return center;
      return;
    }
    var gap = reflowGapPoint(target, preferred);
    if (gap && displayHitNode(gap) === target) return gap;
  }
  // Keep the original horizontal position. After wrapping, adjacent DOM
  // children may be in other columns, so compare rows crossing this x only.
  function reflowGapPoint(target, preferred, under){
    var box = target.getBoundingClientRect();
    var x = Math.max(box.left + 1, Math.min(preferred.x, box.right - 1));
    var point = { x:x, y:preferred.y };
    under = under || displayHitNode(point);
    if (under === target) return point;
    if (!under || !target.contains(under) || owningDisplayPopup(under)) return;
    for (var node = under; node !== target; node = node.parentElement) {
      if (!['static','relative'].includes(getComputedStyle(node).position)) return;
    }
    var previous, best, distance = Infinity;
    for (var child of target.children) {
      if (!commentElementRendered(child) || !['static','relative'].includes(getComputedStyle(child).position)) continue;
      var rect = child.getBoundingClientRect();
      if (x < rect.left || x >= rect.right) continue;
      if (previous && (previous.element.contains(under) || child.contains(under))
        && rect.top - previous.bottom >= 2) {
        var y = (previous.bottom + rect.top) / 2;
        var delta = Math.abs(y - preferred.y);
        if (delta < distance) { best = { x:x, y:y }; distance = delta; }
        else if (delta === distance) best = null;
      }
      previous = { element:child, bottom:rect.bottom };
    }
    return best;
  }
  function displayHit(data, el, onGap){
    var plan = data.position.replay;
    el = el || displayTarget(plan, data.position);
    if (!el || !mediaReady(el) || !displayPositionMatches(data, el)) return null;
    // A unique surface can move with its region when cards change order.
    if (plan.kind === 'point' && !plan.target.context && !pointRegion(plan, data.position)
      && !displayKey(el, commentFingerprint(el)) && displayNode(el).path !== plan.target.path) return null;
    var r = displayBox(el);
    var point = { x:r.left + r.width*plan.offset.x, y:r.top + r.height*plan.offset.y };
    // A transformed background may extend well beyond the section that clips it.
    if (plan.kind === 'point' && plan.target.region && !el.matches(chartSelector)) {
      var region = data.position.contentPoint?.region;
      var section = pinRegionElement(region, activeCommentPage());
      if (!section || el.closest(pinRegionSelector) !== section || !decorativeBackground(el)) return null;
      point = projectCommentElementPoint(section.getBoundingClientRect(), region);
      if (!point) return null;
    }
    // No separate descendant digest means the wrapper itself was clicked.
    var direct = plan.kind === 'element' && !plan.hit && inlineRegionTarget(plan, data.position) === el;
    var surface = plan.kind === 'point' || direct ? el : null;
    var hit = displayHitNode(point, surface);
    if (surface && el.localName === 'svg' && el.matches(chartSelector) && hit?.closest('svg') === el
      && !hit.closest('a,[role="button"],[role="link"]')) hit = el;
    if (surface && hit !== el) {
      var blank = reflowSurfacePoint(data.position, el, hit, r, point);
      if (blank) {
        point = blank;
        hit = displayHitNode(point, surface);
        // A clipped candidate can guide focus scrolling, never a successful hit.
        if (onGap && plan.kind === 'point' && hit !== el) {
          var visible = commentViewportBounds(el, r);
          if (point.y < visible.top || point.y >= visible.bottom) onGap(point);
        }
      }
    }
    if (plan.kind === 'element' && imageUnderDecoration(el, hit, point)) hit = el;
    if (!detailMarginClear(el, hit, data.position)) return null;
    if (!hit || (surface ? hit !== el : !el.contains(hit))) return null;
    if (plan.captionHash) {
      if (!verifiedCaptionHit(plan, hit)) return null;
    } else if (plan.hit && displayNode(hit).identity !== plan.hit && !(regionHit(hit)
      && inlineRegionTarget(plan, data.position) === el && displayNode(hit, undefined, true).identity === plan.hit)) {
      point = reflowHitPoint(data.position, el, point);
      if (!point) return null;
    }
    return displayHitPayload(data, el, r, point);
  }
  function displayHitPayload(data, el, r, point){
    var selector = data.position.replay?.kind === 'point' ? coordinatePinSelector(data) : data.selector;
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
  function compactReplaySteps(steps, background, hit){
    function toggle(item){
      return !item.pagination && !item.reveals && ['click','pointerdown','hover','focus'].includes(item.action)
        && dropdownTrigger(displayCandidate(item.control));
    }
    var result = [];
    function trimToggles(view){
      var start = result.findLastIndex(function(item){ return item.before === view; });
      if (start < 0) return;
      var segment = result.slice(start);
      if (segment.some(item => item.choice)) return;
      // An outside click can close a menu without being its trigger. Only
      // discard the round trip if this exact hit was already rendered.
      var dismissed = hit && segment.length === 2 && segment[1].effect === view && outsideDismissals.has(segment[1])
        && dropdownOpenings.get(segment[0])?.has(hit);
      if (background ? dismissed || segment.every(toggle) : !segment[0].reveals) {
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
  var checkingOpenings;
  // A replay can hit the outer target while its new child is still being fetched.
  // Only extend that exact step if adding those documents is the entire change.
  var loadingFrames = new WeakMap();
  function completeFrameNavigation(steps){
    var step = steps.at(-1), loading = loadingFrames.get(step);
    if (!loading) return;
    for (var [frame, current] of loading) {
      if (!current()) {
        loadingFrames.delete(step);
        return;
      }
      if (!frame.hasAttribute('data-od-nested-preview-frame')) return;
    }
    loadingFrames.delete(step);
    if (displayState(null, false, false, undefined, null, null, loading) === step.effect) {
      steps[steps.length - 1] = { ...step, effect:displayState() };
    }
  }
  function restoredInput(signal, control, action, observed){
    if (!restoredDisplays.has(signal) || !observed && !replayableControl(control)) return;
    var parent = owningDisplayPopup(control);
    var trigger = validDisplayTrigger(control, action === 'click') && (observed || !parent) && displayIdentity(control);
    return {
      control:control, parent:parent, pendingFrames:window.__odPendingFrameLoads?.(),
      step:observed || { action:action, control:displayControlNode(control), before:displayState() },
      view:trigger && readDisplayView(),
      entry:trigger && { kind:'view', trigger:trigger, ...displayTriggerOwner(control, trigger) },
    };
  }
  function confirmRestoredInput(signal, input, restored = restoredDisplays.get(signal), opened){
    if (!input || signal.aborted) return;
    var step = input.step;
    if (!step.effect) {
      var effect = displayState();
      if (effect !== step.before) appendDisplayStep(restored.steps, { ...step, effect:effect });
    }
    var last = restored.steps.at(-1);
    if (input.pendingFrames && last && last.control === step.control) {
      var loading = window.__odPendingFrameLoads();
      for (var [frame, current] of input.pendingFrames) if (current()) loading.delete(frame);
      if (loading.size) loadingFrames.set(last, loading);
    }
    if (!input.entry) return;
    var view = readDisplayView();
    if (JSON.stringify(view) !== JSON.stringify(input.view)) {
      if (!input.parent) restored.path.push({ ...input.entry, action:step.action, view:view });
    }
    if (opened?.length) {
      // The replay bypasses trusted gestures. Only inherit a newly opened
      // layer when the control owns it or the observed change was unique.
      var linked = linkedDisplayPopup(input.control);
      var popup = linked || (opened.length === 1 && opened[0]);
      if (!opened.includes(popup) || popup.contains(input.control)) return;
      var container = displayIdentity(popup, input.control);
      if (!container || input.entry.table === null) return;
      var opening = { ...input.entry, kind:displayPopupKind(popup), action:step.action, container:container };
      restored.openings.set(popup, { control:input.control, parent:input.parent, step:opening });
    }
  }
  function adoptRestoredDisplay(signal){
    var restored = restoredDisplays.get(signal);
    if (signal.aborted || !restored?.steps.length) return;
    completeFrameNavigation(restored.steps);
    if (!continuousReplay({ steps:restored.steps, view:displayState() })
      && !continuousReplay({ steps:restored.steps, view:backgroundState() })) return;
    pendingDisplay = null;
    displayHistory = restored.steps.slice();
    var path = restored.path;
    if (path.length && displayViewMatches(path.at(-1).view)) {
      rememberDisplayPath(readDisplayView(), compactDisplayTabSteps(path));
    }
    // Publish only the verified target's own chain, after the final hit.
    var popup = focusedCommentDisplay?.popup;
    var chain = [];
    while (restored.openings?.has(popup)) {
      var entry = restored.openings.get(popup);
      restored.openings.delete(popup);
      if (!displayPopupVisible(popup) || !entry.control.isConnected) return;
      chain.unshift({ ...entry, popup:popup });
      popup = entry.parent;
    }
    if (!chain.length) return;
    var outer = displayPopupPath(popup);
    if (popup && !outer.length) return;
    for (var item of chain) {
      outer = outer.concat(item.step);
      rememberDisplayOpening(item.popup, item.control, outer, item.parent);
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
    if (!replayChoicesMatch(plan)) return [{ kind:'full', plan:plan }];
    // A picker may change its control fingerprint after the first opening.
    // Keep that observed opening and stop as soon as the exact date is visible.
    if (data.replayAttempt !== 'full' && !calendarReference(data.position)) {
      var steps = compactReplaySteps(plan.steps);
      // Wait for the first live reading in place instead of reopening a
      // dismissed overlay. The hit still requires full target verification.
      if (!steps.length && plan.steps.length && layoutSurface(data.position)) {
        return [{ kind:'observed', plan:{ ...plan, steps:[] } }];
      }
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
      // A nested option can repeat the same caption in adjacent groups.
      // Its display chain verifies both the opener and the saved option value.
      var nestedOption = anchor?.display?.optionValue !== undefined && anchor.sourceRevision === artifactSourceRevision
        && entry.filter(function(step){ return step.kind !== 'view'; }).length > 1;
      if ((preferEntry || navigation || nestedOption) && !data.replayAttempt) routes.push({ kind:'entry' });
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
  // Older fixed cells only fingerprinted the mirror's action text. Bind the
  // recorded click to an independent identifier from the dialog snapshot.
  function historicalRowClick(position, step, target){
    var reference = position.reference, pending = reference.unresolved;
    var entry = pending.candidate.steps[0];
    if (pending.sourceRevision !== artifactSourceRevision || entry.table.sourceRevision !== artifactSourceRevision
      || pending.candidate.steps.length !== 1 || entry.action !== 'click' || !reference.fingerprint
      || !pending.owner || !displayViewMatches(pending.candidate.view) || !displayViewMatches(reference.view)
      || !step || step.action !== 'click' || step !== position.replay.steps.at(-1)
      || step.control.tag !== 'button' || step.effect !== position.replay.view) return null;
    var root = readOwner(pending.owner).root;
    if (!root) return null;
    var found;
    for (var host of hui.tableHosts(root)) {
      if (commentElementHidden(host) || owningDisplayPopup(host)) continue;
      var table = hui.table(host);
      if (!table?.fixedRow) continue;
      var keys = table.columns.filter(column => column.property === (table.rowKey || 'id'));
      if (keys.length !== 1) continue;
      var rows = hui.tableRows(host);
      for (var row of rows) {
        var cell = renderedColumn(row, keys[0], table.columns);
        var value = cell && commentTargetText(cell);
        if (!value || !reference.ancestorChain.some(item => containsRecordKey(item.identity.text, 'id:' + value))) continue;
        if (found) return null;
        found = { row:row, value:value, table:table, rows:rows };
      }
    }
    if (!found) return null;
    var buttons = ['left','right'].flatMap(function(side){
      var mirror = found.table.fixedRow(side, found.rows, found.row);
      return mirror ? Array.from(mirror.querySelectorAll('button')).filter(button => button.closest('tr') === mirror
        && renderedDisplayTrigger(button) && matchesDisplayNode(button, step.control)) : [];
    });
    var button = buttons.length === 1 && buttons[0];
    // The unresolved path can veto a conflicting visible row, never supply an action.
    if (!button || !verifyOpener({ owner:pending.owner, view:reference.view }, entry, button)
      || resolveDisplayStep(entry, null) !== button) return null;
    if (target) {
      var popup = owningDisplayPopup(target);
      if (!layerMatches(entry, popup, target) || !detailHasKey(popup, 'id:' + found.value)
        || !matchesFingerprint(target, reference.fingerprint)) return null;
    }
    return button;
  }
  function historicalRowDialog(position){
    var pending = position.reference?.unresolved;
    var entry = pending?.candidate?.steps[0];
    return !position.anchorId && pending?.reason === 'entryAmbiguous' && entry?.kind === 'dialog'
      && entry.table && (entry.ownerRegion === 'right' || entry.ownerRegion === 'left');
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
  // A hover caption must be a newly inserted, pointer-transparent child.
  // Keep direct pointer readings separate from captions beside a hovered branch.
  var hoverHit, pickedCaption;
  var hoverAdditions = new WeakMap(), verifiedCaptions = new WeakMap();
  document.addEventListener('mouseleave', function(event){
    if (!event.isTrusted) return;
    hoverAdditions.delete(event.target);
    if (pickedCaption?.parentElement === event.target) pickedCaption = null;
  }, true);
  function passiveCaption(node, direct){
    var actions = displayTriggerSelector + ', ' + privateText + ', [tabindex], [onclick], [onpointerdown]';
    if ((direct ? node.matches(actions) : !passiveHit(node)) || !commentElementRendered(node) || !regionText(node).trim()
      || node.querySelector(actions)) return false;
    var style = getComputedStyle(node);
    return style.pointerEvents === 'none' && ['absolute','fixed'].includes(style.position);
  }
  // A focusable surface can expose a live reading in its own label and
  // redraw time ticks. Keep its name, units, record keys and all other text.
  function directCaptionIdentity(el){
    var label = commentLabel(el);
    if (!label || el.closest(displayTriggerSelector + ', ' + displayPopupSelector + ', form, table, [inert], [draggable="true"]')
      || el.matches('input, select, textarea, [contenteditable], [onclick]')
      || el.querySelector(displayTriggerSelector + ', ' + privateText + ', input, select, [tabindex], [onclick]')) return;
    var keys = fingerprintKeyAttributes.filter(name => name !== 'aria-label').map(name => el.getAttribute(name));
    var caption = directCaption(el);
    var parts = Array.from(el.childNodes).filter(node => node !== caption).map(function(node){
      if (node.nodeType === 3) return node.nodeValue.trim();
      if (node.nodeType !== 1) return;
      var text = regionText(node).trim();
      return [node.localName, /^\d{1,2}:\d{2}(:\d{2})?$/.test(text) ? 'clock' : text];
    }).filter(Boolean);
    return digestDisplay([el.localName, keys, el.getAttribute('role'), el.getAttribute('tabindex'),
      recordKeys(el), readingShape(label), parts]);
  }
  function directCaptionHit(plan){
    return digestDisplay([plan.target.path, plan.target.identity, plan.target.region, plan.offset.x, plan.offset.y, plan.captionHash]);
  }
  function directCaptionTarget(plan){
    if (plan.sourceRevision !== artifactSourceRevision || !plan.target.region || plan.hit !== directCaptionHit(plan)) return;
    var found;
    for (var el of document.getElementsByTagName(plan.target.tag)) {
      if (directCaptionIdentity(el) !== plan.target.identity || !commentElementRendered(el)
        || controlRegions(el).next().value !== plan.target.region) continue;
      if (found) return;
      found = el;
    }
    if (found && displayNode(found).path === plan.target.path) return found;
  }
  var directCaptions = new WeakMap();
  function rememberDirectCaption(el, plan){
    var points = directCaptions.get(el) || new Set();
    points.add(plan.hit);
    directCaptions.set(el, points);
  }
  function directCaption(el){
    var additions = el === hoverHit && hoverAdditions.get(el);
    if (!additions) return;
    var hints = Array.from(el.children).filter(child => additions.has(child) && passiveCaption(child, true));
    if (hints.length === 1) return hints[0];
  }
  function observedCaption(el, hit){
    if (hit === el) {
      var tip = directCaption(el);
      if (tip && controlRegions(el).next().value && directCaptionIdentity(el)) return tip;
      return;
    }
    var parent = el.parentElement;
    if (hit !== hoverHit || !el.contains(hit)
      || !hoverAdditions.has(el) && !hoverAdditions.has(parent) || !passiveLayout(el)) return;
    for (var node = hit; node !== el; node = node.parentElement) {
      if (!passiveHit(node) || recordKeys(node).length) return;
    }
    // A selected date group may share a single caption with its siblings.
    var roots = [el];
    if (parent && hoverAdditions.has(parent) && passiveLayout(parent) && !recordKeys(el).length) roots.push(parent);
    var hints = roots.flatMap(function(root){
      var added = hoverAdditions.get(root);
      return added ? Array.from(root.children).filter(child => added.has(child) && !child.contains(hit) && passiveCaption(child)) : [];
    });
    if (hints.length === 1) return hints[0];
  }
  function captionHitIdentity(hit){
    var node = displayNode(hit);
    return digestDisplay([node.path, node.identity]);
  }
  function verifiedCaptionHit(plan, hit){
    if (plan.captionOnTarget) return directCaptions.get(hit)?.has(plan.hit);
    return verifiedCaptions.get(hit) === plan.captionHash && captionHitIdentity(hit) === plan.hit;
  }
  // Older aggregate fingerprints can include a caption that only existed
  // while the pointer was over the saved descendant. Never probe a control
  // or search other points for a caption that happens to match.
  function captionCandidate(data, el){
    var position = data.position, anchor = position.artifactAnchor, plan = position.replay;
    if (!data.staged || plan.kind !== 'element' || !plan.hit || !position.anchorId || !anchor?.target.textHash
      || plan.sourceRevision !== artifactSourceRevision || anchor.sourceRevision !== artifactSourceRevision
      || anchor.objectView || savedCommentOwner(position) != null || activeCommentModal()) return false;
    var outer = unscopedContext(anchor), scope = scopeElement(outer);
    return scope?.contains(el) && matchesAttributes(scope, outer) && commentTargetText(scope) === outer.text
      && displayNode(el).path === plan.target.path && matchesAttributes(el, anchor.target)
      && commentTargetText(el) === anchor.target.text && !matchesFingerprint(el, anchor.target);
  }
  async function verifyPointCaption(data, el, signal){
    var plan = data.position.replay, anchor = data.position.artifactAnchor;
    var owner = plan.captionOnParent ? el.parentElement : el;
    if (plan.captionOnParent && (!owner || !passiveLayout(owner) || recordKeys(el).length)) return;
    var direct = plan.captionOnTarget;
    if (plan.captionHash && (!data.staged || data.readOnly || data.mountedOnly || !displayPositionMatches(data, el)
      || !direct && (!passiveLayout(el) || declaredCommentTarget(data.position).el !== el || displayNode(el).path !== plan.target.path))) return;
    var box = displayBox(el);
    var point = { x:box.left + box.width * plan.offset.x, y:box.top + box.height * plan.offset.y };
    var hit = displayHitNode(point);
    if (!hit || !el.contains(hit) || plan.view !== displayState(plan.view, false)) return;
    if (direct ? hit !== el : hit === el || (plan.captionHash ? captionHitIdentity(hit) : displayNode(hit).identity) !== plan.hit) return;
    var path = [], children = new Set();
    for (var node = hit; node !== owner; node = node.parentElement) {
      if (!passiveHit(node) || recordKeys(node).length) return;
      path.push(node);
      for (var child of node.children) children.add(child);
    }
    if (plan.captionHash) {
      path.push(owner);
      for (var child of owner.children) children.add(child);
    }
    var before = commentTargetContent(owner);
    try {
      if (direct) el.dispatchEvent(new PointerEvent('pointermove', { bubbles:true, pointerType:'mouse', clientX:point.x, clientY:point.y }));
      else for (var parent of path.slice().reverse()) parent.dispatchEvent(new MouseEvent('mouseenter', { clientX:point.x, clientY:point.y }));
      await nextGeometrySample();
      var additions = path.flatMap(parent => Array.from(parent.children).filter(child => !children.has(child)));
      if (signal.aborted || additions.length !== 1) return;
      var tip = additions[0], container = tip.parentElement;
      if (plan.captionHash) {
        if (container !== owner || !passiveCaption(tip, direct) || digestDisplay(regionText(tip)) !== plan.captionHash) return;
      } else {
        if (!matchesFingerprint(el, anchor.target)
          || !resolveCommentFingerprint(unscopedContext(anchor))?.contains(el) || !displayHit(data, el)) return;
        if (!['absolute','fixed'].includes(getComputedStyle(tip).position) || !commentElementRendered(tip)
          || tip.matches(displayTriggerSelector) || tip.querySelector(displayTriggerSelector + ', ' + privateText)
          || inlineCaptions.has(container)) return;
        var caption = regionText(tip);
        var index = Array.from(container.childNodes).indexOf(tip);
      }
    } finally {
      if (direct) el.dispatchEvent(new PointerEvent('pointerleave', { pointerType:'mouse' }));
      else for (var parent of path) parent.dispatchEvent(new MouseEvent('mouseleave'));
      await nextGeometrySample();
    }
    if (signal.aborted || tip.isConnected || displayHitNode(point) !== hit || !owner.contains(container)) return;
    if (direct) {
      if (displayPositionMatches(data, el)) rememberDirectCaption(el, plan);
      return;
    }
    if (before !== commentTargetContent(owner)) return;
    if (plan.captionHash) {
      verifiedCaptions.set(hit, plan.captionHash);
      return;
    }
    if (!caption) return;
    inlineCaptions.set(container, new Map([[index, [caption]]]));
    if (!displayHit(data, el)) inlineCaptions.delete(container);
  }
  // The parent witnesses the navigation. The child alone can verify the pin.
  window.__odCaptureFrameReplay = function(frame, point){
    if (!artifactSourceRevision || !point || !frame.clientWidth || !frame.clientHeight) return;
    finishDisplay(frame);
    var view = displayState();
    var steps = stepsThroughView(displayHistory, view);
    var entry = frameEntries.get(frame);
    if (entry && window.__odNestedFramePages?.()?.some(([id, page]) => frame.id === id && page === entry.page)) {
      steps = entry.steps;
      view = entry.view;
    } else entry = null;
    if (steps.length > 24 || !continuousReplay({ steps, view })) return;
    if (steps.length) {
      var destination = entry?.destination || displayState(null, true, false, undefined, { frame });
      if (destination && destination !== view && destination !== steps.at(-1).before) {
        steps = steps.slice();
        steps[steps.length - 1] = { ...steps.at(-1), effect:destination };
        view = destination;
      }
    }
    return { version:1, sourceRevision:artifactSourceRevision, target:entry?.target || displayNode(frame), kind:'element',
      offset:{ x:point.x / frame.clientWidth, y:point.y / frame.clientHeight }, view:view, steps:steps.slice() };
  };
  window.__odFrameReplayPending = function(id){
    return latestCommentFocusId === id && completedCommentFocusId !== id;
  };
  // Only a staged document without intervening user edits may change a
  // replay-owned dialog. Original and parked previews stay read-only.
  var replayTakenOver = false;
  for (var gesture of ['pointerdown','keydown','input','change']) {
    window.addEventListener(gesture, function(event){
      if (event.isTrusted) replayTakenOver = true;
    }, true);
  }
  function frameRouteKey(plan){
    return JSON.stringify([plan.sourceRevision, plan.view, plan.target, plan.steps]);
  }
  window.__odRestoreFrameReplay = async function(frameId, data){
    if (latestCommentFocusId === data.requestId) return;
    stopCommentFocus();
    window.__odCanResumeFrame = null;
    latestCommentFocusId = data.requestId;
    var route = replayCandidates({ ...data, position:{ replay:currentCommentRevision(data).position.replay } })[0];
    var plan = route?.plan;
    var controller = declaredFocus = new AbortController();
    var sameSource = plan && artifactSourceRevision && plan.sourceRevision === artifactSourceRevision;
    // A responsive portal can collapse the recorded menu into an overflow
    // control. Restore only the staged route's layout, never invent a click.
    var width = data.position.contentPoint?.viewportWidth;
    var style = document.documentElement.style;
    // A preceding click in a sibling frame cannot identify an outer menu.
    var firstOuter = plan?.steps.find(step => !step.fromFrame);
    var expand = sameSource && data.staged && !style.minWidth && width > window.innerWidth && width <= 4096
      && firstOuter && !displayCandidate(firstOuter.control);
    try {
      if (expand) {
        style.minWidth = width + 'px';
        await nextGeometrySample();
        await nextGeometrySample();
      }
      var restored = sameSource && !controller.signal.aborted
        && await replayDisplayPosition({ position:{ replay:plan } }, commentFocusRequest, controller.signal, plan, frameId);
    } finally {
      if (expand) {
        style.removeProperty('min-width');
        await nextGeometrySample();
        await nextGeometrySample();
      }
    }
    if (controller.signal.aborted) return;
    completedCommentFocusId = data.requestId;
    schedulePostTargets(true);
    if (restored) {
      adoptRestoredDisplay(controller.signal);
      var source = window.__odFrameSource?.(document.getElementById(frameId));
      var routeKey = frameRouteKey(data.position.replay);
      window.__odCanResumeFrame = function(current, next){
        return !replayTakenOver && source && current.id === frameId && window.__odFrameSource(current) === source
          && frameRouteKey(next) === routeKey && displayState(plan.view, true) === plan.view && displayTarget(plan) === current;
      };
      return true;
    }
    else window.parent.postMessage({ type:'od:comment-focus-result', requestId:data.requestId, hidden:true,
      anchorUnavailable:true, retryReplay:route?.kind === 'observed' ? 'full' : undefined }, '*');
  };
  async function replayDisplayPosition(data, request, signal, plan, frameId){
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
    function targetLoading(){
      return frameId && window.__odFrameLoading?.(frameId);
    }
    async function until(read, loading){
      var started = performance.now();
      var end = started + commentRenderWait;
      // A tracked iframe fetch and its listener can outlive a control render.
      // Bound the entire step even if the portal keeps replacing the frame.
      var loadEnd = started + 6000;
      while (!signal.aborted && performance.now() < end) {
        var result = await read();
        if (result) return result;
        if (loading?.()) end = Math.min(loadEnd, performance.now() + commentRenderWait);
        await nextGeometrySample();
      }
    }
    function reached(step, view){
      return step.effect === view && (!step.choice || choiceState(step) === step.choice.after) && (!step.reveals || !!displayCandidate(step.reveals));
    }
    function replayState(expected){
      var view = displayState(expected, !data.position.anchorId);
      if (Array.isArray(expected) ? expected.includes(view) : expected === view) return view;
      if (frameId && expected === plan.view) {
        var frame = document.getElementById(frameId);
        if (frame && displayState(null, true, false, undefined, { frame }) === plan.view) return plan.view;
      }
      if (expected === plan.view && plan.kind === 'point' && ['canvas','svg'].includes(plan.target.tag)) {
        var chart = replayTarget();
        if (chart && displayPositionMatches(data, chart)) return plan.view;
      }
      return backgroundState();
    }
    var states = [plan.view, plan.steps[0]?.before, ...plan.steps.map(function(step){ return step.effect; })];
    // The starting view can include the visible home frame even when the
    // recorded action belongs to the outer menu. Never wait on a matched view.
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
      if (target && view === plan.view && replayChoicesMatch(plan)) return captionCandidate(data, target) ? { next:plan.steps.length } : { mismatch:true };
      if (!plan.steps.length || !plan.steps[0].before || view === plan.steps[0].before) return { next:0 };
      var matches = plan.steps.map(function(step, index){ return reached(step, view) ? index + 1 : null; })
        .filter(function(index){ return index !== null; });
      if (matches.length === 1) return { next:matches[0] };
    }, function(){ return frameId && window.__odPendingFrameLoads?.().size; });
    if (!start || start.mismatch) return null;
    var replayed = { steps:plan.steps.slice(0, start.next), path:[], openings:new Map() };
    for (var index = start.next; index < plan.steps.length; index++) {
      var step = plan.steps[index];
      var current = replayTarget();
      if (current && displayHit(data, current)) break;
      if ((step.reveals || step.choice) && reached(step, replayState(step.effect))) {
        replayed.steps.push(step);
        continue;
      }
      if (step.fromFrame) {
        if (!frameId || !await until(function(){
          return replayState(step.before) === step.before && window.__odReplayFrameClick?.(step);
        }, function(){ return window.__odFrameLoading?.(frameId, step.fromFrame.page); })) return null;
        if (!await until(function(){
          return !targetLoading() && replayState(step.effect) === step.effect;
        }, targetLoading)) return null;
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
      // Duplicate controls must never be activated by DOM order.
      var ambiguous = {};
      var entry = popupEntry(data.position.artifactAnchor?.display);
      var rowOpener = entry?.table && step === data.position.replay.steps.at(-1) && step.action === entry.action;
      var live = null;
      var hover = step.action === 'hover' && !step.reveals && step.effect !== step.before;
      var satisfied = {};
      var waitForEffect = false;
      var findControl = function(){
        // A view can finish mounting while we look for a hovered control.
        // Check the full outcome before a legacy digest can omit pagination.
        var view = hover && displayState(null, true);
        if (view === step.effect) return satisfied;
        if (waitForEffect) return;
        if (step.before && view !== step.before && replayState(step.before) !== step.before) return;
        if (historicalRowDialog(data.position) && step === data.position.replay.steps.at(-1)) {
          return historicalRowClick(data.position, step) || ambiguous;
        }
        var exact = displayCandidate(step.control, { ambiguous });
        if (step.choice && choiceState(step) !== step.choice.before) return;
        // A fixed column can repeat the same action on every row. Only
        // the final opener can use the saved dialog's table binding.
        if (rowOpener && exact === ambiguous) {
          var bound = resolveDisplayStep(entry, null);
          return bound && matchesDisplayNode(bound, step.control) ? bound : ambiguous;
        }
        if (exact === ambiguous && plan.sourceRevision === artifactSourceRevision && step.action === 'click') {
          return legacyRadio(step) || ambiguous;
        }
        if (hover && exact === ambiguous) {
          // Only the recorded outcome can settle an ambiguous hover.
          waitForEffect = true;
          return;
        }
        if (exact || !step.before) return exact;
        var candidate = liveReplayButton(data.position, step);
        if (candidate?.verified) {
          live = candidate;
          return live.button;
        }
      };
      var control = await until(findControl);
      if (control === satisfied) {
        replayed.steps.push(step);
        continue;
      }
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
      // A keyed row can be recycled with the same button in the same place.
      // Verify the saved table binding before activating the final opener.
      if (rowOpener && control.closest('tr, [role="row"]') && (resolveDisplayStep(entry, null) !== control
        || !verifyOpener(data.position.artifactAnchor, entry, control))) return null;
      control.scrollIntoView({ block:'nearest', behavior:'instant' });
      var before = new Set(visibleDisplayPopups({ beforeGesture:true }));
      var motion = new WeakSet(document.getAnimations?.());
      var input = restoredInput(signal, control, step.action, step);
      var prior = displayState();
      // Direct hover readings are produced only after a pointer move in the
      // verified selection. Static axis text need not change with the switch.
      if (step.choice && !plan.captionOnTarget) {
        // A previous value can fail the target fingerprint. Use the saved
        // path only to veto stale content, never to select or activate it.
        var priorTarget = current || queryCommentElement(data.position.artifactAnchor?.target?.selector || data.selector);
        if (priorTarget && !priorTarget.contains(control) && (current || displayNode(priorTarget).path === plan.target.path)) {
          var reading = commentTargetContent(priorTarget);
          if (reading) pendingChoiceReadings.set(control, {
            after:step.choice.after, target:new WeakRef(priorTarget), content:digestDisplay(reading)
          });
        }
      }
      for (var action of [...(step.precedingActions || []), step.action]) {
        // Only the final action may explicitly toggle a component. Earlier
        // inputs reproduce the gesture while the same control owns it.
        var finalAction = action === step.action;
        activateDisplayControl(control, action, finalAction ? !hui.control(control)?.expanded : undefined);
        if (finalAction || reached(step, displayState(null, true))) break;
        if (signal.aborted || !commentElementRendered(control) || displayCandidate(step.control) !== control) return null;
      }
      // Moving through a flyout into the displayed frame ends the hover.
      // Only leave an already open menu, never the trigger opening it.
      if (frameId && hover && control.matches('[role="menuitem"]') && before.has(owningDisplayPopup(control))) {
        await nextGeometrySample();
        var pages = window.__odNestedFramePages?.();
        if (!signal.aborted && pages?.length === 1 && replayState(step.effect) !== step.effect) {
          document.getElementById(pages[0][0])?.dispatchEvent(new MouseEvent('mouseover', { bubbles:true, relatedTarget:control }));
        }
      }
      // A menu can close before the next sample. Accept the following
      // hover only when its entire recorded result is already visible.
      var next = frameId && step.action === 'click' && !step.reveals && plan.steps[index + 1];
      var completed = await until(function(){
        if (targetLoading()) return;
        if (reached(step, replayState(step.effect))) return step;
        if (next?.action === 'hover' && !next.reveals && next.effect !== step.before
          && reached(next, displayState(null, true))) return next;
      }, targetLoading);
      if (!completed) return null;
      if (completed === next) index++;
      // A new pin in this frame needs the observed page transitions even
      // when the saved plan was recorded without page numbers.
      var effect = displayState();
      replayed.steps.push({ ...step, before:prior, effect:effect, reveals:prior === effect ? step.reveals : undefined });
      var opened = visibleDisplayPopups().filter(function(popup){ return !before.has(popup); });
      confirmRestoredInput(signal, input, replayed, opened);
      for (var popup of opened) shortenReplayMotion(popup, displayPopupKind(popup), motion);
    }
    if (plan.steps.length && !signal.aborted && request === commentFocusRequest) {
      restoredDisplays.set(signal, replayed);
    }
    if (frameId) return !signal.aborted && replayTarget()?.id === frameId && replayState(plan.view) === plan.view;
    // The table adapter can restore filters and pagination. An inline
    // panel's text includes its rows, so let them mount before checking it.
    var anchor = data.position.artifactAnchor;
    if (anchor?.row && !anchor.display?.steps.some(inlinePanelStep) && !displayTarget(plan)) return null;
    var previous, scrolled, checkedCaption;
    return until(async function(){
      var el = replayTarget();
      if (!el) return;
      if (live && !dialogHasRowKey(owningDisplayPopup(el), live.key)) return;
      var gap;
      // Only this synchronous candidate check can see uncommitted openings.
      checkingOpenings = replayed.openings;
      try {
        var payload = displayHit(data, el, function(point){ gap = point; });
      } finally { checkingOpenings = undefined; }
      if (!payload && el !== scrolled && mediaReady(el)) {
        scrolled = el;
        var box = displayBox(el);
        if (el === document.documentElement) {
          window.scrollTo({ top:window.scrollY + box.top + box.height * plan.offset.y - window.innerHeight / 2, behavior:'instant' });
        } else {
          await revealCommentAnchor(el, request, {
            width:box.width, height:box.height, mx:box.width * plan.offset.x,
            my:gap ? gap.y - box.top : box.height * plan.offset.y
          }, true);
        }
        return;
      }
      if (!payload && !checkedCaption && el === scrolled) {
        checkedCaption = true;
        if (plan.captionHash || captionCandidate(data, el)) await verifyPointCaption(data, el, signal);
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
