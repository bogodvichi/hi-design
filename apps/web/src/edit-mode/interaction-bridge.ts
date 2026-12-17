import { INTERACTION_STATES } from './types';

// These selector substitutions exist only in the running preview's CSSOM.
// Keep the original specificity and leave other elements' native states live.
export const interactionBridgeScript = String.raw`
  var interactionStates = ${JSON.stringify(INTERACTION_STATES)};
  var stateToken = /:(focus-visible|focus-within|hover|active|focus|disabled)(?![\w-])/g;
  var currentInteraction = null, stateScopes = new WeakMap();
  function restoreInteraction() {
    if (!currentInteraction) return;
    currentInteraction.el.removeAttribute('data-od-edit-state');
    for (var pair of currentInteraction.rules) pair[0].selectorText = pair[1];
    currentInteraction = null;
  }
  function forceState(selector) {
    return selector.replace(stateToken, function(token, name) {
      var forced = '[data-od-edit-state="' + name + '"]';
      if (name === 'focus' || name === 'focus-within') forced += ',[data-od-edit-state="focus-visible"]';
      if (name === 'focus-within') forced += ',[data-od-edit-state="focus"]';
      return ':is(' + token + ':where(:not([data-od-edit-state])),' + forced + ')';
    });
  }
  function inspectInteraction(el, id, requested, editing) {
    restoreInteraction();
    if (!enabled || !el || typeof id !== 'string' || (!nestedEditFrame && id.startsWith('runtime:')) || !el.matches(discoverySelector)) return;
    var states = new Set(), rules = [], exclusions = {};
    el.setAttribute('data-od-edit-state','normal');
    function visit(sheet) {
      if (sheet.disabled || sheet.ownerNode?.matches(hostNodeSelector)) return;
      if (sheet.media?.mediaText && !matchMedia(sheet.media.mediaText).matches) return;
      var list;
      try { list = sheet.cssRules; } catch (_) { return; }
      for (var rule of list || []) {
        if (rule.type === 3 && rule.styleSheet) { visit(rule.styleSheet); continue; }
        if (rule.type === 12 && !CSS.supports(rule.conditionText)) continue;
        if (rule.cssRules?.length) visit(rule);
        var selector = rule.selectorText;
        if (!selector || !selector.includes(':')) continue;
        var own = rule.parentStyleSheet?.ownerNode?.hasAttribute('data-od-state-styles');
        var matches = false;
        for (var part of selector.split(/,(?![^()]*\))/)) {
          var names = [];
          // In .button:hover:not(:disabled), disabled is a guard, not a
          // second state that must also be active to discover the hover rule.
          var candidate = part.replace(/:not\(\s*:(?:hover|active|focus|focus-visible|focus-within|disabled)\s*\)/g, '')
            .replace(stateToken, function(token, name) {
              names.push(name);
              return '[data-od-edit-state]';
            });
          if (!names.length) continue;
          try { if (!el.matches(candidate) && !(own && el.matches(forceState(part)))) continue; } catch (_) { continue; }
          matches = true;
          if (own && part.includes(':not(')) continue;
          for (var name of names) {
            states.add(name);
            for (var key of styleProps) {
              if (fieldDeclaration(rule.style, key)) (exclusions[key] ||= []).push(name);
            }
          }
        }
        if (matches) {
          rules.push([rule, selector]);
          rule.selectorText = forceState(selector);
        }
      }
    }
    for (var sheet of Array.from(document.styleSheets).concat(Array.from(document.adoptedStyleSheets || []))) visit(sheet);
    currentInteraction = { el:el, rules:rules };
    if (!states.size) {
      restoreInteraction();
      window.parent.postMessage({ type:'od-edit-interaction', id:id, states:[] }, '*');
      return;
    }
    var state = states.has(requested) ? requested : 'normal';
    var scope = el.getAttribute('data-od-state-key') || stateScopes.get(el) || 's' + Math.random().toString(36).slice(2);
    stateScopes.set(el, scope);
    el.setAttribute('data-od-edit-state', state);
    // A live preview must not replace text the user is still typing.
    if (editing) { renderSelectedChromeForCurrent(); return; }
    var styles = withStyleBindings(function(bindings){ return stylesFor(el, bindings); });
    window.parent.postMessage({ type:'od-edit-interaction', id:id, states:interactionStates.filter(function(s){return states.has(s);}),
      interaction:{ state:state, scope:scope, exclusions:exclusions }, styles:styles }, '*');
    postVariables(el, id);
    renderSelectedChromeForCurrent();
  }
  function previewInteraction(el, data) {
    if (!el || !data.rules || stateScopes.get(el) !== data.scope) return;
    var state = el.getAttribute('data-od-edit-state') || 'normal';
    restoreInteraction();
    if (nestedEditFrame) {
      nestedScopes[data.id.slice(8)] = data.scope;
      refreshNestedOverrides();
    } else el.setAttribute('data-od-state-key', data.scope);
    var sheet = document.querySelector('style[data-od-state-styles]');
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.setAttribute('data-od-state-styles','');
      document.head.appendChild(sheet);
    }
    var keep = sheet.textContent.split('\n').filter(function(line){
      return !Object.keys(data.rules).some(function(marker){return line.startsWith(marker);});
    });
    sheet.textContent = keep.concat(Object.values(data.rules)).filter(Boolean).join('\n');
    if (selectedTargetId === data.id) inspectInteraction(el, data.id, state, true);
  }
`;
