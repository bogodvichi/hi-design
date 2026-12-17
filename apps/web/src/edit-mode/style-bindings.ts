// Embedded in the srcDoc bridge. getComputedStyle resolves var() too early.
// Mirror declarations as numeric references so the browser handles selector
// specificity, cascade layers, conditional rules and !important. The temporary
// sheet never sets a visible property or writes to the artifact's own rules.
export const styleBindingsScript = String.raw`
  var bindingPrefix = '--od-binding-' + Math.random().toString(36).slice(2) + '-';
  var inheritedFields = new Set(['color','fontFamily','fontSize','fontWeight','letterSpacing','lineHeight','textAlign']);
  var cssNames = Object.fromEntries(styleProps.map(function(key){
    return [key, key.replace(/[A-Z]/g, function(c){return '-' + c.toLowerCase();})];
  }));
  function fieldDeclaration(style, key) {
    var name = cssNames[key];
    var value = style.getPropertyValue(name);
    // Chromium leaves longhands empty when a shorthand still contains var().
    if (!value) {
      var side = /^(padding|margin)(Top|Right|Bottom|Left)$/.exec(key);
      if (side) {
        name = side[1];
        var parts = style.getPropertyValue(name).match(/var\([^()]*\)|[^\s]+/g);
        if (parts && parts.length <= 4) {
          var index = ['Top','Right','Bottom','Left'].indexOf(side[2]);
          value = parts[index] || (index === 3 && parts[1]) || parts[0];
        }
      } else if (key === 'backgroundColor' || key === 'backgroundImage') {
        name = 'background';
        value = style.getPropertyValue(name);
      } else if (key === 'borderTopWidth') {
        name = 'border-width';
        value = style.getPropertyValue(name);
      }
    }
    if (!value) return null;
    value = value.trim();
    // Retain the winning authored image, including var() inside individual
    // color stops. The computed gradient has already lost those references.
    var image = key === 'backgroundImage' && /^(?:linear|radial)-gradient\(/i.test(value);
    return { value: value, important: style.getPropertyPriority(name) === 'important',
      binding: image || /^var\(\s*--[\w\u0080-\uFFFF-]+\s*(?:,[\s\S]*)?\)$/.test(value) ? value : '' };
  }
  function withStyleBindings(read) {
    if (!document.adoptedStyleSheets || !window.CSSStyleSheet) return read();
    var declarations = [], fields = new Set(), prefix = bindingPrefix;
    var original = Array.from(document.adoptedStyleSheets);
    var probe;
    try {
      var body = mirrorStylesheets(original, function(style) {
        var result = '';
        for (var key of styleProps) {
          var entry = fieldDeclaration(style, key);
          if (!entry) continue;
          if (entry.binding) fields.add(key);
          result += prefix + key + ':' + declarations.push(entry) + (entry.important ? '!important;' : ';');
        }
        return result;
      });
      if (fields.size) {
        var definitions = Array.from(fields, function(key){
          return '@property ' + prefix + key + '{syntax:"*";inherits:false;initial-value:0;}';
        }).join('');
        probe = new CSSStyleSheet();
        probe.replaceSync(definitions + body);
        document.adoptedStyleSheets = original.concat(probe);
      }
    } catch (_) { return read(); }
    function resolve(el, computed, key) {
      var inline = fieldDeclaration(el.style, key);
      var index = Number(computed.getPropertyValue(prefix + key));
      var rule = declarations[index - 1];
      var winner = inline && (!rule?.important || inline.important) ? inline : rule;
      if (winner && winner.value !== 'inherit' && winner.value !== 'unset') return winner.binding;
      if (!el.parentElement || (!inheritedFields.has(key) && winner?.value !== 'inherit')) return '';
      var parent = getComputedStyle(el.parentElement);
      if (!winner && computed[key] !== parent[key]) return '';
      return resolve(el.parentElement, parent, key);
    }
    try {
      return read(function(el, computed, styles) {
        for (var key of fields) {
          var binding = resolve(el, computed, key);
          if (binding) styles[key] = binding;
        }
      });
    } finally {
      if (probe) document.adoptedStyleSheets = original;
    }
  }
  function selectionTarget(el) {
    return withStyleBindings(function(bindings){ return targetFrom(el, true, bindings); });
  }
`;
