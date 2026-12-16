// Injected into the same sandbox as the selection bridge. Framework instances
// stay here. Only serializable identities and display steps leave the preview.
export const HUI_ADAPTERS = String.raw`
  var hui = (function(){
    var selectors = {
      tables:'.el-table, .h-table',
      pages:'.el-pager li.number, .h-pager li.number',
      jump:'.h-pagination__jump input[type="number"], .el-pagination__jump input[type="number"]',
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
    function vue3Instance(node, name){
      function matches(vm){
        if (!vm || vm.isUnmounted || vm.type?.name !== name) return false;
        if (name === 'HPopper') return vm.exposed?.triggerRef?.value === node || vm.exposed?.contentRef?.value === node;
        return vm.vnode?.el === node;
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
        if (vm?.type?.name === 'HOption' && vm.vnode?.el && !vm.isUnmounted) vue3Instances.set(vm.vnode.el, vm);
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
    function vue2Instance(control){
      var vm = control?.__vue__;
      if (control?.matches('.el-date-editor')) {
        var datePicker = vm?.$options?.name === 'ElDatePicker' ? vm : vm?.$parent;
        if (datePicker?.$el === control && datePicker?.$options?.name === 'ElDatePicker' && datePicker.type === 'date') return datePicker;
      }
      return vm && vm.$el === control && ['ElSelect', 'ElDropdown', 'ElCascader', 'ElPopover', 'ElTooltip'].includes(vm.$options?.name) ? vm : null;
    }

    function vue2Control(control){
      var vm = vue2Instance(control);
      if (!vm) return null;
      if (vm.$options.name === 'ElDatePicker') return {
        kind:'date', popup:vm.picker?.$el, calendar:vm.picker, expanded:vm.pickerVisible,
        setOpen:function(open){ vm.pickerVisible = open; }
      };
      var popup = vm.$refs?.popper?.$el || vm.popperElm || vm.$refs?.dropdown?.$el;
      if (vm.$options.name !== 'ElSelect') return { popup:popup };
      return { kind:'select', popup:popup, expanded:vm.visible, setOpen:function(open){
        if (open && !vm.visible) vm.toggleMenu?.();
        if (!open && vm.visible) vm.hiddenMenu?.();
      } };
    }
    function vue3Control(control){
      if (!control?.matches('.h-select, .h-tooltip__trigger')) return null;
      var select = control.matches('.h-select');
      var trigger = select ? control.querySelector(':scope > .h-select__wrapper') : control;
      var popper = trigger && vue3Instance(trigger, 'HPopper');
      var popup = popper?.exposed?.contentRef?.value;
      if (!popper || popper.exposed.triggerRef?.value !== trigger) return null;
      var owner = popper.parent?.parent;
      if (select) {
        if (owner?.type?.name !== 'HSelect' || owner.vnode?.el !== control) return null;
        var expanded = popper.parent.props?.visible;
        return { kind:'select', popup:popup, expanded:expanded, setOpen:function(open){
          if (open !== expanded && !control.matches('.is-disabled, [aria-disabled="true"]')) trigger.click();
        } };
      }
      if (popup?.isConnected && popup.matches('.h-popover')) {
        return { popup:popup, toggle:owner?.type?.name === 'HPopover' && owner.props?.trigger === 'click' };
      }
      return null;
    }
    function control(node){
      return vue2Control(node) || vue3Control(node);
    }
    function triggerFor(popup){
      if (!popup.matches('.h-popover, .h-select__popper')) return null;
      var trigger = vue3Instance(popup, 'HPopper')?.exposed?.triggerRef?.value;
      var field = trigger?.closest?.('.h-select') || trigger;
      return field?.isConnected && control(field)?.popup === popup ? field : null;
    }
    function optionValue(option){
      var vm = option.__vue__;
      if (vm?.$options?.name === 'ElOption') return vm.value;
      var vue3 = option.__vueParentComponent;
      if (vue3?.type?.name === 'ElOption' && vue3.vnode?.el === option) return vue3.props?.value;
      if (option.matches('.h-select-dropdown__item, .h-select__popper [role="option"]')) {
        return vue3Instance(option, 'HOption')?.props?.value;
      }
    }

    function displayRowRegion(row){
      var fixed = row.closest('.el-table__fixed-right, .el-table__fixed');
      return fixed?.classList.contains('el-table__fixed-right') ? 'right' : fixed ? 'left' : 'main';
    }
    function displayPrimaryRow(row){
      var fixed = row.closest('.el-table__fixed-right, .el-table__fixed');
      var table = fixed?.closest('.el-table');
      if (!table) return row;
      var primary = Array.from(table.querySelectorAll('.el-table__body-wrapper tbody > tr'))
        .filter(function(candidate){ return candidate.closest('.el-table') === table; });
      var mirrors = Array.from(fixed.querySelectorAll('.el-table__fixed-body-wrapper tbody > tr'));
      return primary.length === mirrors.length ? primary[mirrors.indexOf(row)] : null;
    }
    // A sidebar can swap the data behind one mounted table without changing
    // the route or tab. Require its selected label and key to match the detail
    // heading before treating siblings as navigation controls.
    function tableCategory(host){
      var section = host.closest('main section');
      var layout = section?.closest('main')?.parentElement;
      if (!layout) return null;
      var heading = section.querySelector('h2 + span');
      if (!heading) return null;
      var label = commentTargetText(heading.previousElementSibling), key = commentTargetText(heading);
      if (!label || !declaredMarkerKey.test(key)) return null;
      function identity(item){
        if (!item.matches('div[title]') || item.children.length !== 2
          || !item.firstElementChild.matches('span') || !item.lastElementChild.matches('span')
          || item.querySelector('a, button, input, select, textarea, [role="button"]')) return null;
        var name = commentTargetText(item.firstElementChild), code = commentTargetText(item.lastElementChild);
        return name && declaredMarkerKey.test(code) && item.title.includes(name) && item.title.includes(code)
          ? { label:name, key:code } : null;
      }
      var active = Array.from(layout.querySelectorAll(':scope > aside div.active[title]')).filter(function(item){
        var value = identity(item);
        return value?.label === label && value.key === key && !commentElementHidden(item);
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
      return { section:section, current:{ label:label, key:key }, match:match };
    }
    function tableRows(host){
      return Array.from(host.querySelectorAll('.el-table__body-wrapper tbody > tr, .h-table__body tbody > tr')).filter(function(row){
        return row.closest('.el-table, .h-table') === host;
      });
    }
    function table(host){
      var vm = host.__vue__;
      if (vm?.$el === host && vm.$options?.name === 'ElTable') return {
        columns:vm.store?.states?.columns, rowKey:vm.rowKey,
        fixedRow:function(side, rows, row){
          var fixed = side === 'right' ? '.el-table__fixed-right' : '.el-table__fixed';
          var mirrors = host.querySelectorAll(fixed + ' .el-table__fixed-body-wrapper tbody > tr');
          return mirrors.length === rows.length ? mirrors[rows.indexOf(row)] : null;
        },
        get data(){ return vm.data; },
        pager:function(owner){
          var matches = Array.from(owner.querySelectorAll('.el-pagination')).map(function(node){
            var page = node.__vue__;
            if (page?.$options?.name !== 'ElPagination' || page.$el !== node || !page.$parent
              || page.$parent !== vm.$parent || commentElementHidden(node)) return null;
            return { root:node, get page(){ return page.internalCurrentPage; },
              afterChange:function(){ return new Promise(function(resolve){ page.$nextTick(resolve); }); } };
          }).filter(Boolean);
          return singlePager(matches);
        }
      };
      var next = host.matches('.h-table') && vue3Instance(host, 'HTable');
      if (!next) return null;
      return {
        columns:next.setupState?.store?.states?.columns?.value, rowKey:next.props?.rowKey,
        get data(){ return next.props?.data; },
        pager:function(owner){
          var matches = Array.from(owner.querySelectorAll('.h-pagination')).map(function(node){
            var page = vue3Instance(node, 'HPagination');
            if (!page?.parent || page.parent !== next.parent || commentElementHidden(node)) return null;
            return { root:node, get page(){ return page.props.currentPage; } };
          }).filter(Boolean);
          return singlePager(matches);
        }
      };
    }
    function singlePager(matches){
      return matches.length === 1 && Number.isSafeInteger(matches[0].page) ? matches[0] : null;
    }
    function calendarDay(option){
      var table = option.closest('table');
      var calendar = table.parentElement.__vue__;
      if (!option.closest('.el-date-picker.el-picker-panel') || calendar?.$el !== table.parentElement
        || typeof calendar.getDateOfCell !== 'function') return undefined;
      var date = calendar.getDateOfCell(option.parentElement.sectionRowIndex, option.cellIndex);
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return undefined;
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(function(part){ return String(part).padStart(2, '0'); }).join('-');
    }
    function calendarReplayMonth(control, popup, value){
      if (!popup?.matches('.el-date-picker.el-picker-panel') || typeof value !== 'string') return null;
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
      if (popup.matches('.h-overlay-dialog[role="dialog"]')) {
        var content = popup.querySelector(':scope > .h-dialog');
        var owner = content && vue3Instance(content, 'HDialogContent')?.parent;
        while (owner && owner.type?.name !== 'HDialog') owner = owner.parent;
        var close = content?.querySelector(':scope > .h-dialog__header > button.h-dialog__headerbtn[type="button"]');
        if (!owner?.props?.modelValue || !owner.exposed?.visible?.value || !validDisplayTrigger(close)
          || commentElementHidden(close)) return false;
        // Respect beforeClose. Wait for the overlay only if HUI accepted the close.
        close.click();
        return owner.exposed.visible.value === false;
      }
      var dialog = popup.matches('.el-dialog__wrapper, .el-message-box__wrapper') ? popup.__vue__ : null;
      // HUI's transition can be the Vue instance exposed on the dialog root.
      if (dialog?.$options?.name === 'transition') dialog = dialog.$parent;
      if (dialog?.$el === popup && dialog.$options?.name === 'ElDialog') dialog.$emit('update:visible', false);
      else if (popup.matches('.el-message-box__wrapper') && dialog?.$el === popup
        && typeof dialog.handleAction === 'function' && (dialog.showCancelButton || dialog.showClose)) {
        dialog.handleAction(dialog.showCancelButton ? 'cancel' : 'close');
      }
      else return false;
      return true;
    }
    return {
      control, triggerFor, optionValue, closeDialog,
      table, tableRows, tableCategory, displayRowRegion, displayPrimaryRow,
      calendarDay, calendarReplayMonth, calendarShowsMonth,
      selectors,
    };
  })();
`;
