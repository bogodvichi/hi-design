type FolderFile = { path: string; data: string; binary?: boolean };
type Folder = { id: string; name: string; files: Map<string, FolderFile> };
declare const fflate: { zipSync(files: Record<string, Uint8Array>, options: { level: 0 }): Uint8Array<ArrayBuffer> };
const folders = new Map<string, Folder>();
const folderAssetTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  ico: 'image/x-icon', avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
};
function localRef(from: string, ref: string) {
  if (!ref || /^(?:[\w-]+:|\/\/|#|\\)/.test(ref)) return;
  let name: string;
  try { name = decodeURIComponent(ref.split(/[?#]/)[0]); } catch { return; }
  const parts = name.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of name.split('/')) {
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}
function fileType(name: string) { return name.split('.').at(-1)?.toLowerCase() ?? ''; }
function fileAsset(file: FolderFile) {
  const type = folderAssetTypes[fileType(file.path)];
  if (!type) return;
  return file.binary ? `data:${type};base64,${file.data}` : `data:${type},${encodeURIComponent(file.data)}`;
}
function entriesFor(folder: Folder) {
  return [...folder.files.keys()].filter((name) => /\.html?$/i.test(name))
    .sort((a, b) => Number(b === 'index.html') - Number(a === 'index.html') || a.split('/').length - b.split('/').length || a.localeCompare(b));
}
async function readFolder(files: File[]) {
  const name = files[0]?.webkitRelativePath.split('/')[0];
  if (!name) throw new Error('请选择一个完整文件夹');
  const chosen = files.filter((file) => !file.webkitRelativePath.split('/').slice(1).some((part) => part.startsWith('.') || part === 'node_modules'));
  if (chosen.length > 1500 || chosen.reduce((sum, file) => sum + file.size, 0) > 16_000_000) throw new Error('去除依赖和隐藏目录后，最多导入 1500 个文件 / 16 MB');
  const result: FolderFile[] = await Promise.all(chosen.map(async (file) => {
    const path = file.webkitRelativePath.split('/').slice(1).join('/');
    if (/\.(?:html?|css|[cm]?[jt]sx?|json|vue|svg|txt|md|ya?ml|lock|scss|less|xml)$/i.test(path)) {
      return { path, data: await file.text() };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let content = '';
    for (let start = 0; start < bytes.length; start += 8192) content += String.fromCharCode(...bytes.subarray(start, start + 8192));
    return { path, data: btoa(content), binary: true };
  }));
  return { id: fingerprint(JSON.stringify(result)), name, files: new Map(result.map((file) => [file.path, file])) };
}

function packedFolderHtml(folder: Folder, entry: string) {
  const source = folder.files.get(entry)!.data;
  const doc = documentFor(source);
  function get(from: string, reference: string) {
    const filename = localRef(from, reference);
    return filename ? folder.files.get(filename) ?? folder.files.get('public/' + filename) : undefined;
  }
  function css(source: string, path: string, seen: string[] = []): string {
    return source.replace(/url\(\s*(['"]?)([^'"\)]+)\1\s*\)/gi, (whole, _quote, href: string) => {
      const file = get(path, href.trim());
      const asset = file && fileAsset(file);
      return asset ? `url("${asset}")` : whole;
    }).replace(/@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*([^;]*);/gi, (whole, href: string, media: string) => {
      const file = get(path, href);
      if (!file || !/\.css$/i.test(file.path) || seen.includes(file.path) || seen.length > 25) return whole;
      const nested = css(file.data, file.path, [...seen, file.path]);
      return media.trim() ? `@media ${media} {\n${nested}\n}` : nested;
    });
  }
  doc.querySelectorAll('style').forEach((style, index) => {
    style.setAttribute(cssInlineSource, String(index));
    style.textContent = css(style.textContent ?? '', entry).replace(/<\/style/gi, '<\\/style');
  });
  doc.querySelectorAll('link[rel=stylesheet][href]').forEach((link) => {
    const file = get(entry, link.getAttribute('href')!);
    if (!file || !/\.css$/i.test(file.path)) return;
    const style = doc.createElement('style');
    style.setAttribute(cssSourceFile, file.path);
    const media = link.getAttribute('media');
    if (media) style.media = media;
    style.textContent = css(file.data, file.path, [file.path]).replace(/<\/style/gi, '<\\/style');
    link.replaceWith(style);
  });
  doc.querySelectorAll('img[src],source[src],video[poster],input[type=image][src]').forEach((el) => {
    const attr = el.localName === 'video' ? 'poster' : 'src';
    const file = get(entry, el.getAttribute(attr)!);
    const asset = file && fileAsset(file);
    if (asset) { el.setAttribute(attr, asset); el.removeAttribute('srcset'); }
  });
  doc.querySelectorAll('script[src]').forEach((script) => {
    const file = get(entry, script.getAttribute('src')!);
    if (!file || !/\.[cm]?js$/i.test(file.path) || script.getAttribute('type') === 'module') return;
    script.removeAttribute('src');
    script.textContent = file.data.replace(/<\/script/gi, '<\\/script');
  });
  return serialize(doc);
}

function hasModule(html: string) { return !!documentFor(html).querySelector('script[type=module]'); }
async function prepareFolderSample(folder: Folder, entry: string): Promise<Sample> {
  const source = folder.files.get(entry)!.data;
  const project = { id: folder.id, entry, source };
  const vue = [...folder.files.keys()].some((name) => name.endsWith('.vue')) && hasModule(source);
  if (hasModule(source)) {
    if (location.protocol === 'file:') throw new Error('此目录有模块入口。请从本地编译版打开工具后重新导入。');
    const response = await fetch('/compile', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry, files: [...folder.files.values()] }),
    });
    const result = await response.json() as { html?: string; sites?: Sample['vue']; error?: string };
    if (!response.ok || !result.html) throw new Error(result.error || '无法编译该目录');
    return { name: folder.name + ' / ' + entry, note: vue ? 'Vue 工程 · Ctrl 操作后可编辑已映射元素' : '模块目录 · 动态节点按源码定位开放', mode: vue ? 'vue' : 'static', html: result.html, folder: project, vue: result.sites };
  }
  return { name: folder.name + ' / ' + entry, note: '本机目录 · ' + entry, mode: 'static', html: packedFolderHtml(folder, entry), folder: project };
}

function sourceOrderSites(sample: Sample, ids: string[]) {
  if (ids.length < 2 || new Set(ids).size !== ids.length) return;
  const sites = ids.flatMap((id) => {
    const target = sample.vue?.[id];
    return target?.sortable ? [{ id, file: target.file, ...target.sortable }] : [];
  }).sort((a, b) => a.position - b.position);
  const first = sites[0];
  if (sites.length !== ids.length || sites.some((site, index) =>
    site.file !== first.file || site.parent !== first.parent || site.position !== first.position + index)) return;
  return sites;
}

type FileEdit = { start: number; end: number; value: string };
function applyFileEdits(text: string, edits: FileEdit[], origin = 0) {
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start - origin) + edit.value + text.slice(edit.end - origin);
  }
  return text;
}
function editedSfcFiles(folder: Folder, sample: Sample, state: EditState) {
  const changes = new Map<string, FileEdit[]>();
  function change(file: string, start: number, end: number, value: string) {
    const previous = changes.get(file) ?? [];
    previous.push({ start, end, value });
    changes.set(file, previous);
  }
  function escapeXml(value: string) {
    return value.replace(/[&<>"{}]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '{': '&#123;', '}': '&#125;' })[character]!);
  }
  for (const [id, patch] of Object.entries(state.elements)) {
    const target = sample.vue?.[id];
    if (!target) continue;
    const prior = folder.files.get(target.file)?.data;
    if (!prior || prior.slice(target.open - target.original.length - 1, target.open) !== '<' + target.original) continue;
    const updated = (styleKeys.filter((key) => patch.styles?.[key]).map((key) => [key, safeStyle(key, patch.styles![key]!)]) as [string, string | undefined][])
      .filter(([, value]) => value !== undefined);
    if (patch.hidden) updated.push(['display', 'none!important']);
    if (!target.boundStyle && updated.length) {
      const css = document.createElement('div').style;
      css.cssText = target.style?.value ?? '';
      for (const [key, value] of updated) {
        css.setProperty(key, value!.replace(/!important$/, ''), value!.endsWith('!important') ? 'important' : '');
      }
      const value = `style="${escapeXml(css.cssText)}"`;
      if (target.style) change(target.file, target.style.start, target.style.end, value);
      else change(target.file, target.open, target.open, ' ' + value);
    }
    if (target.text.length === 1 && patch.texts && Object.keys(patch.texts).length === 1) {
      const loc = target.text[0];
      const existing = prior.slice(loc.start, loc.end);
      change(target.file, loc.start, loc.end, (existing.match(/^\s*/)?.[0] ?? '') + escapeXml(Object.values(patch.texts)[0]) + (existing.match(/\s*$/)?.[0] ?? ''));
    }
  }
  const groups = Object.values(state.orders).flatMap((order) => {
    const sites = sourceOrderSites(sample, order.original);
    if (!sites || order.current.length !== sites.length || new Set(order.current).size !== sites.length
      || !order.current.every((id) => order.original.includes(id))) return [];
    return [{ sites, current: order.current, length: sites.at(-1)!.end - sites[0].start }];
  }).sort((a, b) => a.length - b.length);
  for (const { sites, current } of groups) {
    const file = sites[0].file;
    const source = folder.files.get(file)?.data;
    if (!source) continue;
    const edits = changes.get(file) ?? [];
    const consumed = new Set<FileEdit>();
    const snippets = new Map(sites.map((site) => {
      const contained = edits.filter((edit) => edit.start >= site.start && edit.end <= site.end && edit.start < site.end);
      contained.forEach((edit) => consumed.add(edit));
      return [site.id, applyFileEdits(source.slice(site.start, site.end), contained, site.start)];
    }));
    changes.set(file, [...edits.filter((edit) => !consumed.has(edit)), ...sites.map((site, index) =>
      ({ start: site.start, end: site.end, value: snippets.get(current[index])! }))]);
  }
  const edited = new Map(folder.files);
  for (const [file, edits] of changes) {
    edited.set(file, { path: file, data: applyFileEdits(edited.get(file)!.data, edits) });
  }
  return edited;
}

function folderZip(folder: Folder, entries: Sample[], active: Sample, state: EditState) {
  const pages = [...entries.filter((sample) => sample !== active), active].filter((sample) => sample.folder?.id === folder.id);
  const vueTargets: NonNullable<Sample['vue']> = {};
  const vueState = cleanState();
  for (const sample of pages) {
    if (sample.mode !== 'vue') continue;
    Object.assign(vueTargets, sample.vue);
    const changes = sample === active ? state : stored<EditState>(keyFor(sample));
    if (changes) {
      Object.assign(vueState.elements, changes.elements);
      for (const [key, order] of Object.entries(changes.orders)) {
        for (const [existingKey, existing] of Object.entries(vueState.orders)) {
          if (existing.current.some((id) => order.current.includes(id))) delete vueState.orders[existingKey];
        }
        vueState.orders[key] = order;
      }
    }
  }
  const files = editedSfcFiles(folder, { ...active, vue: vueTargets }, vueState);
  for (const sample of pages) {
    if (sample.folder?.id !== folder.id) continue;
    const changes = sample === active ? state : stored<EditState>(keyFor(sample));
    if (!changes) continue;
    const entry = sample.folder.entry;
    if (sample.mode === 'vue') {
      const vars = Object.entries(changes.variables).filter(([key, value]) => variableName.test(key) && acceptedVariableValue(value));
      if (vars.length || Object.keys(changes.tokenEdits ?? {}).length) {
        const doc = documentFor(files.get(entry)!.data);
        for (const [name, value] of vars) doc.documentElement.style.setProperty(name, value, 'important');
        writeFolderVariables(files, doc, changes.tokenEdits);
        files.set(entry, { path: entry, data: serialize(doc) });
      }
    } else if (Object.keys(changes.elements).length || Object.keys(changes.orders).length || Object.keys(changes.variables).length || Object.keys(changes.tokenEdits ?? {}).length) {
      const doc = documentFor(sample.folder.source);
      writeFolderVariables(files, doc, changes.tokenEdits);
      files.set(entry, { path: entry, data: renderArtifact({ ...sample, html: serialize(doc) }, { ...changes, tokenEdits: undefined }, 'export') });
    }
  }
  const encoder = new TextEncoder();
  const encoded = Object.fromEntries([...files].map(([name, file]) => [
    name, file.binary ? Uint8Array.from(atob(file.data), (character) => character.charCodeAt(0)) : encoder.encode(file.data),
  ]));
  return fflate.zipSync(encoded, { level: 0 });
}

function writeFolderVariables(files: Map<string, FolderFile>, doc: Document, edits: EditState['tokenEdits']) {
  if (!edits) return;
  const applied = applyVariableEdits(doc, edits, indexed(doc));
  const fallback: string[] = [];
  function changeCss(text: string, edit: VariableEdit) {
    const scope = { sheet: '' };
    return replaceCssDefinitions(text, cssDeclarations(text, scope), [edit], true);
  }
  for (const [id, edit] of Object.entries(edits)) {
    if (applied.has(id) || !cleanCssValue(edit.value)) continue;
    const { address } = edit;
    const file = address.file && files.get(address.file);
    let written = false;
    if (file && address.block !== undefined && /\.vue$/i.test(file.path)) {
      let block = 0;
      const data = file.data.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (whole, open, css, close) => {
        if (block++ !== address.block) return whole;
        const result = changeCss(css, edit);
        written = !!result.count;
        return open + result.text + close;
      });
      if (written) files.set(file.path, { ...file, data });
    } else if (file && /\.css$/i.test(file.path) && !address.media) {
      const result = changeCss(file.data, edit);
      if (result.count) {
        files.set(file.path, { ...file, data: result.text });
        written = true;
      }
    }
    if (!written && !address.inline && !address.media) {
      // Flattened @imports can remove the nested file's name from the preview.
      // Only write elsewhere when the declaration has exactly one source match.
      const unique = [...files.values()].filter(({ path }) => /\.css$/i.test(path)).flatMap((candidate) => {
        const result = changeCss(candidate.data, edit);
        return result.count ? [{ ...candidate, data: result.text }] : [];
      });
      if (unique.length === 1) {
        files.set(unique[0].path, unique[0]);
        written = true;
      }
    }
    if (!written) {
      const declaration = `${address.selector}{${address.name}:${edit.value}${address.important || address.inline ? ' !important' : ''};}`;
      const scopes = [...(address.media ? ['@media ' + address.media] : []), ...address.contexts];
      fallback.push(scopes.reduceRight((rule, scope) => `${scope}{${rule}}`, declaration));
    }
  }
  if (fallback.length) {
    const style = doc.createElement('style');
    style.textContent = fallback.join('\n').replace(/<\/style/gi, '<\\/style');
    doc.head.append(style);
  }
}
