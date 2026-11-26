let variableQuery = '';
let selectedVariableSet = 'all';
const openVariableGroups = new Set<string>();

function variableSet(token: Token) {
  const selector = token.address.selector;
  const attribute = /\[(?:[\w-]*theme[\w-]*|data-color-mode)\s*=\s*["']?([^\]"'\s]+)/i.exec(selector)?.[1];
  const themeClass = /\.(?:theme-|is-)?(dark|light)(?:-mode|-theme)?(?![\w-])/i.exec(selector)?.[1];
  const namedTheme = attribute || themeClass || /\.theme-([\w-]+)/i.exec(selector)?.[1];
  if (namedTheme) {
    const name = namedTheme;
    return { id: 'theme:' + name.toLowerCase(), label: '主题 · ' + name };
  }
  const scheme = [...token.address.contexts, token.address.media ?? ''].join(' ').match(/prefers-color-scheme\s*:\s*(dark|light)/i)?.[1];
  if (scheme) return { id: 'scheme:' + scheme.toLowerCase(), label: '系统主题 · ' + scheme };
  if (/^(?:html|:root|html > body:nth-child\(2\))$/.test(selector) && !token.address.contexts.length && !token.address.media) {
    return { id: 'base', label: '共享基线' };
  }
  return { id: 'scoped', label: '局部与断点' };
}

function drawVariables() {
  const area = section('当前成果物');
  const assigned = tokens.map((token) => ({ token, set: variableSet(token), prefix: variablePrefix(token.name) }));
  const sets = new Map(assigned.map(({ set }) => [set.id, set.label]));
  if (selectedVariableSet !== 'all' && !sets.has(selectedVariableSet)) selectedVariableSet = 'all';
  const choices: [string, string][] = [['all', '全部套件'], ...sets];
  const select = selectField('变量套件', choices, selectedVariableSet, (value) => {
    selectedVariableSet = value;
    drawList();
  });
  const input = node('input');
  input.type = 'search';
  input.value = variableQuery;
  input.placeholder = '按前缀、变量或值搜索';
  input.setAttribute('aria-label', '搜索整体变量');
  input.oninput = () => { variableQuery = input.value; drawList(); };
  const list = node('div', undefined, 'variable-groups');
  area.append(field('变量套件', select), field('搜索变量', input), list);

  function drawList() {
    const text = variableQuery.trim().toLowerCase();
    const groups = new Map<string, { title: string; tokens: Token[] }>();
    for (const { token, set, prefix } of assigned) {
      if (selectedVariableSet !== 'all' && set.id !== selectedVariableSet) continue;
      if (text && ![token.name, token.current, token.resolved, token.scope, set.label, prefix].join(' ').toLowerCase().includes(text)) continue;
      const key = set.id + ':' + prefix;
      const label = selectedVariableSet === 'all' && sets.size > 1 ? set.label + ' / ' + prefix : prefix;
      const group = groups.get(key) ?? { title: label, tokens: [] };
      group.tokens.push(token);
      groups.set(key, group);
    }
    list.replaceChildren();
    if (!groups.size) { list.append(node('p', '没有匹配的变量')); return; }
    let index = 0;
    for (const [key, group] of groups) {
      const part = node('details', undefined, 'variable-group');
      const title = node('summary');
      title.append(node('span', group.title), node('small', String(group.tokens.length)));
      const rows = node('div');
      part.append(title, rows);
      const defaultOpen = (!openVariableGroups.size && index === 0) || groups.size === 1;
      part.open = !!text || openVariableGroups.has(key) || defaultOpen;
      function populate() {
        if (!rows.childElementCount && part.open) rows.append(...group.tokens.map(drawToken));
      }
      if (!text) {
        title.onclick = () => {
          if (part.open) openVariableGroups.delete(key);
          else openVariableGroups.add(key);
        };
      }
      part.ontoggle = populate;
      populate();
      list.append(part);
      index++;
    }
  }
  function drawToken(token: Token) {
    const row = node('div', undefined, 'variable');
    row.dataset.scope = token.scope;
    row.dataset.variable = token.name;
    const value = state.tokenEdits?.[token.id]?.value ?? token.current;
    const header = node('div', undefined, 'property-header');
    header.append(node('code', token.name));
    function commit(nextValue: string, restoring = false) {
      const invalid = restoring ? undefined : variableEditError(token, nextValue, tokens);
      if (invalid) { notify(invalid); return false; }
      apply(restoring ? '恢复变量' : '调整整体变量', (next) => {
        if (nextValue === token.value) {
          if (next.tokenEdits) delete next.tokenEdits[token.id];
        } else (next.tokenEdits ??= {})[token.id] = { address: token.address, original: token.value, value: nextValue };
        if (next.tokenEdits && !Object.keys(next.tokenEdits).length) delete next.tokenEdits;
      });
      return true;
    }
    const control = cssValueControls({
      label: token.name, fieldLabel: token.name + ' 声明值', value, resolved: token.resolved,
      color: tokenKind(value) === 'color' || tokenKind(token.resolved) === 'color',
      canBind: tokens.length > 1, choices: () => scopedVariableChoices(token, tokens), commit,
      restore: state.tokenEdits?.[token.id] ? { value: token.value, action: () => commit(token.value, true) } : undefined,
    });
    header.append(control.reset);
    row.append(header, node('small', token.scope), control.row);
    const hint = [readVariableBinding(value) && token.resolved ? '当前解析为 ' + token.resolved : '',
      token.uses ? token.uses + ' 处引用' : ''].filter(Boolean).join(' · ');
    if (hint) row.append(node('small', hint));
    return row;
  }
  drawList();
}
