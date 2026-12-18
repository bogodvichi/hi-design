// These functions also run inside the standalone document. Keep them closure-free.
type WithDisplay = { display?: { steps: {
  kind?: string; trigger?: { key?: unknown }; container?: { key?: unknown; selector?: string };
}[] } };
type Position = {
  anchorId?: string;
  homePoint?: unknown;
  artifactAnchor?: WithDisplay & { sourceRevision?: string; target?: { tag: string; selector?: string }; imageRevision?: string };
  reference?: { unresolved?: WithDisplay };
};
type FocusResult = {
  locationReason?: string;
  locationKind?: string;
  anchorUnavailable?: boolean;
  homeRequired?: boolean;
  hidden?: boolean;
};

export type CommentPreviewState<T> = {
  visible: string | null;
  pending: string | null;
  frames?: string[];
  focus: { id: string; comment: T; homeOnly: boolean; mountedOnly?: boolean } | null;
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
  let native = false;
  function identity(comment: T) {
    const { anchorId, artifactAnchor } = comment.position;
    return anchorId && artifactAnchor?.sourceRevision
      ? JSON.stringify([comment.id, anchorId, artifactAnchor.sourceRevision]) : undefined;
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

  function request(comment: T, stage?: 'locate' | 'home', mounted?: string) {
    stop();
    const id = host.requestId();
    const { position } = comment;
    const display = position.artifactAnchor?.display ?? position.reference?.unresolved?.display;
    const timeout = (position.homePoint ? 7200 : 4400) + 2400 * (display?.steps.length ?? 0);
    timer = setTimeout(() => {
      if (state.focus?.id !== id) return;
      if (mounted) {
        recent.delete(mounted);
        return request(comment);
      }
      if (host.canReplay(comment) && position.homePoint && stage !== 'home') return request(comment, 'home');
      cancel();
      host.timedOut(comment);
    }, mounted ? 750 : timeout);
    publish({ visible: state.visible, pending: mounted ?? (stage ? id : null),
      focus: { id, comment, homeOnly: stage === 'home', ...(mounted ? { mountedOnly: true } : {}) } });
  }

  function cancel() {
    if (!state.focus) return;
    stop();
    publish({ visible: state.visible, pending: null, focus: null });
  }

  return {
    get focus() { return state.focus; },
    start(comment: T, options: { recovered: boolean; native?: boolean }) {
      native = Boolean(options.native);
      if (native) recent.clear();
      const key = identity(comment);
      if (key && host.canReplay(comment) && !(state.visible && recent.get(state.visible)?.includes(key))) {
        for (const [frame, keys] of recent) {
          if (frame !== state.visible && keys.includes(key)) return request(comment, undefined, frame);
        }
      }
      const anchor = comment.position.artifactAnchor;
      const steps = anchor?.display?.steps;
      const entry = steps?.length === 1 ? steps[0] : undefined;
      // A keyed opener and dialog can be checked in the mounted document.
      // Keep staged replay for ambiguous entries and blocked views.
      const reuse = !options.native && entry?.kind === 'dialog' && (
        (anchor?.target?.tag === 'img' && anchor.imageRevision)
        || (entry.trigger?.key && entry.container?.key && anchor?.target?.selector
          && entry.container.selector === anchor.target.selector)
      );
      const clean = !state.visible && options.recovered && !reuse && host.canReplay(comment);
      request(comment, clean ? 'locate' : undefined);
    },
    result(id: string | undefined, commentId: string | null, data: FocusResult, valid: boolean) {
      const { focus, pending, visible } = state;
      if (!focus || focus.id !== id || focus.comment.id !== commentId) return false;
      const { comment, homeOnly } = focus;
      const { position } = comment;
      if (focus.mountedOnly && pending && (!valid || data.hidden || data.locationKind !== 'exact')) {
        recent.delete(pending);
        request(comment);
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
      const confirmed = pending && valid && !data.hidden ? pending : visible;
      const key = identity(comment);
      if (!native && confirmed && key && valid && !data.hidden && data.locationKind === 'exact') {
        // Opening a modal changes the usable branch even if the original DOM survives behind it.
        const popup = position.artifactAnchor?.display?.steps.some(step => step.kind !== 'view');
        const keys = popup ? [] : recent.get(confirmed) ?? [];
        recent.delete(confirmed);
        recent.set(confirmed, [key, ...keys.filter(value => value !== key)].slice(0, 8));
        if (recent.size > 4) recent.delete(recent.keys().next().value!);
      }
      publish({ visible: confirmed, pending: null, focus: null });
      return true;
    },
    cancel,
    reset(keepFocus = false) {
      if (!state.visible && !state.focus) return;
      recent.clear();
      if (!keepFocus) stop();
      publish({ visible: null, pending: null, focus: keepFocus ? state.focus : null });
    },
  };
}

export function commentFocusLabel(result: FocusResult) {
  if (result.locationKind === 'exact' || result.locationKind === 'historical') return null;
  if (result.locationReason === 'targetRemoved') return 'anchorTargetRemoved';
  if (result.locationKind === 'reference') return 'anchorReferenceArea';
  return result.locationKind === 'text' || result.hidden || result.anchorUnavailable ? 'anchorUnavailable' : null;
}

type Fingerprint = { tag: string; selector: string; text?: string };
type SavedPosition = {
  anchorId?: string;
  artifactAnchor?: { target: Fingerprint; scope?: unknown; display?: unknown; sourceRevision: string };
  reference?: {
    fingerprint?: Fingerprint;
    view: unknown;
    ancestorChain?: { identity: Fingerprint }[];
    unresolved?: { sourceRevision: string; display?: unknown; reason?: string };
  };
  homePoint?: unknown;
};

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

export function recoveredCommentDisplayKey(previewKey: string, comment: { id: string; position: SavedPosition }) {
  const { anchorId, reference } = comment.position;
  return `od-comment-display:${JSON.stringify([previewKey, comment.id, anchorId ?? reference?.fingerprint])}`;
}

// Shared by the task viewer and the standalone share document. The host
// checks authorship and the active focus request before proposing a repair.
export function commentTargetRecovery<Region>(
  comment: { parentId?: string; elementId: string; position: {
    anchorId?: string; pageId?: string; contentPoint?: { region?: unknown; containerSelector?: string };
    reference?: { unresolved?: { reason?: string; sourceRevision: string } };
  } },
  located: { anchorId?: string; contentPoint?: { region?: Region };
    artifactAnchor?: { sourceRevision: string; target: { tag?: string; childTags?: string; resourceHash?: string } } },
) {
  const saved = comment.position;
  if (comment.parentId || saved.anchorId) return;
  const { anchorId, artifactAnchor, contentPoint } = located;
  if (comment.elementId.startsWith('pin-') && saved.pageId && !saved.reference
    && saved.contentPoint && !saved.contentPoint.containerSelector && !saved.contentPoint.region && contentPoint?.region) {
    return { pageId: saved.pageId, region: contentPoint.region };
  }
  const pending = saved.reference?.unresolved;
  if (anchorId && artifactAnchor?.target?.tag === 'img' && artifactAnchor.target.resourceHash
    && pending?.reason === 'targetInsufficient' && pending.sourceRevision === artifactAnchor.sourceRevision) {
    return { anchorId, sourceRevision: artifactAnchor.sourceRevision, resourceHash: artifactAnchor.target.resourceHash };
  }
  if (anchorId && artifactAnchor?.target?.childTags && pending && !pending.reason
    && pending.sourceRevision === artifactAnchor.sourceRevision) {
    return { anchorId, sourceRevision: artifactAnchor.sourceRevision, childTags: artifactAnchor.target.childTags };
  }
}

export function recoveredCommentEvidence(comment: { position: SavedPosition; selector: string }, recovery: {
  anchorId?: string; sourceRevision?: string; imageRevision?: string; display?: unknown;
}) {
  const { anchorId, artifactAnchor, reference } = comment.position;
  if (reference?.unresolved?.reason || !recovery || !/^auto_[0-9a-f]{16}$/.test(recovery.anchorId ?? '')
    || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(recovery.sourceRevision ?? '')) return;
  if (anchorId ? !artifactAnchor || artifactAnchor.display || anchorId !== recovery.anchorId
    || artifactAnchor.sourceRevision !== recovery.sourceRevision : !comment.position.homePoint || !reference) return;
  const saved = anchorId ? artifactAnchor : {
    target: reference?.fingerprint, view: reference?.view, sourceRevision: recovery.sourceRevision,
  };
  const display = recovery.display as { steps?: { kind: string; container?: Fingerprint }[]; view?: { hash?: string } };
  const steps = display?.steps;
  if (!Array.isArray(steps) || steps.length > 16 || typeof display.view?.hash !== 'string'
    || !steps.some(step => step?.kind === 'dialog')) return;
  const last = steps.at(-1);
  if (!anchorId && (!reference?.fingerprint || reference.fingerprint.selector !== last?.container?.selector)) {
    const scope = reference?.ancestorChain?.find(entry => entry.identity?.selector === last?.container?.selector)?.identity;
    if (!scope?.text || scope.tag !== last?.container?.tag || last?.kind !== 'dialog'
      || !comment.selector.startsWith(scope.selector + ' > ')) return;
    if (reference?.fingerprint) {
      if (reference.unresolved?.display || reference.unresolved?.sourceRevision !== recovery.sourceRevision
        || reference.fingerprint.selector !== comment.selector) return;
      return { anchorId: recovery.anchorId, artifactAnchor: { ...saved, scope, display } };
    }
    if (!/ > img:nth-of-type\(\d+\)$/.test(comment.selector)
      || !/^\d{1,12}:[0-9a-f]{1,8}$/.test(recovery.imageRevision ?? '')) return;
    return { anchorId: recovery.anchorId, artifactAnchor: {
      ...saved, target: { tag: 'img', selector: comment.selector, text: 'img' }, scope, imageRevision: recovery.imageRevision, display,
    } };
  }
  if (!artifactAnchor?.scope && (last?.kind !== 'dialog' || last.container?.selector !== saved?.target?.selector
    || last.container?.tag !== saved?.target?.tag)) return;
  return { anchorId: recovery.anchorId, artifactAnchor: { ...saved, display } };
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
