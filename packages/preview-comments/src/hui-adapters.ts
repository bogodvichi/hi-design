// Injected into the same sandbox as the selection bridge. Framework instances
// stay here. Only serializable identities and display steps leave the preview.
export const HUI_ADAPTERS = String.raw`
  var hui = (function(){
    // Compatibility hints narrow DOM searches. Vue ownership and the
    // rendered result are verified separately before replay.
    var selectors = {
      datePanel:'.el-date-picker.el-picker-panel',
      triggerRoots:'.h-select, .h-tooltip__trigger',
      fieldRoot:'.h-select',
      attachedPanels:'.h-popover, .h-select__popper',
      valueOptions:'.h-select-dropdown__item, .h-select__popper [role="option"]',
      bodyRows:'.el-table__body-wrapper tbody > tr, .h-table__body tbody > tr',
      pager:'.el-pagination, .h-pagination',
      overlay:'.h-overlay-dialog[role="dialog"]',
      dialogContent:':scope > .h-dialog',
      closeButton:':scope > .h-dialog__header > button.h-dialog__headerbtn[type="button"]',
      messageBox:'.el-message-box__wrapper',
      backdrop:'.v-modal',
      notifications:'.h-message, .el-message',
      notificationBody:'.el-message__group, .el-message__content, .h-message__content',
      picker:'.el-cascader',
      pickerMenu:'.el-cascader__dropdown',
      navigation:'.el-menu',
      title:'.el-dialog__title',
      formGroup:'.el-form-item, .h-form-item, .h-page-search-item',
      popupOwners:'.el-select, .el-date-editor, .el-cascader, .el-dropdown',
      choice:'.el-select-dropdown__item',
      tables:'.el-table, .h-table',
      disabled:'.is-disabled, .disabled, [aria-disabled="true"], :disabled',
      pages:'.el-pager li.number, .h-pager li.number',
      jump:'.h-pagination__jump input[type="number"], .el-pagination__jump input[type="number"]',
      dateField:'.el-date-editor',
      dialogWrapper:'.el-dialog__wrapper',
      fields:'.h-select, .el-select, .el-date-editor',
      selects:'.el-select, .h-select',
      selectMenus:'.el-select-dropdown, .h-select__popper',
      menus:'.el-date-picker.el-picker-panel, .el-dropdown-menu, .el-cascader__dropdown, .el-submenu > .el-menu',
      popovers:'.el-popover, .h-popover, .el-tooltip__popper',
      hovers:'.el-submenu__title, .el-dropdown-link, .el-tooltip, .el-popover__reference',
      options:'.el-select-dropdown__item, .el-dropdown-menu__item',
      days:'.el-date-table__calendar td:is(.normal, .today, .prev-month, .next-month)',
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
    function vue3Instance(node, accepts){
      function matches(vm){
        return vm && !vm.isUnmounted && accepts(vm, node);
      }
      var cached = vue3Instances.get(node);
      if (matches(cached)) return cached;
      var stack = Array.from(document.querySelectorAll('[data-v-app]'), function(app){ return app._vnode; });
      var seen = new Set();
      while (stack.length) {
        var vnode = stack.pop();
        if (!vnode || typeof vnode !== 'object' || seen.has(vnode)) continue;
        seen.add(vnode);
        var vm = vnode.component;
        // Index sibling options on the same pass to avoid a tree walk for every item.
        if (vm?.vnode?.el && !vm.isUnmounted && optionBinding(vm, vm.vnode.el)) vue3Instances.set(vm.vnode.el, vm);
        if (matches(vm)) {
          vue3Instances.set(node, vm);
          return vm;
        }
        if (vm && !vm.isUnmounted) stack.push(vm.subTree);
        else if (Array.isArray(vnode.children)) {
          for (var child of vnode.children) stack.push(child);
        }
      }
      return null;
    }
    function popupExpanded(popup, hint){
      // A closing transition can leave a dismissed menu on screen.
      if (hint === false) return false;
      return popup ? displayPopupVisible(popup) : hint;
    }
    function vue2Control(control){
      var vm = control?.__vue__;
      if (!vm || vm.$el !== control) return null;
      if (control.matches(selectors.dateField)) {
        var picker = vm.picker ? vm : vm.$parent;
        if (picker?.$el !== control || picker.type !== 'date' || typeof picker.pickerVisible !== 'boolean') return null;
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
    function vue3Control(control){
      if (!control?.matches(selectors.triggerRoots + ', [role="combobox"], :is(th, [role="columnheader"]) button')) return null;
      var select = control.matches(selectors.fieldRoot + ', [role="combobox"]');
      var popper = vue3Instance(control, function(vm){
        var trigger = vm.exposed?.triggerRef?.value;
        if (!trigger || !select) return trigger === control;
        if (!control.contains(trigger)) return false;
        for (var owner = vm.parent; owner; owner = owner.parent) {
          if (owner.vnode?.el === control) return true;
        }
        return false;
      });
      if (!popper) return null;
      var trigger = popper.exposed.triggerRef.value;
      var popup = popper.exposed.contentRef?.value;
      if (select) {
        var expanded = popupExpanded(popup, popper.parent.props?.visible);
        return { kind:'select', popup:popup, expanded:expanded, setOpen:function(open){
          if (open !== expanded && !control.matches(selectors.disabled)) trigger.click();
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
      return vue2Control(node) || vue3Control(node);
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

    function navigationPageKey(item){
      if (item.hasAttribute('data-od-page-link')) return item.getAttribute('data-od-page-link');
      var vm = item.__vue__;
      if (vm?.$el === item) return vm.$vnode?.key;
      var instance = item.__vueParentComponent;
      if (instance?.vnode?.el === item && !instance.isUnmounted) return instance.vnode.key;
    }
    function displayRowRegion(row){
      return commentRowRegion(row);
    }
    function displayPrimaryRow(row){
      var region = displayRowRegion(row);
      if (region === 'main') return row;
      var host = tableHost(row);
      if (!host) return null;
      var primary = tableRows(host), mirrors = tableRows(host, region);
      return primary.length === mirrors.length ? primary[mirrors.indexOf(row)] : null;
    }
    // A sidebar can swap the data behind one mounted table without changing
    // the route or tab. Require its selected label and key to match the detail
    // heading before treating siblings as navigation controls.
    function tableCategory(host){
      var section = host.closest('section, [role="region"]');
      var layout = section?.closest('main, [role="main"]')?.parentElement;
      if (!layout) return null;
      function identity(item){
        if (!item.hasAttribute('title') || item.children.length !== 2
          || item.closest('a, button, form, [role="button"]')
          || item.querySelector('a, button, input, select, textarea, [role="button"]')) return null;
        var name = commentTargetText(item.firstElementChild), code = commentTargetText(item.lastElementChild);
        return name && declaredMarkerKey.test(code) && item.title.includes(name) && item.title.includes(code)
          ? { label:name, key:code } : null;
      }
      var headings = Array.from(section.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).filter(function(heading){
        return heading.nextElementSibling && !host.contains(heading) && !commentElementHidden(heading);
      });
      var active = Array.from(layout.querySelectorAll(':scope > :is(aside,nav,[role="navigation"]) [title]')).filter(function(item){
        var value = identity(item);
        return value && headings.some(function(heading){
          return commentTargetText(heading) === value.label && commentTargetText(heading.nextElementSibling) === value.key;
        }) && !commentElementHidden(item);
      });
      if (active.length !== 1) return null;
      function match(predicate){
        var found;
        for (var item of active[0].parentElement.children) {
          var value = identity(item);
          if (!value || !predicate(value) || commentElementHidden(item)) continue;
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
    function tableHost(element){
      var grid = element?.closest('table, [role="grid"], [role="table"]');
      if (!grid) return null;
      var known = grid.closest(selectors.tables);
      if (known) return known;
      for (var node = grid; node; node = node.parentElement) {
        var vm = node.__vue__;
        if (vm?.$el === node && Array.isArray(vm.store?.states?.columns)) return node;
      }
      return vue3Instance(grid, function(vm){
        return Array.isArray(vm.setupState?.store?.states?.columns?.value) && vm.vnode?.el?.contains?.(grid);
      })?.vnode.el || null;
    }
    function tableHosts(owner){
      var grids = 'table, [role="grid"], [role="table"]';
      var tables = owner.matches?.(grids) ? [owner] : Array.from(owner.querySelectorAll(grids));
      return Array.from(new Set(tables.map(tableHost).filter(Boolean)));
    }
    function tableRows(host, region = 'main'){
      var rows = region === 'main' ? host.querySelectorAll(selectors.bodyRows) : [];
      if (!rows.length) rows = host.querySelectorAll('tbody > tr, [role="row"]');
      return Array.from(rows).filter(function(row){
        return tableHost(row) === host && displayRowRegion(row) === region;
      });
    }
    function currentPageControl(root){
      var current = root.querySelectorAll('[aria-current="page"]');
      return current.length === 1 && Number.isSafeInteger(Number(current[0].textContent)) ? current[0] : null;
    }
    function pageControls(root){
      var current = currentPageControl(root);
      if (!current) return Array.from(root.querySelectorAll(selectors.pages));
      return Array.from(current.parentElement.children).filter(function(item){
        return item.localName === current.localName && item.matches('li, button, [role="button"]')
          && !item.closest('form, a, [download]') && !item.querySelector('button, a, input');
      });
    }
    function pagerRoots(owner, parent, vue3){
      var roots = new Set(owner.querySelectorAll(selectors.pager));
      for (var item of owner.querySelectorAll('[aria-current="page"]')) {
        if (item.closest(selectors.pager) || !Number.isSafeInteger(Number(item.textContent))) continue;
        if (vue3) {
          var page = vue3Instance(item, function(vm){
            return vm.parent === parent && vm.vnode?.el?.contains?.(item);
          });
          if (page) roots.add(page.vnode.el);
        } else {
          for (var node = item.parentElement; node && node !== owner; node = node.parentElement) {
            if (node.__vue__?.$parent === parent) { roots.add(node); break; }
          }
        }
      }
      return Array.from(roots);
    }
    function table(host){
      var vm = host.__vue__;
      if (vm?.$el === host && Array.isArray(vm.store?.states?.columns)) return {
        columns:vm.store?.states?.columns, rowKey:vm.rowKey,
        fixedRow:function(side, rows, row){
          var mirrors = tableRows(host, side);
          return mirrors.length === rows.length ? mirrors[rows.indexOf(row)] : null;
        },
        get data(){ return vm.data; },
        pager:function(owner){
          var matches = pagerRoots(owner, vm.$parent, false).map(function(node){
            var page = node.__vue__;
            if (page?.$el !== node || typeof page.$nextTick !== 'function' || !page.$parent
              || page.$parent !== vm.$parent || commentElementHidden(node)) return null;
            return { root:node, get page(){ return Number(currentPageControl(node)?.textContent ?? page.internalCurrentPage); },
              afterChange:function(){ return new Promise(function(resolve){ page.$nextTick(resolve); }); } };
          }).filter(Boolean);
          return singlePager(matches);
        }
      };
      var next = vue3Instance(host, function(instance){
        return instance.vnode?.el === host && Array.isArray(instance.setupState?.store?.states?.columns?.value);
      });
      if (!next) return null;
      return {
        columns:next.setupState?.store?.states?.columns?.value, rowKey:next.props?.rowKey,
        get data(){ return next.props?.data; },
        pager:function(owner){
          var matches = pagerRoots(owner, next.parent, true).map(function(node){
            var page = vue3Instance(node, function(instance){
              return instance.vnode?.el === node && instance.parent === next.parent
                && (currentPageControl(node) || Number.isSafeInteger(instance.props?.currentPage));
            });
            if (!page?.parent || page.parent !== next.parent || commentElementHidden(node)) return null;
            return { root:node, get page(){ return Number(currentPageControl(node)?.textContent ?? page.props?.currentPage); } };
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
      var calendar = table.parentElement.__vue__;
      if (!option.closest(selectors.datePanel) || calendar?.$el !== table.parentElement
        || typeof calendar.getDateOfCell !== 'function') return undefined;
      var date = calendar.getDateOfCell(option.parentElement.sectionRowIndex, option.cellIndex);
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return undefined;
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(function(part){ return String(part).padStart(2, '0'); }).join('-');
    }
    function calendarReplayMonth(control, popup, value){
      if (!popup?.matches(selectors.datePanel) || typeof value !== 'string') return null;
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
    function closeDialog(popup){
      if (popup.matches(selectors.overlay)) {
        var content = popup.querySelector(selectors.dialogContent);
        var owner = content && vue3Instance(content, function(instance){ return instance.vnode?.el === content; })?.parent;
        while (owner && !(owner.exposed?.visible && owner.props && 'modelValue' in owner.props)) owner = owner.parent;
        var close = content?.querySelector(selectors.closeButton);
        if (!owner?.props?.modelValue || !owner.exposed?.visible?.value || !validDisplayTrigger(close)
          || commentElementHidden(close)) return false;
        // Respect beforeClose. Wait for the overlay only if HUI accepted the close.
        close.click();
        return owner.exposed.visible.value === false;
      }
      var dialog = popup.matches(selectors.dialogs) ? popup.__vue__ : null;
      // HUI's transition can be the Vue instance exposed on the dialog root.
      if (dialog?.$parent?.$el === popup && !dialog.handleAction) dialog = dialog.$parent;
      if (popup.matches(selectors.dialogWrapper) && dialog?.$el === popup && typeof dialog.$emit === 'function') dialog.$emit('update:visible', false);
      else if (popup.matches(selectors.messageBox) && dialog?.$el === popup
        && typeof dialog.handleAction === 'function' && (dialog.showCancelButton || dialog.showClose)) {
        dialog.handleAction(dialog.showCancelButton ? 'cancel' : 'close');
      }
      else return false;
      return true;
    }
    return {
      control, triggerFor, optionValue, closeDialog,
      table, tableHost, tableHosts, tableRows, tableCategory, pageControls, displayRowRegion, displayPrimaryRow, navigationPageKey,
      calendarDay, calendarReplayMonth, calendarShowsMonth,
      selectors,
    };
  })();
`;
