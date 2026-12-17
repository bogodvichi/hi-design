import { MAX_GRADIENT_LENGTH } from './variables';

// The preview lives in an opaque iframe. A temporary mirror of
// the declarations lets the browser decide cascade order (including imports,
// layers, media, specificity and inheritance) without changing the variable.
export const variableOriginsScript = String.raw`
  var variableObserver, variableFrame = false;
  function stylesheetPath(sheet) {
    // Asset materialization turns a linked stylesheet into a <style>.
    // Its declarations still belong to the CSS file, not the HTML.
    var href = sheet.href || sheet.ownerNode?.getAttribute('data-od-inline-asset');
    if (!href) return sheet.ownerNode?.tagName === 'STYLE' ? '' : null;
    try {
      var url = new URL(href, document.baseURI);
      var base = new URL(document.baseURI);
      var project = base.pathname.match(/^\/api\/projects\/[^/]+\//)?.[0];
      if (project && url.origin === base.origin && url.pathname.startsWith(project)) {
        var file = url.pathname.slice(project.length).match(/^(?:raw|preview\/[^/]+)\/(.+)$/)?.[1];
        if (file) return decodeURIComponent(file);
      }
    } catch (_) {}
    return null;
  }
  // Chromium can expose the parent sheet but deny cssRules on its @imports.
  // Reopen only project CSS with the same anonymous CORS policy as srcDoc's
  // links. The non-matching media keeps these copies out of the page cascade.
  var readableImports = new Map();
  function requestImportedRules(href) {
    if (!href || !enabled || readableImports.has(href) || readableImports.size >= 64) return;
    var path = stylesheetPath({ href:href });
    if (!path || !/\.css$/i.test(path)) return;
    readableImports.set(href, null);
    queueMicrotask(function() {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.media = 'not all';
      link.crossOrigin = 'anonymous';
      link.setAttribute('data-od-edit-bridge', '');
      link.href = href;
      link.onload = function() {
        var sheet = link.sheet;
        link.remove();
        if (!sheet) return;
        try { if (sheet.cssRules) readableImports.set(href, sheet); } catch (_) { return; }
        refreshVariables();
      };
      link.onerror = function(){ link.remove(); };
      document.head?.appendChild(link);
    });
  }
  // Both the field inspector and variable editor must see the same rule order.
  function mirrorStylesheets(original, declarations, sheets) {
    var stack = new Set();
    function inspect(sheet, href) {
      if (sheet?.disabled || sheet?.ownerNode?.matches(hostNodeSelector)) return '';
      var file = stylesheetPath(sheet || { href:href });
      if (file) sheets?.add(file);
      var rules;
      try { rules = sheet?.cssRules; } catch (_) {}
      if (!rules) {
        requestImportedRules(href);
        rules = readableImports.get(href)?.cssRules;
      }
      if (!rules || stack.has(rules)) return '';
      stack.add(rules);
      var body = walk(rules, file, '', href || document.baseURI);
      stack.delete(rules);
      var media = sheet?.media?.mediaText;
      return media && body ? '@media ' + media + '{' + body + '}' : body;
    }
    function walk(rules, file, parent, base) {
      var result = '';
      for (var rule of rules) {
        if (rule.type === 3) {
          var href;
          try { href = new URL(rule.href, base).href; } catch (_) { continue; }
          var imported = inspect(rule.styleSheet, href);
          if (!imported) continue;
          if (rule.supportsText && !CSS.supports('(' + rule.supportsText + ')')) continue;
          if (!rule.styleSheet && rule.media?.mediaText) imported = '@media ' + rule.media.mediaText + '{' + imported + '}';
          if (rule.layerName != null) imported = '@layer ' + rule.layerName + '{' + imported + '}';
          result += imported;
          continue;
        }
        if (!rule.selectorText && !rule.cssRules?.length) {
          if (/^@layer\s/.test(rule.cssText)) result += rule.cssText;
          continue;
        }
        var selector = rule.selectorText || rule.cssText.split('{', 1)[0].trim();
        var scope = parent ? parent + ' · ' + selector : selector;
        var body = rule.selectorText && rule.style ? declarations(rule.style, file, scope) : '';
        if (rule.cssRules?.length) body += walk(rule.cssRules, file, scope, base);
        if (body) result += selector + '{' + body + '}';
      }
      return result;
    }
    return Array.from(document.styleSheets).concat(original).map(function(sheet) {
      return inspect(sheet, sheet.href);
    }).join('\n');
  }
  function variableOrigins(el, values) {
    var sheets = new Set(), counts = new Map();
    var entries = [], origins = {};
    var prefix = bindingPrefix + 'source-';
    var original = Array.from(document.adoptedStyleSheets || []);
    var body = mirrorStylesheets(original, function(style, file, scope) {
      var body = '';
      for (var i = 0; i < style.length; i++) {
        var name = style[i];
        if (!name || !Object.hasOwn(values, name)) continue;
        var value = style.getPropertyValue(name).trim();
        var key = JSON.stringify([file, scope, name]);
        var index = counts.get(key) || 0;
        counts.set(key, index + 1);
        var important = style.getPropertyPriority(name) === 'important';
        var token = entries.push({ file:file, scope:scope, value:value, index:index, key:key, important:important });
        body += prefix + name.slice(2) + ':' + token + ' ' + value + (important ? '!important;' : ';');
      }
      return body;
    }, sheets);
    var probe;
    try {
      if (body && document.adoptedStyleSheets) {
        probe = new CSSStyleSheet();
        probe.replaceSync(body);
        document.adoptedStyleSheets = original.concat(probe);
      }
      var computed = getComputedStyle(el);
      for (var name of Object.keys(values)) {
        var marker = computed.getPropertyValue(prefix + name.slice(2)).trim();
        var split = marker.indexOf(' ');
        var entry = entries[Number(marker.slice(0, split)) - 1];
        if (!entry || split < 0) continue;
        if (entry.file === null) origins[name] = 'runtime';
        else if (marker.slice(split + 1).trim() !== values[name]) origins[name] = 'mismatch';
        else origins[name] = { file:entry.file, scope:entry.scope, value:entry.value,
          index:entry.index, count:counts.get(entry.key) };
      }
      for (var node = el; node; node = node.parentElement) {
        for (var i = 0; i < (node.style?.length || 0); i++) {
          var name = node.style[i];
          if (!Object.hasOwn(values, name)) continue;
          var prop = prefix + name.slice(2);
          var marker = computed.getPropertyValue(prop);
          if (marker !== getComputedStyle(node).getPropertyValue(prop)) continue;
          var winner = entries[parseInt(marker, 10) - 1];
          if (winner?.important && !node.style.getPropertyPriority(name)
            && (!node.parentElement || marker !== getComputedStyle(node.parentElement).getPropertyValue(prop))) continue;
          origins[name] = 'runtime';
        }
      }
    } finally {
      if (probe) document.adoptedStyleSheets = original;
    }
    return { sheets:Array.from(sheets), origins:origins };
  }
  function postVariables(el, id, refreshStyles) {
    var computed = window.getComputedStyle(el);
    var values = {};
    for (var i = 0; i < computed.length; i++) {
      var key = computed.item(i);
      if (!key.startsWith('--') || key.startsWith(bindingPrefix)) continue;
      var value = computed.getPropertyValue(key).trim();
      if (value && (value.length <= 256 || (value.length <= ${MAX_GRADIENT_LENGTH}
        && /^(?:linear|radial)-gradient\(/i.test(value)))) values[key] = value;
    }
    var detail;
    try { detail = variableOrigins(el, values); } catch (_) { detail = { origins:{}, sheets:[] }; }
    window.parent.postMessage({ type:'od-edit-variables', id:id, values:values,
      styles:refreshStyles ? withStyleBindings(function(bindings){ return stylesFor(el, bindings); }) : undefined,
      origins:detail.origins, sheets:detail.sheets }, '*');
  }
  function refreshVariables() {
    if (!enabled || !selectedTargetId || variableFrame) return;
    variableFrame = true;
    scheduleGuideFrame(function() {
      variableFrame = false;
      var el = enabled && findById(selectedTargetId);
      if (el) postVariables(el, selectedTargetId, true);
    });
  }
  function watchVariables(el) {
    variableObserver?.disconnect();
    if (!el || !window.MutationObserver) return;
    variableObserver ||= new MutationObserver(function(records) {
      if (records.some(function(change) {
        return !change.attributeName?.startsWith('data-od-') && !change.target.closest?.(hostNodeSelector);
      })) refreshVariables();
    });
    for (var node = el; node; node = node.parentElement) variableObserver.observe(node, { attributes:true });
    if (document.head) variableObserver.observe(document.head, {
      subtree:true, attributes:true, childList:true, characterData:true
    });
  }
  document.addEventListener('load', function(ev) {
    if (ev.target?.tagName === 'LINK') refreshVariables();
  }, true);
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', refreshVariables);
`;
