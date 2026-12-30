// Compiled bundles often resolve assets against location.href explicitly.
// A <base> alone only fixes implicit document-relative requests. Preserve
// native URL parsing (including #fragments) whenever the shell URL works.
export const srcdocUrlShim = `<script data-od-srcdoc-url>(function(){
  if (location.protocol !== 'blob:' && !(location.protocol === 'about:' && location.pathname === 'srcdoc')) return;
  var NativeURL = window.URL;
  var installed = Symbol.for('open-design.srcdoc-url');
  if (NativeURL[installed] || typeof NativeURL.canParse !== 'function') return;
  function resolve(args) {
    var base = args[1];
    if (typeof args[0] !== 'string' || (base !== location.href && base !== location)) return args;
    if (NativeURL.canParse(args[0], base)) return args;
    var href = document.baseURI;
    if (href && NativeURL.canParse('.', href)) args[1] = href;
    return args;
  }
  var statics = new Map();
  ['canParse', 'parse'].forEach(function(name) {
    var method = NativeURL[name];
    if (typeof method === 'function') statics.set(name, new Proxy(method, {
      apply: function(fn, receiver, args) { return Reflect.apply(fn, receiver, resolve(args)); }
    }));
  });
  window.URL = new Proxy(NativeURL, {
    construct: function(target, args, ctor) { return Reflect.construct(target, resolve(args), ctor); },
    get: function(target, key, receiver) {
      if (key === installed) return true;
      return statics.get(key) || Reflect.get(target, key, receiver);
    }
  });
})();</script>`;
