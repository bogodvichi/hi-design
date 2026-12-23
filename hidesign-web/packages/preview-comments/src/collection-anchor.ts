// Runs inside the preview iframe. Capture state on annotation and change it only
// in response to an explicit focus request for a saved comment.
export const PREVIEW_COMMENT_COLLECTION = String.raw`function(path, domPath, query, visible, inPopover, click, recorder){
  var rowSelector = 'tr, [role="row"], li, [role="listitem"]';
  var tableSelector = 'table, [role="table"], [role="grid"], [role="treegrid"]';
  var listSelector = 'ul, ol, [role="list"]';
  var scopeSelector = tableSelector + ', ' + listSelector;
  var regionSelector = 'section, [data-region], [role="region"], dialog, [role="dialog"], main';
  var choiceSelector = '[role="option"], li';
  var customFieldSelector = 'input[readonly]:is([type="text"], :not([type])), [role="combobox"]';
  var observedPages = new WeakMap();
  var verifiedPages = new WeakMap();
  var pendingPage;
  var selectedChoices = new WeakMap();
  var appliedChoices = new WeakMap();
  var pendingChoice;
  var pendingApply;
  function hash(value){
    var first = 2166136261;
    var second = 5381;
    for (var i = 0; i < value.length; i++) {
      var code = value.charCodeAt(i);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second, 33) ^ code;
    }
    return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
  }
  function normalized(value){ return (value || '').replace(/\s+/g, ' ').trim(); }
  function owner(row){ return row.parentElement?.closest(row.matches('tr, [role="row"]') ? tableSelector : listSelector); }
  function dataRow(row){
    return !row.closest('thead') && (!row.matches('tr, [role="row"]')
      || Boolean(row.querySelector('td, [role="cell"], [role="gridcell"]')));
  }
  function rows(scope){
    return Array.from(scope.querySelectorAll(rowSelector)).filter(function(row){ return owner(row) === scope && dataRow(row); });
  }
  function itemKey(row){
    for (var attr of ['data-row-key', 'data-item-key', 'data-key', 'data-id', 'id']) {
      var value = row.getAttribute(attr);
      if (value) return hash(attr + ':' + value);
    }
    return hash('text:' + normalized(row.textContent));
  }
  function area(scope){ return scope.closest(regionSelector); }
  function scopeKey(scope, includeNestedHeaders){
    var region = area(scope);
    var headers = Array.from(scope.querySelectorAll('thead th, [role="columnheader"]'))
      .filter(function(header){ return includeNestedHeaders || header.closest(scopeSelector) === scope; })
      .map(function(el){ return normalized(el.textContent); }).sort();
    return hash(JSON.stringify([scope.localName, scope.id, scope.getAttribute('role'), scope.getAttribute('aria-label'),
      region?.id, region?.getAttribute('data-region'), headers]));
  }
  function matchesScopeKey(scope, saved){
    // Earlier anchors included descendant headers. Accept that exact key on the same table.
    return scopeKey(scope) === saved || scopeKey(scope, true) === saved;
  }
  function findScope(anchor, page){
    var scope = query(anchor.selector);
    return scope?.matches(scopeSelector) && (!page || page.contains(scope)) && matchesScopeKey(scope, anchor.scopeKey)
      && document.querySelectorAll(anchor.selector).length === 1 ? scope : null;
  }
  function matchingRows(scope, anchor){
    return rows(scope).filter(function(row){ return itemKey(row) === anchor.itemKey; });
  }
  function columns(scope, row){
    var headers = Array.from(scope.querySelectorAll('thead tr, [role="row"]:has([role="columnheader"])')).filter(function(row){
      return row.closest(tableSelector) === scope && (row.closest('thead') || Array.from(row.querySelectorAll('[role="columnheader"]')).some(function(header){
        return header.closest(tableSelector) === scope;
      }));
    });
    if (headers.length !== 1) return [];
    var cells = Array.from(row.children);
    var labels = Array.from(headers[0].children).map(function(header){
      return normalized(header.getAttribute('aria-label') || header.textContent);
    });
    if (labels.length !== cells.length || headers[0].querySelector('[colspan], [rowspan]')) return [];
    return cells.map(function(cell, index){
      var label = labels[index];
      return label && labels.indexOf(label) === labels.lastIndexOf(label) ? { cell:cell, key:hash(label) } : null;
    }).filter(Boolean);
  }
  function target(anchor, page, hint, text, panel){
    if (anchor.ambiguous) return null;
    var scope = findScope(anchor, page);
    var scopes = panel ? [panel.closest(tableSelector), ...panel.querySelectorAll(scopeSelector)] : [scope];
    var matches = scopes.flatMap(function(candidate){
      if (!candidate || (page && !page.contains(candidate)) || busy(candidate) || !matchesScopeKey(candidate, anchor.scopeKey)) return [];
      return matchingRows(candidate, anchor).filter(function(row){ return !panel || panel.contains(row) || row === panel.parentElement; });
    });
    if (matches.length !== 1 || !visible(matches[0])) return null;
    var row = matches[0];
    scope = owner(row);
    var root = row;
    var relative = anchor.itemPath;
    var column = anchor.columnKey && columns(scope, row).find(function(item){ return item.key === anchor.columnKey; });
    if (column) {
      root = column.cell;
      relative = relative.replace(/^ > [^>]+/, '');
    } else if (anchor.columnKey && (!text || !relative || scopeKey(scope) === anchor.scopeKey)) {
      return null;
    }
    var el = root;
    if (relative) {
      try { el = root.querySelector(':scope' + relative); } catch (_) { return null; }
    }
    var tag = /^<([a-z][a-z0-9-]*)/i.exec(hint || '')?.[1];
    if (!el || !row.contains(el) || tag && el.localName !== tag) return null;
    if (!column && anchor.itemPath && text && normalized(el.textContent).slice(0, 160) !== normalized(text)) return null;
    return el;
  }
  function pageItems(group){
    return Array.from(group.children).flatMap(function(item){
      var control = item.matches('li, button, [role="button"]')
        ? item.querySelector('button, [role="button"]') || item : null;
      var label = control && normalized(control.textContent);
      if (!label || !/^[1-9]\d{0,5}$/.test(label) || control.matches('button[type="submit"], button[type="reset"]')
        || (control.tagName === 'BUTTON' && control.form && control.type !== 'button')
        || control.matches('a[href]') || (control === item && item.querySelector('a[href]'))) return [];
      var active = '[aria-current="page"], [aria-current="true"], [aria-selected="true"], .active, .is-active';
      return [{ page:Number(label), control:control, active:item.matches(active) || control.matches(active),
        disabled:Boolean(control.closest(':disabled, [aria-disabled="true"], [inert]')) }];
    });
  }
  function pagerFor(region){
    var pagers = Array.from(region.querySelectorAll('ul, ol, nav, [role="navigation"], [aria-label]')).filter(function(group){
      var items = pageItems(group);
      return items.length >= 2 && items.filter(function(item){ return item.active; }).length === 1
        && new Set(items.map(function(item){ return item.page; })).size === items.length;
    });
    return pagers.length === 1 ? pagers[0] : null;
  }
  function sharesCollectionControls(scope, region, rendered){
    return Array.from(region.querySelectorAll(tableSelector + ', [role="list"]')).every(function(candidate){
      if (candidate === scope || scope.contains(candidate)) return true;
      var other = rows(candidate);
      if (!other.length) return true;
      if (!scope.matches('table') || !candidate.matches('table') || rendered.length !== other.length) return false;
      var wrapper = scope.parentElement;
      while (wrapper && !wrapper.contains(candidate)) wrapper = wrapper.parentElement;
      if (!wrapper || wrapper === region) return false;
      // Fixed columns can render in a second table under the same wrapper.
      // Require an overlay and matching cells in each corresponding row.
      function overlaid(table){
        for (var node = table; node !== wrapper; node = node.parentElement) {
          if (/^(absolute|fixed)$/.test(getComputedStyle(node).position)) return true;
        }
        return false;
      }
      var scopeOverlaid = overlaid(scope);
      if (scopeOverlaid === overlaid(candidate)) return false;
      var fixed = scopeOverlaid ? rendered : other;
      var primary = scopeOverlaid ? other : rendered;
      return fixed.every(function(row, index){
        var base = primary[index];
        if (!row.cells || !base.cells) return false;
        var fixedRect = row.getBoundingClientRect();
        var baseRect = base.getBoundingClientRect();
        if (fixedRect.height && baseRect.height && Math.abs(fixedRect.top - baseRect.top) >= 2) return false;
        var values = Array.from(base.cells, function(cell){ return normalized(cell.textContent); });
        var cells = Array.from(row.cells, function(cell){ return normalized(cell.textContent); });
        return cells.length <= values.length && cells.some(Boolean)
          && cells.every(function(text){ return !text || values.includes(text); });
      });
    });
  }
  function observePage(control){
    pendingPage?.confirm();
    pendingPage?.stop();
    for (var group = control.parentElement; group && group !== document.body; group = group.parentElement) {
      if (!group.matches('ul, ol, nav, [role="navigation"], [aria-label]')) continue;
      var items = pageItems(group);
      var chosen = items.find(function(item){ return item.control.contains(control); });
      if (items.length < 2 || !chosen || chosen.active || chosen.disabled
        || items.filter(function(item){ return item.active; }).length !== 1
        || new Set(items.map(function(item){ return item.page; })).size !== items.length) continue;
      var page = chosen.page;
      var pager = group;
      var observer = new MutationObserver(confirm);
      var timer = window.setTimeout(stop, 1000);
      pendingPage = { confirm:confirm, stop:stop };
      observer.observe(pager, { subtree:true, childList:true, attributes:true,
        attributeFilter:['aria-current', 'aria-selected', 'class'] });
      return;
    }
    function confirm(){
      if (!pageItems(pager).some(function(item){ return item.page === page && item.active; })) return;
      observedPages.set(pager, page);
      stop();
    }
    function stop(){
      observer.disconnect();
      window.clearTimeout(timer);
      pendingPage = null;
    }
  }
  function customFieldKey(field){
    if (!field?.matches(customFieldSelector)
      || !visible(field) || field.closest(':disabled, [aria-disabled="true"], [inert]')) return null;
    return hash(JSON.stringify([field.localName, field.id, field.getAttribute('role'), field.getAttribute('aria-label'),
      field.getAttribute('placeholder'), field.getAttribute('aria-labelledby')]));
  }
  function valueKey(field){
    var value = field instanceof HTMLInputElement ? field.value : field.getAttribute('aria-valuetext') ?? field.textContent;
    return hash(normalized(value));
  }
  function optionKey(option){
    return hash(option.getAttribute('data-value') || option.getAttribute('value') || normalized(option.textContent));
  }
  function applyKey(button, scope){
    if (!button?.matches('button[type="button"], [role="button"]:not(a):not(button):not(input)')
      || !visible(button) || button.closest(':disabled, [aria-disabled="true"], [inert]')) return null;
    var label = normalized(button.getAttribute('aria-label') || button.textContent);
    var linkedSearch = button.closest('[role="search"], search') && scope.id
      && (button.getAttribute('aria-controls') || '').split(/\s+/).includes(scope.id);
    return linkedSearch || /^(查询|搜索|筛选|应用筛选|search|filter|apply filters?)$/i.test(label)
      ? hash(JSON.stringify([button.localName, button.id, label])) : null;
  }
  function filterGroup(region, scope, button, fields){
    for (var group = button.parentElement; group && group !== region && !group.contains(scope); group = group.parentElement) {
      if (fields.every(function(field){ return group.contains(field); })) return group;
    }
    return null;
  }
  function rowKeys(scope){ return rows(scope).map(itemKey).join(','); }
  function observeClick(event){
    if (!recorder || !event.isTrusted || event.button !== 0 || !event.target?.closest) return;
    pendingChoice?.();
    pendingApply?.confirm();
    pendingApply?.stop();
    observePage(event.target);
    var option = event.target.closest(choiceSelector);
    if (option && inPopover(option) && !option.closest('a[href], [role="menuitem"], [aria-disabled="true"], [inert]')) {
      var popup = recorder.stepsFor(option).findLast(function(step){ return step.kind === 'popover' && step.contentKey; });
      var field = query(popup?.trigger);
      var key = customFieldKey(field);
      var region = field?.closest(regionSelector);
      if (!key || !region || (popup.triggerAction !== 'click' && popup.triggerAction !== 'focus')) return;
      var triggerAction = popup.triggerAction;
      var before = valueKey(field);
      var picked = optionKey(option);
      pendingChoice = confirmChoice;
      window.setTimeout(confirmChoice, 0);
      return;
    }
    function confirmChoice(){
      if (pendingChoice !== confirmChoice) return;
      pendingChoice = null;
      var after = valueKey(field);
      if (!field.isConnected || before === after) return;
      var fields = selectedChoices.get(region) || new Map();
      for (var known of fields.keys()) {
        if (!known.isConnected) fields.delete(known);
      }
      if (fields.size < 4 || fields.has(field)) {
        fields.set(field, { selector:popup.trigger, key:key, valueKey:after, optionKey:picked,
          popupKey:popup.contentKey, triggerAction:triggerAction });
        selectedChoices.set(region, fields);
      }
    }
    var action = event.target.closest('button[type="button"], [role="button"]');
    var region = action?.closest(regionSelector);
    var selected = selectedChoices.get(region);
    if (!selected?.size) return;
    var scopes = Array.from(region.querySelectorAll(tableSelector + ', [role="list"]')).filter(function(scope){
      return area(scope) === region && (scope.matches('[role="grid"], [role="treegrid"], [role="list"]')
        || scope.querySelector('tbody, [role="gridcell"]'));
    });
    if (scopes.length !== 1) return;
    var scope = scopes[0];
    var fields = Array.from(selected.keys()).filter(function(field){
      return field.isConnected && filterGroup(region, scope, action, [field]);
    });
    if (fields.length && /^(重置|清空筛选|reset|clear filters?)$/i.test(normalized(action.getAttribute('aria-label') || action.textContent))) {
      appliedChoices.delete(region);
      return;
    }
    var key = applyKey(action, scope);
    fields = fields.filter(function(field){ return valueKey(field) === selected.get(field).valueKey; });
    if (!key || !fields.length) return;
    var selector = path(scope);
    var actionSelector = path(action);
    if (!selector || !actionSelector) return;
    var listKey = scopeKey(scope);
    var beforeRows = rowKeys(scope);
    var snapshot = { action:{ selector:actionSelector, key:key }, choices:fields.map(function(field){ return selected.get(field); }) };
    var timer = window.setTimeout(stop, 1000);
    var observer = new MutationObserver(confirmApply);
    observer.observe(region, { subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['aria-busy', 'data-row-key', 'data-item-key', 'data-key', 'data-id'] });
    pendingApply = { stop:stop, confirm:confirmApply };
    function stop(){
      observer.disconnect();
      window.clearTimeout(timer);
      if (pendingApply?.stop === stop) pendingApply = null;
    }
    function confirmApply(){
      var current = query(selector);
      if (!action.isConnected || !current || area(current) !== region || scopeKey(current) !== listKey) { stop(); return; }
      var afterRows = rowKeys(current);
      if (busy(current) || afterRows === beforeRows) return;
      appliedChoices.set(region, { listKey:listKey, rows:afterRows, snapshot:snapshot });
      stop();
    }
  }
  function restoreAppliedFilters(snapshot, scope, state){
    if (!snapshot || !recorder || state.appliedFilters?.done) return false;
    var region = area(scope);
    var action = query(snapshot.action.selector);
    var controls = snapshot.choices.map(function(choice){ return query(choice.selector); });
    var replay = state.appliedFilters ||= { index:0 };
    function stop(){ replay.done = true; return false; }
    if (!region || applyKey(action, scope) !== snapshot.action.key || !region.contains(action)
      || controls.some(function(field, index){ return !region.contains(field) || customFieldKey(field) !== snapshot.choices[index].key; })
      || !filterGroup(region, scope, action, controls)) return stop();
    var applied = appliedChoices.get(region)?.snapshot;
    if (applied?.action.key === snapshot.action.key && applied.choices.length === snapshot.choices.length
      && snapshot.choices.every(function(choice, index){
        return valueKey(controls[index]) === choice.valueKey && applied.choices.some(function(known){
          return known.selector === choice.selector && known.valueKey === choice.valueKey;
        });
      })) return stop();
    while (replay.index < controls.length) {
      var field = controls[replay.index];
      var choice = snapshot.choices[replay.index];
      if (valueKey(field) === choice.valueKey) {
        replay.index++;
        replay.opening = null;
        continue;
      }
      if (!replay.opening) {
        replay.opening = { before:recorder.visibleLayers(), until:Date.now() + 650, chosen:false };
        click(field, choice.triggerAction);
      } else if (!replay.opening.chosen) {
        var popups = Array.from(recorder.visibleLayers()).filter(function(pair){
          return pair[1] === 'popover' && !replay.opening.before.has(pair[0])
            && recorder.matchesLayer(pair[0], { kind:'popover', contentKey:choice.popupKey });
        });
        var options = popups.length === 1 && Array.from(popups[0][0].querySelectorAll(choiceSelector)).filter(function(option){
          return visible(option) && optionKey(option) === choice.optionKey
            && !option.closest('a[href], [role="menuitem"], [aria-disabled="true"], [inert]');
        });
        if (options?.length === 1) {
          click(options[0]);
          replay.opening.chosen = true;
          replay.opening.until = Date.now() + 450;
        }
      }
      if (Date.now() >= replay.opening.until) return stop();
      return true;
    }
    click(action);
    replay.done = true;
    replay.waiting = true;
    return true;
  }
  function scrollerFor(scope, row){
    for (var el = row.parentElement; el && el !== document.body; el = el.parentElement) {
      var style = getComputedStyle(el);
      if ((/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight)
        || (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth)) return el;
      if (el === area(scope)) break;
    }
    return null;
  }
  function recordedPager(scope){
    pendingPage?.confirm();
    var region = area(scope);
    var pager = region && sharesCollectionControls(scope, region, rows(scope)) && pagerFor(region);
    var page = pager && observedPages.get(pager);
    var verified = verifiedPages.get(scope);
    if (verified && verified.pager === pager && verified.rows === pagerRows(scope)) page = verified.page;
    return page && pageItems(pager).some(function(item){ return item.page === page && item.active; })
      ? { selector:path(pager), page:page } : null;
  }
  function pagerItem(scope, saved){
    var pager = saved && query(saved.selector);
    var region = scope && area(scope);
    if (!pager || !region || document.querySelectorAll(saved.selector).length !== 1
      || pagerFor(region) !== pager || !sharesCollectionControls(scope, region, rows(scope))) return null;
    return pageItems(pager).find(function(item){ return item.page === saved.page; });
  }
  function pagerRows(scope){
    // Opening a HUI detail row inserts a sibling and can change the button text.
    if (!scope.matches('table.h-table__body')) return rowKeys(scope);
    return JSON.stringify(rows(scope).filter(function(row){
      return !row.querySelector(':scope > .h-table__expanded-cell');
    }).map(function(row){
      return [row.getAttribute('data-row-key'), Array.from(row.cells).filter(function(cell){
        return !cell.querySelector('.h-table__expand-icon, button, [role="button"]');
      }).map(function(cell){ return normalized(cell.textContent); })];
    }));
  }
  function confirmReplayedPager(scope, saved){
    if (!scope || !saved || !pagerItem(scope, saved)?.active) return;
    verifiedPages.set(scope, { pager:query(saved.selector), page:saved.page, rows:pagerRows(scope) });
  }
  function capture(el){
    var row = el.closest(rowSelector);
    var scope = row && owner(row);
    if (!scope || !dataRow(row) || inPopover(el)
      || (scope.matches(listSelector) && (scope.closest('nav, [role="navigation"], [role="menu"], [role="listbox"]')
        || pageItems(scope).filter(function(item){ return item.active; }).length))) return null;
    if (!normalized(row.textContent) && !row.matches('[data-row-key], [data-item-key], [data-key], [data-id], [id]')) return null;
    var rowPath = domPath(row);
    var elementPath = domPath(el);
    var selector = path(scope);
    if (!selector || !elementPath || !rowPath || !elementPath.startsWith(rowPath)) return null;
    var anchor = { selector:selector, scopeKey:scopeKey(scope), itemKey:itemKey(row), itemPath:elementPath.slice(rowPath.length) };
    var column = columns(scope, row).find(function(entry){ return entry.cell.contains(el); });
    if (column) anchor.columnKey = column.key;
    if (matchingRows(scope, anchor).length !== 1) anchor.ambiguous = true;
    var region = area(scope);
    var ownControls = region && sharesCollectionControls(scope, region, rows(scope));
    if (ownControls) {
      var pager = recordedPager(scope);
      if (pager) anchor.pager = pager;
      pendingApply?.confirm();
      var applied = appliedChoices.get(region);
      if (applied?.listKey === anchor.scopeKey && (rowKeys(scope) === applied.rows || applied.snapshot.choices.every(function(choice){
        var field = query(choice.selector);
        return field && customFieldKey(field) === choice.key && valueKey(field) === choice.valueKey;
      }))) anchor.appliedFilters = applied.snapshot;
    }
    var scroller = scrollerFor(scope, row);
    if (scroller) anchor.scroll = { selector:scroller === document.documentElement ? 'html' : path(scroller),
      top:scroller.scrollTop, left:scroller.scrollLeft };
    return anchor;
  }
  function busy(scope){ return Boolean(scope.closest('[aria-busy="true"]') || scope.querySelector('[aria-busy="true"]')); }
  function recover(anchor, page, state, targetPresent){
    var scope = findScope(anchor, page);
    if (!scope || busy(scope)) return false;
    if (anchor.ambiguous) return true;
    var rendered = rows(scope);
    var matching = rendered.filter(function(row){ return itemKey(row) === anchor.itemKey; });
    if (matching.length > 1) return true;
    // A view may render the right record before its transition makes it visible.
    // Leave it on this page while the bridge waits for the target to appear.
    if (matching.length === 1 && !anchor.appliedFilters) return false;
    var current = rendered.map(itemKey).join(',');
    if (state.wait && state.wait.rows === current && Date.now() < state.wait.until) return false;
    var region = area(scope);
    if (state.appliedFilters?.waiting) {
      state.appliedFilters.waiting = false;
      if (state.wait?.rows !== current) appliedChoices.set(region, { listKey:anchor.scopeKey, rows:current, snapshot:anchor.appliedFilters });
    }
    if (restoreAppliedFilters(anchor.appliedFilters, scope, state)) {
      if (state.appliedFilters.waiting) state.wait = { rows:current, until:Date.now() + 500 };
      return false;
    }
    if (targetPresent || matching.length === 1) return false;
    var scroller = query(anchor.scroll?.selector);
    if (scroller && (scroller.contains(scope) || scope.contains(scroller))) {
      if (!state.scroll) {
        state.scroll = true;
        var moved = scroller.scrollTop !== anchor.scroll.top || scroller.scrollLeft !== anchor.scroll.left;
        scroller.scrollTop = anchor.scroll.top;
        scroller.scrollLeft = anchor.scroll.left;
        if (moved) {
          state.wait = { rows:current, until:Date.now() + 120 };
          return false;
        }
      }
    }
    if (anchor.pager && !state.pager) {
      state.pager = true;
      var pageControl = pagerItem(scope, anchor.pager);
      if (pageControl && !pageControl.active && !pageControl.disabled && visible(pageControl.control)) {
        click(pageControl.control);
        state.wait = { rows:current, until:Date.now() + 500 };
        return false;
      }
    }
    return rendered.length > 0;
  }
  return { capture:capture, target:target, recover:recover, observeClick:observeClick,
    recordedPager:recordedPager, pagerItem:pagerItem, confirmReplayedPager:confirmReplayedPager };
}`;
