// Injected into the same sandbox as the selection bridge. Framework instances
// stay here. Only serializable identities and display steps leave the preview.
export const HUI_ADAPTERS = String.raw`
  var hui = (function(){
    var tooltip = '.el-tooltip__popper';
    var popoverPanels = '.el-popover, .h-popover';
    // Compatibility hints narrow DOM searches. Vue ownership and the
    // rendered result are verified separately before replay.
    var selectors = {
      triggerRoots:'.h-select, .h-tooltip__trigger',
      fieldRoot:'.h-select',
      attachedPanels:'.h-popover, .h-select__popper',
      valueOptions:'.h-select-dropdown__item, .h-select__popper [role="option"]',
      bodyRows:'.el-table__body-wrapper tbody > tr, .h-table__body tbody > tr',
      pager:'.el-pagination, .h-pagination',
      overlay:'.h-overlay-dialog[role="dialog"]',
      backdrop:'.v-modal',
      notifications:'.h-message, .el-message',
      notificationBody:'.el-message__group, .el-message__content, .h-message__content',
      picker:'.el-cascader',
      pickerMenu:'.el-cascader__dropdown',
      navigation:'.el-menu',
      title:'.el-dialog__title',
      formGroup:'.el-form-item, .h-form-item, .h-page-search-item',
      formError:'.el-form-item__error, .h-form-item__error',
      popupOwners:'.el-select, .el-date-editor, .el-cascader, .el-dropdown',
      choice:'.el-select-dropdown__item',
      tables:'.el-table, .h-table',
      disabled:'.is-disabled, [aria-disabled="true"], :disabled',
      fields:'.h-select, .el-select, .el-date-editor',
      selects:'.el-select, .h-select',
      selectMenus:'.el-select-dropdown, .h-select__popper',
      menus:'.el-date-picker.el-picker-panel, .el-dropdown-menu, .el-cascader__dropdown, .el-submenu > .el-menu',
      tooltip, popoverPanels,
      popovers:popoverPanels + ', ' + tooltip,
      hovers:'.el-submenu__title, .el-dropdown-link, .el-tooltip, .el-popover__reference',
      options:'.el-select-dropdown__item, .el-dropdown-menu__item',
      dialogs:'.el-dialog__wrapper, .el-message-box__wrapper',
    };

    // Production Vue 3 omits __vueParentComponent. Follow the mounted tree
    // (including Teleport children) and only retain live component/element pairs.
    var vue3Instances = new WeakMap();
    function popupBinding(vm, node){
      return vm.exposed?.triggerRef?.value === node || vm.exposed?.contentRef?.value === node;
    }
    function optionBinding(vm, node){
      return vm.vnode?.el === node && vm.props && 'value' in vm.props;
    }
    var mountedRoots = new Set();
    function vue3Instance(node, accepts){
      if (!node) return null;
      function matches(vm){
        return vm && !vm.isUnmounted && accepts(vm, node);
      }
      var cached = vue3Instances.get(node);
      if (matches(cached)) return cached;
      var instance = findVue3Node(node, function(vnode){ return matches(vnode.component); })?.component;
      if (instance) vue3Instances.set(node, instance);
      return instance || null;
    }
    function findVue3Node(node, matches){
      var stack = [];
      for (var ancestor = node; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor._vnode) { mountedRoots.add(ancestor); stack.push(ancestor._vnode); }
      }
      // A teleported subtree can be outside its application root.
      if (!stack.length) {
        for (var app of mountedRoots) if (!app.isConnected || !app._vnode) mountedRoots.delete(app);
        for (var app of document.querySelectorAll('[data-v-app]')) if (app._vnode) mountedRoots.add(app);
        if (!mountedRoots.size && node.matches('[role="dialog"], [role="alertdialog"]')) {
          for (var app of document.body.querySelectorAll('*')) if (app._vnode) mountedRoots.add(app);
        }
        for (var app of mountedRoots) stack.push(app._vnode);
      }
      var seen = new Set();
      while (stack.length) {
        var vnode = stack.pop();
        if (!vnode || typeof vnode !== 'object' || seen.has(vnode)) continue;
        seen.add(vnode);
        var vm = vnode.component;
        // Index sibling options on the same pass to avoid a tree walk for every item.
        if (vm?.vnode?.el && !vm.isUnmounted && optionBinding(vm, vm.vnode.el)) vue3Instances.set(vm.vnode.el, vm);
        if (matches(vnode)) return vnode;
        if (vm && !vm.isUnmounted) stack.push(vm.subTree);
        else if (Array.isArray(vnode.children)) {
          for (var child of vnode.children) stack.push(child);
        }
      }
      return null;
    }
    var confirmedOpen = new WeakSet();
    function popupExpanded(popup, hint){
      if (!popup?.isConnected) return hint;
      if (!displayPopupVisible(popup)) { confirmedOpen.delete(popup); return false; }
      // During leave, HUI can keep the last frame mounted. An unchanged
      // false hint on a visibly open layer is not a close transition.
      if (hint === true) confirmedOpen.add(popup);
      return hint !== false || !confirmedOpen.has(popup);
    }
    function vue2Control(control){
      var vm = control?.__vue__;
      if (!vm || vm.$el !== control) return null;
      var picker = vm.picker ? vm : vm.$parent;
      if (picker?.$el === control && picker.picker?.$el && typeof picker.pickerVisible === 'boolean') {
        return { kind:'date', popup:picker.picker?.$el, calendar:picker.picker, expanded:picker.pickerVisible,
          setOpen:function(open){ picker.pickerVisible = open; } };
      }
      var popup = vm.$refs?.popper?.$el || vm.popperElm || vm.$refs?.dropdown?.$el;
      if (typeof vm.toggleMenu !== 'function' || !popup && !control.matches(selectors.selects)) return popup ? { popup:popup } : null;
      var expanded = popupExpanded(popup, vm.visible);
      return { kind:'select', popup:popup, expanded:expanded, setOpen:function(open){
        if (open && !expanded) vm.toggleMenu();
        if (!open && expanded) vm.hiddenMenu?.();
      } };
    }
    var boundFields = new WeakMap();
    function fieldFor(target){
      for (var node = target; node && node !== document.body; node = node.parentElement) {
        if (node.__vue__ && vue2Control(node)?.setOpen) return node;
        if (boundFields.has(node) && vue3Control(node)?.setOpen) return node;
      }
      if (!target?.closest || target.closest('a, button, [role="option"], [contenteditable]')) return null;
      var binding = vue3Instance(target, function(vm){
        return vm.exposed?.triggerRef?.value?.contains?.(target)
          && vm.exposed?.contentRef?.value?.querySelector?.('[role="option"]');
      });
      for (var owner = binding?.parent; owner; owner = owner.parent) {
        var field = owner.vnode?.el;
        if (!field?.contains?.(target) || field.contains(binding.exposed.contentRef.value)) continue;
        boundFields.set(field, binding);
        return field;
      }
      return null;
    }
    function vue3Control(control){
      if (!control) return null;
      var select = boundFields.has(control) || control.matches(selectors.fieldRoot + ', [role="combobox"]');
      var triggerOnly = !select && control.matches(selectors.triggerRoots + ', :is(th, [role="columnheader"]) button');
      if (!select && !triggerOnly && !control.matches('[aria-label], [id]')) return null;
      var popper = vue3Instance(control, function(vm){
        var trigger = vm.exposed?.triggerRef?.value;
        if (!trigger || triggerOnly) return trigger === control;
        if (!select && !vm.exposed.contentRef?.value?.querySelector?.('[role="option"]')) return false;
        if (!control.contains(trigger)) return false;
        for (var owner = vm.parent; owner; owner = owner.parent) {
          if (owner.vnode?.el === control) return true;
        }
        return false;
      });
      if (!popper) return null;
      var trigger = popper.exposed.triggerRef.value;
      var popup = popper.exposed.contentRef?.value;
      if (!triggerOnly) {
        var expanded = popupExpanded(popup, popper.parent?.props?.visible);
        return { kind:'select', popup:popup, expanded:expanded, setOpen:function(open){
          if (open !== expanded && !control.matches(selectors.disabled)
            && !trigger.closest('[inert], :disabled, [aria-disabled="true"]')
            && commentElementRendered(trigger)) trigger.click();
        } };
      }
      if (popup?.isConnected && popup.matches(selectors.popovers + ', [role="tooltip"]')) {
        var owner = popper.parent;
        while (owner && !owner.props?.trigger) owner = owner.parent;
        return { popup:popup, toggle:owner?.props?.trigger === 'click' };
      }
      return null;
    }
    function control(node){
      var binding = vue2Control(node) || vue3Control(node);
      if (binding || !node?.onclick || node.closest('form,a,button,[role="option"]')) return binding;
      // Some fields expose only the popup reference. Keep the exact clicked
      // element as the trigger, without searching for a clickable descendant.
      for (var owner = node.parentElement; owner; owner = owner.parentElement) {
        var field = vue2Control(owner);
        if (!field) continue;
        if (!field.setOpen && field.popup?.querySelector?.('[role="option"]') && !field.popup.contains(node))
          return { popup:field.popup, directTrigger:true };
        break;
      }
      return null;
    }
    function triggerFor(popup){
      if (!popup.matches(selectors.attachedPanels + ', [role="listbox"], [role="tooltip"]')) return null;
      var trigger = vue3Instance(popup, popupBinding)?.exposed?.triggerRef?.value;
      var field = trigger?.closest?.(selectors.fieldRoot + ', [role="combobox"]') || trigger;
      return field?.isConnected && control(field)?.popup === popup ? field : null;
    }
    function optionValue(option){
      var vm = option.__vue__;
      if (vm && (!vm.$el || vm.$el === option) && 'value' in vm) return vm.value;
      var vue3 = option.__vueParentComponent;
      if (vue3 && optionBinding(vue3, option)) return vue3.props?.value;
      if (option.matches(selectors.valueOptions + ', [role="option"]')) {
        return vue3Instance(option, optionBinding)?.props?.value;
      }
    }

    // A category can mount a new tablist. Confirm the same Vue key-to-tab
    // binding on the currently selected sibling before using the saved key.
    function categoryForTab(id, label){
      var active = activeCommentTabs();
      if (active.length !== 1) return null;
      var tab = document.getElementById(active[0]);
      if (!tab?.matches('[role="tab"]')) return null;
      function entry(tabId, title){
        var items = Array.from(document.querySelectorAll('aside div[title]')).filter(function(el){
          return el.title === title && commentTargetText(el) === title && commentElementRendered(el)
            && !el.closest('form,a,button,[inert],[aria-disabled="true"]') && !owningDisplayPopup(el);
        });
        var item = items.length === 1 && items[0];
        return item && findVue3Node(item, function(vnode){
          return vnode.el === item && vnode.type === 'div' && 'tab-' + vnode.key === tabId
            && typeof vnode.props?.onClick === 'function';
        }) ? item : null;
      }
      var current = entry(tab.id, commentTargetText(tab));
      var target = entry(id, label);
      return current && target && current !== target && current.parentElement === target.parentElement ? target : null;
    }
    function vueIdentityKey(key){
      // Vue numbers cached static subtrees independently in each component.
      return typeof key === 'string' && key.startsWith('__static__') ? undefined : key;
    }
    function navigationPageKey(item){
      if (item.hasAttribute('data-od-page-link')) return item.getAttribute('data-od-page-link');
      var vm = item.__vue__;
      if (vm?.$el === item) return vueIdentityKey(vm.$vnode?.key);
      var instance = item.__vueParentComponent;
      if (instance?.vnode?.el === item && !instance.isUnmounted) return vueIdentityKey(instance.vnode.key);
    }
    function displayRowRegion(row){
      return commentRowRegion(row);
    }
    function displayPrimaryRow(row){
      var region = displayRowRegion(row);
      if (region === 'main') return row;
      var host = tableHost(row);
      if (!host) return null;
      var header = row.parentElement.matches('thead');
      var primary = tableRows(host, 'main', header), mirrors = tableRows(host, region, header);
      return primary.length === mirrors.length ? primary[mirrors.indexOf(row)] : null;
    }
    // A sidebar can swap the data behind one mounted table without changing
    // the route or tab. Require its selected label and key to match the detail
    // heading before treating siblings as navigation controls.
    function tableCategory(host){
      var section = host.closest('section, [role="region"]');
      var layout = section;
      while (layout && !layout.querySelector('aside, nav, [role="navigation"]')) layout = layout.parentElement;
      if (!layout) return null;
      function identity(item){
        if (!item.hasAttribute('title')
          || item.closest('a, button, form, [role="button"]')
          || item.querySelector('a, button, input, select, textarea, [role="button"]')) return null;
        var parts = Array.from(item.querySelectorAll('*')).filter(node => !node.children.length && commentElementRendered(node))
          .map(commentTargetText).filter(text => text && item.title.includes(text));
        if (parts.length !== 2) return null;
        var name = parts[0], code = parts[1];
        return name && declaredMarkerKey.test(code) && item.title.includes(name) && item.title.includes(code)
          ? { label:name, key:code } : null;
      }
      var headings = Array.from(section.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).filter(function(heading){
        return !host.contains(heading) && commentElementRendered(heading);
      });
      var active = Array.from(layout.querySelectorAll(':is(aside,nav,[role="navigation"]) [title]')).filter(function(item){
        var value = identity(item);
        return value && headings.some(function(heading){
          if (commentTargetText(heading) !== value.label) return false;
          var keys = Array.from(section.querySelectorAll('*')).filter(node => !node.children.length && !host.contains(node)
            && node !== heading && commentTargetText(node) === value.key && commentElementRendered(node));
          return keys.length === 1;
        }) && commentElementRendered(item);
      });
      if (active.length !== 1) return null;
      function match(predicate){
        var found;
        for (var item of active[0].parentElement.children) {
          var value = identity(item);
          if (!value || !predicate(value) || !commentElementRendered(item)) continue;
          // Identical entries still identify the legacy category, but do not
          // identify a unique control that replay may activate.
          if (found) {
            if (found.category.label !== value.label || found.category.key !== value.key) return null;
            found.item = null;
          } else found = { item:item, category:value };
        }
        return found;
      }
      return { section:section, current:identity(active[0]), match:match };
    }
    function tableColumns(store){
      if (!store) return;
      function columns(state){
        var list = state?.columns;
        return Array.isArray(list) ? list : Array.isArray(list?.value) ? list.value : null;
      }
      var declared = columns(store.states);
      if (declared) return declared;
      var candidates = Object.values(Object.getOwnPropertyDescriptors(store)).map(entry => columns(entry.value)).filter(Boolean);
      return candidates.length === 1 ? candidates[0] : null;
    }
    function tableHost(element){
      var grid = element?.closest('table, [role="grid"], [role="table"]');
      if (!grid) return null;
      var known = grid.closest(selectors.tables);
      if (known) return known;
      for (var node = grid; node; node = node.parentElement) {
        var vm = node.__vue__;
        if (vm?.$el === node && tableColumns(vm.store)) return node;
      }
      return vue3Instance(grid, function(vm){
        return tableColumns(vm.setupState?.store) && vm.vnode?.el?.contains?.(grid);
      })?.vnode.el || null;
    }
    function tableHosts(owner){
      var grids = 'table, [role="grid"], [role="table"]';
      var tables = owner.matches?.(grids) ? [owner] : Array.from(owner.querySelectorAll(grids));
      return Array.from(new Set(tables.map(tableHost).filter(Boolean)));
    }
    function expansionCell(row){
      var cell = row?.cells?.length === 1 && row.cells[0];
      return cell && cell.matches('td.h-table__expanded-cell, td.el-table__expanded-cell') ? cell : null;
    }
    function tableRows(host, region = 'main', header = false){
      var rows = header ? host.querySelectorAll('thead > tr') : region === 'main' ? host.querySelectorAll(selectors.bodyRows) : [];
      if (!header && !rows.length) rows = host.querySelectorAll('tbody > tr, [role="row"]:not(thead *)');
      return Array.from(rows).filter(function(row){
        return !expansionCell(row) && tableHost(row) === host && displayRowRegion(row) === region;
      });
    }
    // The scrolling grid extends behind its fixed copies. Only the exposed
    // part can receive a hit, even when the whole cell is inside clientWidth.
    function tableViewport(target, scroller, left, width){
      var host = target.closest(selectors.tables);
      if (!host || !host.contains(scroller) || displayRowRegion(target) !== 'main') return { left, width };
      var right = left + width;
      for (var mirror of host.querySelectorAll('.el-table__fixed, .el-table__fixed-right')) {
        if (mirror.closest(selectors.tables) !== host || !commentElementRendered(mirror)) continue;
        var box = mirror.getBoundingClientRect();
        if (mirror.matches('.el-table__fixed-right')) right = Math.min(right, box.left);
        else left = Math.max(left, box.right);
      }
      return { left, width:right - left };
    }
    function currentPageControl(root){
      var current = Array.from(root.querySelectorAll('[aria-current="page"]')).filter(commentElementRendered);
      return current.length === 1 && Number.isSafeInteger(Number(current[0].textContent)) ? current[0] : null;
    }
    function numericPeers(item){
      var peers = Array.from(item.parentElement.children).filter(function(node){
        return node.localName === item.localName && /^[1-9][0-9]*$/.test(node.textContent.trim())
          && !node.querySelector('button, a, input')
          && commentElementRendered(node);
      });
      return peers.length > 1 && peers.every(function(node, i){
        return !i || Number(node.textContent) > Number(peers[i-1].textContent);
      }) ? peers : [];
    }
    function pageControls(root){
      var current = currentPageControl(root);
      if (current) return numericPeers(current);
      var groups = new Map();
      for (var node of root.querySelectorAll('li, button, [role="button"]')) {
        if (!groups.has(node.parentElement) && numericPeers(node).length) groups.set(node.parentElement, numericPeers(node));
      }
      return groups.size === 1 ? groups.values().next().value : [];
    }
    function pagerRoots(owner, parent, vue3){
      // Page labels alone are not permission to click. Require a pagination
      // binding belonging to the same owner as the table.
      var roots = new Set(owner.querySelectorAll(selectors.pager));
      var seen = new Set();
      for (var item of owner.querySelectorAll('li, button, [role="button"], [aria-current]')) {
        if (item.closest(selectors.pager) || seen.has(item.parentElement)
          || !/^[1-9][0-9]*$/.test(item.textContent.trim()) || !numericPeers(item).length) continue;
        seen.add(item.parentElement);
        if (vue3) {
          var page = vue3Instance(item, function(vm){
            return vm.parent === parent && vm.vnode?.el?.contains?.(item)
              && (currentPageControl(vm.vnode.el) || Number.isSafeInteger(vm.props?.currentPage));
          });
          if (page) roots.add(page.vnode.el);
        } else {
          for (var node = item.parentElement; node && node !== owner; node = node.parentElement) {
            if (node.__vue__?.$parent === parent && (currentPageControl(node)
              || Number.isSafeInteger(node.__vue__.internalCurrentPage))) { roots.add(node); break; }
          }
        }
      }
      return Array.from(roots);
    }
    function pageNumber(node, state, declared){
      var current = currentPageControl(node);
      if (current) return Number(current.textContent);
      if (Number.isSafeInteger(declared)) return declared;
      // Compatibility with renamed bindings on an independently identified
      // pager. Ignore arbitrary getters and never pick among competing values.
      if (!state || !node.matches(selectors.pager)) return;
      var labels = pageControls(node).map(item => Number(item.textContent));
      var values = Object.values(Object.getOwnPropertyDescriptors(state))
        .filter(entry => entry.enumerable && labels.includes(entry.value));
      if (values.length === 1) return values[0].value;
    }
    function displayedPage(root){
      var vm = root.__vue__;
      if (vm?.$el === root) return pageNumber(root, vm.$data || vm, vm.internalCurrentPage);
      var active = Array.from(root.querySelectorAll('li.active, li.is-active, button.is-active')).filter(commentElementRendered);
      if (active.length === 1 && /^[1-9][0-9]*$/.test(active[0].textContent.trim())) return Number(active[0].textContent);
      var next = vue3Instance(root, function(instance){ return instance.vnode?.el === root && instance.props; });
      if (next) return pageNumber(root, next.props, next.props.currentPage);
    }
    function table(host){
      var vm = host.__vue__;
      if (vm?.$el === host && tableColumns(vm.store)) return {
        columns:tableColumns(vm.store), rowKey:vm.rowKey,
        expand:vm.toggleRowExpansion?.bind(vm),
        fixedRow:function(side, rows, row){
          var mirrors = tableRows(host, side === true ? 'left' : side, row.parentElement.matches('thead'));
          return mirrors.length === rows.length ? mirrors[rows.indexOf(row)] : null;
        },
        get data(){ return vm.data; },
        pager:function(owner){
          var matches = pagerRoots(owner, vm.$parent, false).map(function(node){
            var page = node.__vue__;
            if (page?.$el !== node || typeof page.$nextTick !== 'function' || !page.$parent
              || page.$parent !== vm.$parent || commentElementHidden(node)) return null;
            return { root:node, get pageCount(){ return page.internalPageCount; },
              get size(){ return page.internalPageSize || page.pageSize; },
              jump:typeof page.handleCurrentChange === 'function' ? n => page.handleCurrentChange(n) : undefined,
              get page(){ return pageNumber(node, page.$data || page, page.internalCurrentPage); },
              afterChange:function(){ return new Promise(function(resolve){ page.$nextTick(resolve); }); } };
          }).filter(Boolean);
          return singlePager(matches);
        }
      };
      var next = vue3Instance(host, function(instance){
        return instance.vnode?.el === host && tableColumns(instance.setupState?.store);
      });
      if (!next) return null;
      return {
        columns:tableColumns(next.setupState?.store), rowKey:next.props?.rowKey,
        expand:next.setupState.toggleRowExpansion || next.exposed?.toggleRowExpansion,
        get data(){ return next.props?.data; },
        pager:function(owner){
          var matches = pagerRoots(owner, next.parent, true).map(function(node){
            var page = vue3Instance(node, function(instance){
              return instance.vnode?.el === node && instance.parent === next.parent
                && Number.isSafeInteger(pageNumber(node, instance.props, instance.props?.currentPage));
            });
            if (!page?.parent || page.parent !== next.parent || commentElementHidden(node)) return null;
            return { root:node, get size(){ return page.props?.pageSize; },
              jump:typeof page.exposed?.handleCurrentChange === 'function' ? n => page.exposed.handleCurrentChange(n) : undefined,
              get pageCount(){ return page.props?.pageCount || Math.ceil(page.props?.total / page.props?.pageSize); },
              get page(){ return pageNumber(node, page.props, page.props?.currentPage); } };
          }).filter(Boolean);
          return singlePager(matches);
        }
      };
    }
    function singlePager(matches){
      return matches.length === 1 && Number.isSafeInteger(matches[0].page) && matches[0].page > 0 ? matches[0] : null;
    }
    function calendarDay(option){
      var table = option.closest('table');
      var calendar;
      for (var owner = table; owner; owner = owner.parentElement) {
        if (owner.__vue__?.$el === owner && typeof owner.__vue__.getDateOfCell === 'function') {
          calendar = owner.__vue__;
          break;
        }
      }
      if (!calendar) return undefined;
      var date = calendar.getDateOfCell(option.parentElement.sectionRowIndex, option.cellIndex);
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return undefined;
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(function(part){ return String(part).padStart(2, '0'); }).join('-');
    }
    function calendarReplayMonth(control, popup, value){
      if (!popup || typeof value !== 'string') return null;
      var component = vue2Control(control);
      var panel = component?.calendar;
      if (!panel || panel.$el !== popup || !(panel.date instanceof Date)) return null;
      var parts = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.exec(value);
      return parts ? { panel:panel, year:Number(parts[1]), month:Number(parts[2]) - 1 } : null;
    }
    function calendarShowsMonth(target){
      var date = target.panel.date;
      return date instanceof Date && date.getFullYear() === target.year && date.getMonth() === target.month;
    }
    async function closeDialog(popup){
      // Never infer a close action from a header, icon or button style.
      // Only ask the owning dialog to close. A veto leaves the layer intact.
      if (popup.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
        var content = vue3Instance(popup, function(vm){
          var root = vm.vnode?.el;
          return root === popup || root?.nodeType === 1 && popup.contains(root)
            && Array.from(popup.children).every(child => child === root || child.contains(root));
        });
        if (content) {
          var owner = content.vnode.el === popup ? content : content.parent;
          var api = owner?.exposed;
          var close = api?.requestClose || api?.handleClose;
          if (typeof close !== 'function') return null;
          close.call(api);
          return !displayPopupVisible(popup) || api.visible?.value === false ? true : null;
        }
      }
      var root = popup;
      while (root && !root.__vue__) root = root.parentElement;
      var dialog = root?.__vue__;
      if (!dialog || dialog.$el !== root) return false;
      // A transition can share the Vue 2 root. Never emit a model update,
      // choose cancel or invoke a business callback to dismiss a message.
      while (dialog.$parent?.$el === root && !dialog.requestClose && !dialog.handleClose && !dialog.handleAction) dialog = dialog.$parent;
      if (root !== popup) {
        if (dialog.$parent?.$refs?.drawer === popup) dialog = dialog.$parent;
        if (dialog.$refs?.drawer !== popup) return false;
      }
      if (dialog.handleAction) return null;
      var close = dialog.requestClose || dialog.handleClose;
      if (typeof close !== 'function') return null;
      close.call(dialog);
      // Vue 2 applies the parent visibility update on the next microtask.
      await Promise.resolve();
      return !displayPopupVisible(popup) || dialog.visible === false ? true : null;
    }
    function generatedId(id){
      return /^(?:h|el)-id-\d+-\d+$/.test(id);
    }
    function generatedFieldId(tag, id){
      return (tag === 'input' || tag === 'textarea') && generatedId(id);
    }
    var renderedKeys = new WeakMap();
    function itemKey(element){
      var key = element.__vnode?.key;
      if (key == null) {
        var root = element;
        while (root && !root.__vue__?._vnode) root = root.parentElement;
        var tree = root?.__vue__?._vnode;
        if (!tree) return;
        var keys = renderedKeys.get(tree);
        if (!keys) {
          keys = new WeakMap();
          var pending = [tree];
          while (pending.length) {
            var node = pending.pop();
            if (node?.elm && node.key != null) keys.set(node.elm, node.key);
            if (Array.isArray(node?.children)) for (var child of node.children) pending.push(child);
          }
          renderedKeys.set(tree, keys);
        }
        key = keys.get(element);
      }
      return typeof key === 'string' && key.length <= 180 && /[^0-9]/.test(key)
        && !key.startsWith('__vlist') && !key.startsWith('__transition-') ? vueIdentityKey(key) : undefined;
    }
    return {
      control, fieldFor, triggerFor, optionValue, closeDialog, generatedId, generatedFieldId, itemKey, vueIdentityKey,
      table, tableHost, tableHosts, tableRows, tableViewport, expansionCell, tableCategory, categoryForTab, pageControls, displayedPage, displayRowRegion, displayPrimaryRow, navigationPageKey,
      calendarDay, calendarReplayMonth, calendarShowsMonth,
      selectors,
    };
  })();
`;
