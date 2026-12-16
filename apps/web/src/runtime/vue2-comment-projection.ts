import { isLocalVue2Script, localVue2Module } from '@open-design/contracts/runtime/preview-guards';
import { COMMENT_MARKER_PROJECTION } from '@open-design/preview-comments/selection';

const directive = 'v-od-preview-comment-anchor';

function bindCommentTargets(root: Element | DocumentFragment, fixed = ''): void {
  for (const element of Array.from(root.children)) {
    if (element.hasAttribute('v-pre')) continue;
    let side = fixed;
    const bound = element.getAttribute(':fixed') ?? element.getAttribute('v-bind:fixed');
    if (bound !== null || element.hasAttribute('fixed')) {
      side = bound ?? JSON.stringify(element.getAttribute('fixed') || 'left');
    }
    const bindsColumn = ['data-comment-col-key', ':data-comment-col-key', 'v-bind:data-comment-col-key']
      .some((attribute) => element.hasAttribute(attribute));
    const authored = ['data-comment-anchor', ':data-comment-anchor', 'v-bind:data-comment-anchor', directive]
      .some((attribute) => element.hasAttribute(attribute));
    if (!authored && (element.hasAttribute('data-comment-project-anchor') || bindsColumn)) {
      element.setAttribute(directive, side);
    }
    if (element.localName === 'template') bindCommentTargets((element as HTMLTemplateElement).content, side);
    else bindCommentTargets(element, side);
  }
}

export function bindVue2PreviewComments(doc: Document): void {
  const scripts = Array.from(doc.scripts);
  const firstModule = scripts.findIndex((script) => script.type === 'module');
  const importMap = firstModule > 0
    ? scripts.slice(0, firstModule).find((script) => script.type === 'importmap' && localVue2Module(script.textContent ?? ''))
    : undefined;
  const classic = !importMap && scripts.find((script) => {
    if (script.type && script.type !== 'text/javascript' && script.type !== 'application/javascript') return false;
    const src = script.getAttribute('src');
    return src ? !script.hasAttribute('async') && isLocalVue2Script(src) : /\/\*!\s*Vue\.js v2\./.test(script.textContent ?? '');
  });
  // A locally bundled runtime can have any filename. For explicitly bound
  // templates check the API after each script until Vue 2 is available.
  const template = !classic && !importMap && doc.body.innerHTML;
  const bundled = template && scripts.find(script => (!script.type || script.type === 'text/javascript' || script.type === 'application/javascript')
    && isLocalVue2Script(script.getAttribute('src') ?? '', template));
  if (!importMap && !classic && !bundled) return;

  bindCommentTargets(doc.body);
  const bridge = doc.createElement('script');
  bridge.setAttribute('data-od-vue-comment-projection', '');
  if (importMap) bridge.type = 'module';
  bridge.textContent = `${importMap ? 'import Vue from "vue";' : ''}
    (function() {
      function install(Vue) {
        if (typeof Vue?.directive !== 'function' || !/^2\\./.test(Vue.version)) return;
        document.documentElement.setAttribute('data-od-preview-vue-version', Vue.version);
        const { commentRowRegion, projectStablePreviewCommentMarkers } = ${COMMENT_MARKER_PROJECTION};
        let queued = false;
        function project(element, binding, vnode) {
          const candidate = 'data-comment-project-anchor';
          // An authored directive can intentionally suppress a marker.
          if (vnode?.data?.directives?.some(({ name }) =>
            name !== 'od-preview-comment-anchor' && name !== 'show' && name !== 'model')) return;
          if (element.hasAttribute('data-comment-anchor') && !element.hasAttribute(candidate)) return;
          const copy = commentRowRegion(element);
          const fixed = binding.value === true || binding.value === 'left' ? 'left'
            : binding.value === 'right' ? 'right' : 'main';
          element.toggleAttribute(candidate, fixed === copy);
          if (fixed !== copy) element.removeAttribute('data-comment-anchor');
          if (queued) return;
          queued = true;
          // Vue patches ancestor bindings and attaches scoped slots in the same flush.
          queueMicrotask(function() {
            queued = false;
            projectStablePreviewCommentMarkers(document);
          });
        }
        Vue.directive('od-preview-comment-anchor', { inserted: project, componentUpdated: project });
        return true;
      }
      ${importMap ? 'install(Vue);' : bundled
        ? `function probe(event) {
          if ((!event || event.target?.localName === 'script') && install(window.Vue)) document.removeEventListener('load', probe, true);
        }
        document.addEventListener('load', probe, true);
        probe();`
        : classic && classic.hasAttribute('defer') && classic.hasAttribute('src')
        ? 'document.currentScript.previousElementSibling.addEventListener("load", function() { install(window.Vue); }, { once: true });'
        : 'install(window.Vue);'}
    })();`;
  if (importMap) scripts[firstModule]!.before(bridge);
  else if (classic) classic.after(bridge);
  else if (bundled) bundled.after(bridge);
}
