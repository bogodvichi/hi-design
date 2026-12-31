// These functions also run inside the standalone document. Keep them closure-free.
// Place the 36px avatar independently of its verified target. Leave enough
// space for one hovered (44px) avatar next to a resting one.
export function createCommentPinLayout(width: number, height: number, spacing = 40) {
  const placed: { x: number; y: number }[] = [];
  return (x: number, y: number) => {
    const available = (a: number, b: number) =>
      placed.every(p => (a - p.x) ** 2 + (b - p.y) ** 2 >= spacing ** 2);
    let point = { x, y };
    if (!available(x, y)) {
      const margin = spacing / 2;
      // Try the adjacent slots first, expanding around the original point.
      search: for (let ring = 1; ring <= placed.length; ring++) {
        const steps = 8 * ring;
        for (let i = 0; i < steps; i++) {
          const angle = i * 2 * Math.PI / steps;
          const a = x + Math.round(Math.cos(angle) * ring) * spacing;
          const b = y + Math.round(Math.sin(angle) * ring) * spacing;
          if (a < margin || a > width - margin || b < margin || b > height - margin || !available(a, b)) continue;
          point = { x: a, y: b };
          break search;
        }
      }
    }
    placed.push(point);
    return point;
  };
}

// Both the editor and the standalone preview position the thread in viewport
// coordinates. Keep the preferred corner order for equally clear placements.
export function placeCommentPopover(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  bounds: { width: number; height: number; scrollLeft?: number; scrollTop?: number },
  pins: readonly { x: number; y: number }[],
) {
  const pad = 14, gap = 6, radius = 18;
  const x = Math.max(0, bounds.scrollLeft ?? 0), y = Math.max(0, bounds.scrollTop ?? 0);
  const right = x + bounds.width - pad, bottom = y + (bounds.height || Infinity) - pad;
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));
  const candidates = [];
  for (const below of [true, false]) {
    for (const after of [true, false]) {
      const width = (after ? right - anchor.x : anchor.x - x - pad) - gap;
      const height = below ? bottom - anchor.y : anchor.y - y - pad;
      const left = clamp(after ? anchor.x + gap : anchor.x - gap - size.width, x + pad, right - size.width);
      let top = clamp(below ? anchor.y : anchor.y - size.height, y + pad, bottom - size.height);
      // Slide along the active pin if its neighbours leave room between them.
      const adjacent = pins.filter(pin => pin.x >= left && pin.x <= left + size.width);
      let above = -Infinity, belowPin = Infinity;
      for (const pin of adjacent) {
        if (pin.y < anchor.y) above = Math.max(above, pin.y);
        else belowPin = Math.min(belowPin, pin.y);
      }
      const min = Math.max(y + pad, anchor.y - size.height);
      const max = Math.min(bottom - size.height, anchor.y);
      // In tight gaps preserve the clickable centers before the avatar edges.
      const clearance = Math.min(radius, (belowPin - above - size.height) / 2, max - above, belowPin - size.height - min);
      if (min <= max && clearance > 0) {
        top = clamp(top, Math.max(min, above + clearance), Math.min(max, belowPin - size.height - clearance));
      }
      const covered = adjacent.filter(pin => pin.y >= top && pin.y <= top + size.height).length;
      const area = Math.max(0, Math.min(size.width, width)) * Math.max(0, Math.min(size.height, height));
      candidates.push({ left, top, area, covered });
    }
  }
  const best = candidates.reduce((a, b) => b.area > a.area || b.area === a.area && b.covered < a.covered ? b : a);
  return { left: best.left, top: best.top };
}

type WithDisplay = { display?: { steps: {
  kind?: string; trigger?: { key?: unknown }; container?: { key?: unknown; selector?: string };
}[] } | undefined };
type Position = {
  replay?: { child?: Position['replay']; sourceRevision?: string; view?: string; steps: unknown[]; target?: { tag: string } };
  anchorId?: string;
  pageId?: string;
  homePoint?: unknown;
  artifactAnchor?: WithDisplay & { sourceRevision?: string; target?: { tag: string; selector?: string }; imageRevision?: string };
  reference?: { unresolved?: WithDisplay & { candidate?: WithDisplay['display'] } };
};
type ReplayAttempt = 'observed' | 'full';
type FocusResult = {
  retryReplay?: ReplayAttempt;
  locationReason?: string;
  locationKind?: string;
  pageId?: string;
  anchorUnavailable?: boolean;
  frameLocated?: boolean;
  homeRequired?: boolean;
  hidden?: boolean;
};

export type CommentPreviewState<T> = {
  visible: string | null;
  pending: string | null;
  pendingOriginal?: boolean;
  frames?: string[];
  focus: { id: string; comment: T; homeOnly: boolean; mountedOnly?: boolean; reuseNavigation?: boolean; replayAttempt?: ReplayAttempt } | null;
};

// Serialized into the standalone preview too. A null visible id means the
// original document, which stays mounted even while a replay is visible.
export function createCommentPreviewLifecycle<T extends { id: string; position: Position }>(host: {
  requestId(): string;
  canReplay(comment: T): boolean;
  render(state: CommentPreviewState<T>): void;
  abort(id: string): void;
  timedOut(comment: T): void;
}) {
  let state: CommentPreviewState<T> = { visible: null, pending: null, focus: null };
  let timer: ReturnType<typeof setTimeout>;

  // Keep at most three recently verified replays alongside the visible one.
  // Never reorder mounted iframes: moving a frame reloads its document.
  const recent = new Map<string, string[]>();
  const frameSources = new Map<string, string>();
  const frameComments = new Map<string, string>();
  const frameViews = new Map<string, string>();
  const pickedFrames = new Map<string, string | null>();
  const candidates = new Set<string | null>();
  let native = false;
  // Single-page apps can share a source and URL across distinct tabs and dialogs.
  // This only selects a candidate frame. The bridge still verifies the target.
  function actionCount(position: Position) {
    let total = 0;
    let replay = position.replay;
    for (let depth = 0; replay && depth <= 8; depth++, replay = replay.child) total += replay.steps.length;
    return total;
  }
  function viewKey(pageId: string | undefined, position: Position) {
    if (pageId) return 'page:' + pageId;
    return position.replay?.view ? 'view:' + position.replay.view : undefined;
  }
  function forgetFrame(frame: string) {
    for (const [id, source] of pickedFrames) if (source === frame) pickedFrames.delete(id);
    recent.delete(frame);
    frameSources.delete(frame);
    frameComments.delete(frame);
    frameViews.delete(frame);
  }
  function identity(comment: T) {
    const { anchorId, artifactAnchor, replay } = comment.position;
    const revision = artifactAnchor?.sourceRevision ?? replay?.sourceRevision;
    return revision && (anchorId || replay?.view)
      ? JSON.stringify([comment.id, anchorId, revision, replay?.view]) : undefined;
  }
  function publish(next: CommentPreviewState<T>) {
    const frames = (state.frames ?? []).filter(id => recent.has(id) || id === next.visible || id === next.pending);
    if (next.pending && !frames.includes(next.pending)) frames.push(next.pending);
    if (frames.length) next.frames = frames;
    state = next;
    host.render(next);
  }

  function stop() {
    clearTimeout(timer);
    if (state.focus) host.abort(state.focus.id);
  }

  function checkNext(comment: T) {
    const next = candidates.values().next();
    if (next.done) return request(comment, comment.position.replay ? 'home' : undefined);
    candidates.delete(next.value);
    request(comment, 'reuse', next.value);
  }

  function request(comment: T, stage?: 'locate' | 'home' | 'reuse', mounted?: string | null, replayAttempt?: ReplayAttempt) {
    stop();
    const id = host.requestId();
    const { position } = comment;
    const mountedOnly = stage === 'reuse';
    const unresolved = position.reference?.unresolved;
    if (!stage && (actionCount(position) || unresolved?.candidate || unresolved?.display)
      && host.canReplay(comment)) stage = 'home';
    const pending = mountedOnly
      ? (mounted === state.visible ? null : mounted ?? null)
      : (stage ? id : null);
    const display = position.artifactAnchor?.display ?? unresolved?.display ?? unresolved?.candidate;
    const reuseNavigation = mountedOnly && mounted && mounted === state.visible && !native
      && position.replay?.target?.tag === 'iframe';
    // An independent child can require a fresh document. Original and parked
    // previews only need the short read-only probe.
    const reuseTimeout = reuseNavigation && display?.steps.length === 1 && display.steps[0]?.kind === 'dialog' ? 6000 : 750;
    const timeout = (position.homePoint ? 7200 : 4400) + 2400 * (position.replay ? actionCount(position) : display?.steps.length ?? 0);
    timer = setTimeout(() => {
      if (state.focus?.id !== id) return;
      if (mountedOnly) {
        if (pending) forgetFrame(pending);
        return checkNext(comment);
      }
      if (host.canReplay(comment) && position.homePoint && stage !== 'home') return request(comment, 'home');
      cancel();
      host.timedOut(comment);
    }, mountedOnly ? reuseTimeout : timeout);
    publish({ visible: state.visible, pending,
      ...(mounted === null && state.visible ? { pendingOriginal: true } : {}),
      focus: { id, comment, homeOnly: stage === 'home', ...(replayAttempt && { replayAttempt }),
        ...(mountedOnly ? { mountedOnly: true } : {}),
        ...(reuseNavigation ? { reuseNavigation: true } : {}) } });
  }

  function cancel() {
    if (!state.focus) return;
    stop();
    publish({ visible: state.visible, pending: null, focus: null });
  }

  return {
    get focus() { return state.focus; },
    savedPick(id: string, port: MessagePort, frame: string | null) {
      port.postMessage(id);
      port.close();
      if (!frame || state.frames?.includes(frame)) pickedFrames.set(id, frame);
    },
    start(comment: T, options: { native?: boolean; visibleTarget?: boolean } = {}) {
      native = Boolean(options.native);
      if (native) {
        recent.clear();
        frameSources.clear();
        frameComments.clear();
        frameViews.clear();
      }
      candidates.clear();
      if (!host.canReplay(comment)) return request(comment);
      const { position } = comment;
      const key = identity(comment);
      const sourceRevision = position.artifactAnchor?.sourceRevision ?? position.replay?.sourceRevision;
      const view = viewKey(position.pageId, position);
      const current = state.visible;
      // The original click may have no unique durable anchor. Ask its live
      // document before considering another cached view or starting a replay.
      const picked = pickedFrames.get(comment.id);
      if (picked !== undefined && (!native || picked === current)) candidates.add(picked);
      const compatible = current && sourceRevision && frameSources.get(current) === sourceRevision
        && (!view || frameViews.get(current) === view) && frameComments.get(current) !== comment.id;
      const checkOriginal = !current && position.replay?.sourceRevision && (actionCount(position) || recent.size);
      if (position.replay && (options.visibleTarget || checkOriginal || current && key && recent.get(current)?.includes(key))) {
        candidates.add(current);
      }
      for (const [frame, keys] of recent) {
        if (frame !== current && key && keys.includes(key)) candidates.add(frame);
      }
      if (position.replay && compatible) candidates.add(current);
      if (sourceRevision && view) {
        for (const frame of recent.keys()) {
          if (frame !== current && frameSources.get(frame) === sourceRevision && frameViews.get(frame) === view) {
            candidates.add(frame);
          }
        }
      }
      // The original has no replay id or recorded view. Only an exact,
      // action-free check can promote it back to the visible document.
      if (current && position.replay?.sourceRevision) candidates.add(null);
      if (candidates.size) return checkNext(comment);
      request(comment);
    },
    result(id: string | undefined, commentId: string | null, data: FocusResult, valid: boolean) {
      const { focus, pending, visible } = state;
      if (!focus || focus.id !== id || focus.comment.id !== commentId) return false;
      const { comment, homeOnly } = focus;
      const { position } = comment;
      if (focus.mountedOnly && (!valid || data.hidden || data.locationKind !== 'exact')) {
        if (pending) forgetFrame(pending);
        checkNext(comment);
        return false;
      }
      // Each fallback gets a fresh document. A frame may only advance to a
      // later recorded route, never restart the same attempt or supply actions.
      const retry = data.retryReplay;
      if (pending && !focus.mountedOnly && actionCount(position) && host.canReplay(comment)
        && (!valid || data.hidden || data.locationKind !== 'exact')
        && ((retry === 'observed' && !focus.replayAttempt) || (retry === 'full' && focus.replayAttempt !== 'full'))) {
        request(comment, 'home', undefined, retry);
        return false;
      }
      if (!homeOnly && host.canReplay(comment) && (position.homePoint || position.artifactAnchor)) {
        if (!pending && data.locationReason === 'blockedByOverlay') {
          request(comment, 'locate');
          return false;
        }
        if (position.homePoint && (data.homeRequired || data.hidden)) {
          request(comment, 'home');
          return false;
        }
      }
      clearTimeout(timer);
      const confirmed = state.pendingOriginal ? null : pending && (valid && !data.hidden || data.frameLocated) ? pending : visible;
      const key = identity(comment);
      const sourceRevision = position.artifactAnchor?.sourceRevision ?? position.replay?.sourceRevision;
      if (confirmed && sourceRevision && valid && !data.hidden && data.locationKind === 'exact') {
        frameSources.set(confirmed, sourceRevision);
        frameComments.set(confirmed, comment.id);
        const view = viewKey(data.pageId, comment.position);
        if (view) frameViews.set(confirmed, view);
        else frameViews.delete(confirmed);
      }
      if (!native && confirmed && key && valid && !data.hidden && data.locationKind === 'exact') {
        // Opening a modal changes the usable branch even if the original DOM survives behind it.
        const popup = position.artifactAnchor?.display?.steps.some(step => step.kind !== 'view');
        const keys = popup ? [] : recent.get(confirmed) ?? [];
        recent.delete(confirmed);
        recent.set(confirmed, [key, ...keys.filter(value => value !== key)].slice(0, 8));
        if (recent.size > 4) forgetFrame(recent.keys().next().value!);
      }
      publish({ visible: confirmed, pending: null, focus: null });
      return true;
    },
    cancel,
    reset(keepFocus = false) {
      pickedFrames.clear();
      if (!state.visible && !state.focus && !state.frames?.length) return;
      candidates.clear();
      recent.clear();
      frameSources.clear();
      frameComments.clear();
      frameViews.clear();
      if (!keepFocus) stop();
      publish({ visible: null, pending: null, focus: keepFocus ? state.focus : null });
    },
  };
}

export function commentFocusLabel(result: FocusResult) {
  if (result.locationKind === 'exact' || result.locationKind === 'historical') return null;
  if (result.frameLocated) return null;
  if (result.locationReason === 'targetRemoved') return 'anchorTargetRemoved';
  if (result.locationKind === 'reference') return 'anchorReferenceArea';
  return result.locationKind === 'text' || result.hidden || result.anchorUnavailable ? 'anchorUnavailable' : null;
}

// Also runs in the self-contained preview document.
export function installCommentCardTooltips(panel: HTMLElement) {
  let dismiss: (() => void) | undefined;
  function show(event: PointerEvent | FocusEvent) {
    if ('pointerType' in event && event.pointerType === 'touch') return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('button, a, input, label')) { dismiss?.(); return; }
    const card = target.closest<HTMLElement>('[data-comment-card]');
    const copy = card?.querySelector<HTMLElement>('.comment-card-copy');
    if (!card || !copy || copy.scrollHeight <= copy.clientHeight) return;
    if (event.type === 'focusin' && !card.matches(':focus-visible')) return;

    dismiss?.();
    const tip = document.createElement('div');
    tip.className = 'od-tooltip-layer comment-full-text';
    tip.setAttribute('role', 'tooltip');
    tip.textContent = copy.textContent;
    (document.fullscreenElement || document.body).appendChild(tip);
    const rect = card.getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = rect.left - width;
    const above = rect.top > innerHeight - rect.bottom;
    if (left < 8) tip.style.maxHeight = Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 8) + 'px';
    const top = left >= 8 ? (rect.top + rect.bottom - tip.offsetHeight) / 2
      : above ? rect.top - tip.offsetHeight : rect.bottom;
    tip.style.left = (left >= 8 ? left : Math.max(8, Math.min(rect.left, innerWidth - width - 8))) + 'px';
    tip.style.top = Math.max(8, Math.min(top, innerHeight - tip.offsetHeight - 8)) + 'px';

    const events = new AbortController();
    const options = { signal: events.signal };
    const hide = () => {
      events.abort();
      tip.remove();
      dismiss = undefined;
    };
    dismiss = hide;
    const leave = (e: MouseEvent) => {
      if (e.relatedTarget instanceof Node && (card.contains(e.relatedTarget) || tip.contains(e.relatedTarget))) return;
      hide();
    };
    card.addEventListener('pointerleave', leave, options);
    tip.addEventListener('pointerleave', leave, options);
    card.addEventListener('focusout', hide, options);
    card.addEventListener('pointerdown', hide, options);
    panel.addEventListener('scroll', hide, { ...options, capture: true });
    window.addEventListener('resize', hide, options);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); }, options);
  }
  panel.addEventListener('pointerover', show);
  panel.addEventListener('focusin', show);
  return () => {
    dismiss?.();
    panel.removeEventListener('pointerover', show);
    panel.removeEventListener('focusin', show);
  };
}

type Thread = {
  id: string; parentId?: string; rootCommentId?: string; filePath: string;
  status: string; note: string; authorMemberId?: string;
  createdAt: number; updatedAt: number; sortKey?: number;
};

export function visibleCommentThreads<T extends Thread>(
  comments: readonly T[], replies: readonly T[],
  options: {
    searchQuery: string; sortMode: 'newest' | 'oldest'; resolvedOnly: boolean;
    relatedMemberId?: string | null; author: (comment: T) => string;
    number: (comment: T) => number | undefined; target: (comment: T) => string;
  },
) {
  const query = options.searchQuery.trim().toLowerCase();
  const member = options.relatedMemberId?.trim().toLowerCase();
  const related = new Set<string>();
  if (member) {
    for (const reply of replies) {
      if (reply.parentId && reply.authorMemberId?.trim().toLowerCase() === member) {
        related.add(reply.rootCommentId || reply.parentId);
      }
    }
  }
  const visible = comments.filter(comment => {
    if (comment.parentId || (comment.status === 'resolved') !== options.resolvedOnly) return false;
    if (member && !related.has(comment.id) && comment.authorMemberId?.trim().toLowerCase() !== member) return false;
    if (!query) return true;
    const number = options.number(comment);
    const location = [number === undefined ? '' : '#' + number, comment.filePath, options.target(comment)].filter(Boolean).join(' · ');
    return [comment.note, options.author(comment), location].some(value => value?.toLowerCase().includes(query));
  });
  return visible.sort((a, b) => {
    const left = a.sortKey ?? Math.max(a.createdAt || 0, a.updatedAt || 0);
    const right = b.sortKey ?? Math.max(b.createdAt || 0, b.updatedAt || 0);
    return options.sortMode === 'oldest' ? left - right : right - left;
  });
}

export function formatCommentTime(ts: number): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = [date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]
    .map(value => String(value).padStart(2, '0'));
  return `${date.getFullYear()}/${parts[0]}/${parts[1]} ${parts[2]}:${parts[3]}`;
}

type CommentPermissions = {
  readOnly?: boolean;
  canCreate?: boolean;
  canReply?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  canChangeStatus?: boolean;
  canSend?: boolean;
  canReorder?: boolean;
  multipleFiles?: boolean;
};

// A per-comment grant can narrow the host's capabilities, never expand them.
export function commentCapabilities(host: CommentPermissions, grant?: CommentPermissions) {
  const writable = !host.readOnly;
  return {
    canCreate: writable && !!host.canCreate,
    canReply: writable && !!host.canReply,
    canEdit: writable && !!host.canEdit && (!grant || !!grant.canEdit),
    canDelete: writable && !!host.canDelete && (!grant || !!grant.canDelete),
    canChangeStatus: writable && !!host.canChangeStatus && (!grant || !!grant.canChangeStatus),
    canSend: writable && !!host.canSend && (!grant || !!grant.canSend),
    canReorder: writable && !!host.canReorder,
    multipleFiles: !!host.multipleFiles,
  };
}
