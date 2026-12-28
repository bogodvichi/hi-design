import { describe, expect, it, vi } from 'vitest';
import { createCommentPreviewLifecycle } from '@open-design/preview-comments';
import {
  buildBoardCommentAttachments,
  buildVisualAnnotationAttachment,
  commentSnapshotOverlayEqual,
  commentVisibleOnDeckSlide,
  commentsToAttachments,
  historyWithCommentAttachmentContext,
  isFreePreviewCommentId,
  liveCommentTargetMapsEqual,
  mergeAttachedComments,
  mergePreviewCommentAttachments,
  messageContentWithCommentAttachments,
  overlayBoundsFromSnapshot,
  queuedSlideNavTarget,
  removeAttachedComment,
  targetFromSnapshot,
  taskCommentPinNumbers,
} from '../src/comments';
import type { PreviewCommentSnapshot } from '../src/comments';
import type { ChatCommentAttachment, ChatMessage, PreviewComment } from '../src/types';

it('distinguishes free pins from element comments through more than one iframe', () => {
  const path = 'nested-frame:shell|nested-frame:detail|';
  expect(isFreePreviewCommentId(path + 'pin-123')).toBe(true);
  expect(isFreePreviewCommentId('nested-frame:viewer@ab0123456789abcd|' + path + 'pin-123')).toBe(true);
  expect(isFreePreviewCommentId(path + 'dom:body > h2:nth-of-type(1)')).toBe(false);
});

it('keeps the last confirmed preview across superseded requests, late replies and timeouts', () => {
  vi.useFakeTimers();
  try {
    const render = vi.fn();
    const abort = vi.fn();
    const timedOut = vi.fn();
    let serial = 0;
    const preview = createCommentPreviewLifecycle<PreviewComment>({
      requestId: () => String(++serial), canReplay: () => true, render, abort, timedOut,
    });
    const target = comment({ position: { ...comment({}).position, homePoint: { x: 12, y: 32 } } });
    const focus = () => {
      preview.start(target);
      return preview.focus!.id;
    };
    preview.result(focus(), target.id, { hidden: true }, false);
    const visible = preview.focus!.id;
    expect(preview.result(visible, target.id, { locationKind: 'exact' }, true)).toBe(true);
    const replaced = focus();
    const active = focus();
    expect(abort).toHaveBeenCalledWith(replaced);
    expect(preview.result(replaced, target.id, {}, true)).toBe(false);
    expect(preview.result(active, 'another', {}, true)).toBe(false);
    vi.advanceTimersByTime(7199);
    expect(preview.focus?.id).toBe(active);
    vi.advanceTimersByTime(1);
    const pending = preview.focus!.id;
    expect(preview.focus?.homeOnly).toBe(true);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible, pending }));
    vi.advanceTimersByTime(7199);
    expect(timedOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(timedOut).toHaveBeenCalledWith(target);
    expect(preview.result(pending, target.id, {}, true)).toBe(false);
    expect(render).toHaveBeenLastCalledWith({ visible, frames: [visible], pending: null, focus: null });
    focus();
    preview.reset();
    expect(render).toHaveBeenLastCalledWith({ visible: null, pending: null, focus: null });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('rechecks a previously located preview before switching back and discards stale views', () => {
  const render = vi.fn();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: { homePoint: {}, anchorId: id,
    artifactAnchor: { sourceRevision: '1:abcd', target: { tag: 'p' } } } });
  const start = (id: string) => {
    preview.start(target(id));
    return preview.focus!.id;
  };
  const locate = (id: string) => {
    preview.result(start(id), id, { hidden: true }, false);
    const frame = preview.focus!.id;
    expect(preview.result(frame, id, { locationKind: 'exact' }, true)).toBe(true);
    return frame;
  };
  const a = locate('a');
  const b = locate('b');
  const check = start('a');
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: b, pending: a }));
  expect(preview.result(check, 'a', { locationKind: 'exact' }, true)).toBe(true);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: a, pending: null }));
  const stale = start('b');
  expect(preview.result(stale, 'b', { locationKind: 'reference' }, true)).toBe(false);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: a, pending: null }));
  expect(preview.result(stale, 'b', { locationKind: 'exact' }, true)).toBe(false);
  const remaining = ['c', 'd', 'e', 'f'].map(locate);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ frames: remaining }));
  start('a');
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: null }));
  preview.reset();
  expect(render).toHaveBeenLastCalledWith({ visible: null, pending: null, focus: null });
});

it('checks the original without replaying actions and falls back only after a miss or timeout', () => {
  vi.useFakeTimers();
  let serial = 0;
  const render = vi.fn();
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: {
    replay: { sourceRevision: '1:abcd', view: id, steps: [{}] },
  } });
  try {
    preview.start(target('dialog'));
    expect(preview.focus?.mountedOnly).toBe(true);
    preview.result(preview.focus!.id, 'dialog', { hidden: true }, false);
    const dialog = preview.focus!.id;
    preview.result(dialog, 'dialog', { locationKind: 'exact' }, true);
    preview.start(target('home'));
    const check = preview.focus!.id;
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      visible: dialog, pendingOriginal: true, frames: [dialog], focus: expect.objectContaining({ mountedOnly: true }),
    }));
    vi.advanceTimersByTime(750);
    expect(preview.focus?.homeOnly).toBe(true);
    expect(preview.result(check, 'home', { locationKind: 'exact' }, true)).toBe(false);
    preview.cancel();
    preview.start(target('home'));
    preview.result(preview.focus!.id, 'home', { locationKind: 'reference' }, true);
    expect(preview.focus?.homeOnly).toBe(true);
    preview.cancel();
    preview.start(target('home'));
    expect(preview.result(preview.focus!.id, 'home', { locationKind: 'exact' }, true)).toBe(true);
    expect(render).toHaveBeenLastCalledWith({ visible: null, pending: null, focus: null, frames: [dialog] });
    preview.reset();
    expect(render).toHaveBeenLastCalledWith({ visible: null, pending: null, focus: null });
  } finally {
    preview.reset();
    vi.useRealTimers();
  }
});

it('rechecks a retained replay before repeating actions and starts fresh on a miss', () => {
  let serial = 0;
  const render = vi.fn();
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: { anchorId: id, homePoint: {}, replay: { steps: [{}] },
    artifactAnchor: { sourceRevision: id === 'b' ? '2:efgh' : '1:abcd', target: { tag: 'p' } } } });
  try {
    for (const id of ['a', 'b']) {
      preview.start(target(id));
      preview.result(preview.focus!.id, id, { locationKind: 'exact' }, true);
    }
    preview.start(target('a'));
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: '1', visible: '2' }));
    expect(preview.focus?.mountedOnly).toBe(true);
    preview.result(preview.focus!.id, 'a', { hidden: true }, false);
    expect(preview.focus?.homeOnly).toBe(true);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: preview.focus?.id, visible: '2' }));
  } finally { preview.reset(); }
});

it('allows navigation reuse only in a visible replay and prefers a retained exact match', () => {
  let serial = 0;
  const render = vi.fn();
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: { anchorId: id, replay: {
    sourceRevision: '1:abcd', view: 'orders', target: { tag: 'iframe' }, steps: [{}],
  } } });
  try {
    preview.start(target('a'));
    expect(preview.focus?.reuseNavigation).toBeUndefined();
    preview.result(preview.focus!.id, 'a', { hidden: true }, false);
    const first = preview.focus!.id;
    preview.result(first, 'a', { locationKind: 'exact' }, true);
    preview.start(target('b'));
    expect(preview.focus?.reuseNavigation).toBe(true);
    preview.result(preview.focus!.id, 'b', { hidden: true }, false);
    expect(preview.focus?.reuseNavigation).toBeUndefined();
    preview.result(preview.focus!.id, 'b', { hidden: true }, false);
    const second = preview.focus!.id;
    preview.result(second, 'b', { locationKind: 'exact' }, true);
    preview.start(target('a'));
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: first, visible: second }));
    expect(preview.focus?.reuseNavigation).toBeUndefined();
  } finally { preview.reset(); }
});

it('allows a new child dialog to load past a read-only probe deadline and still bounds it', () => {
  vi.useFakeTimers();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render: vi.fn(), abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: { anchorId: id,
    artifactAnchor: { sourceRevision: '2:abcd', display: { steps: [{ kind: 'dialog' }] } },
    replay: { sourceRevision: '1:abcd', view: 'orders', target: { tag: 'iframe' }, steps: [{}] },
  } });
  try {
    preview.start(target('a'));
    vi.advanceTimersByTime(750);
    expect(preview.focus?.homeOnly).toBe(true);
    preview.result(preview.focus!.id, 'a', { locationKind: 'exact' }, true);
    preview.start(target('b'));
    const request = preview.focus!.id;
    vi.advanceTimersByTime(5999);
    expect(preview.focus?.id).toBe(request);
    vi.advanceTimersByTime(1);
    expect(preview.focus?.id).not.toBe(request);
    expect(preview.result(request, 'b', { locationKind: 'exact' }, true)).toBe(false);
  } finally {
    preview.reset();
    vi.useRealTimers();
  }
});

it('checks a projected target in place and starts a fresh preview if the marker went stale', () => {
  const render = vi.fn();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = { id: 'row', position: { homePoint: {}, replay: { steps: [] } } };
  try {
    preview.start(target, { visibleTarget: true });
    expect(preview.focus?.mountedOnly).toBe(true);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: null }));
    expect(preview.result('1', target.id, { hidden: true }, false)).toBe(false);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ pending: '2' }));
  } finally { preview.reset(); }
});

it('reuses a verified replay frame for another comment in the same source revision', () => {
  const render = vi.fn();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string) => ({ id, position: { anchorId: id, homePoint: {},
    replay: { steps: [{}] }, artifactAnchor: { sourceRevision: '1:abcd', target: { tag: 'input' } } } });
  const first = target('first');
  preview.start(first);
  preview.result(preview.focus!.id, first.id, { locationKind: 'exact' }, true);

  const second = target('second');
  preview.start(second);

  expect(preview.focus?.id).toBe('2');
  expect(preview.focus?.mountedOnly).toBe(true);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '1', pending: null }));
  expect(preview.result('2', second.id, { locationKind: 'reference' }, true)).toBe(false);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '1', pending: '3' }));
  preview.reset();
});

it('skips a different recorded view without a page ID and rechecks the matching frame on return', () => {
  const render = vi.fn();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string, view: string) => ({ id, position: { anchorId: id, homePoint: {},
    replay: { view, steps: [{}] }, artifactAnchor: { sourceRevision: '1:abcd', target: { tag: 'input' } } } });
  try {
    const first = '0123456789abcdef';
    const second = 'fedcba9876543210';
    preview.start(target('a', first));
    preview.result('1', 'a', { locationKind: 'exact' }, true);
    preview.start(target('b', first));
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '1', pending: null }));
    preview.result('2', 'b', { locationKind: 'exact' }, true);
    preview.start(target('c', second));
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '1', pending: '3' }));
    preview.result('3', 'c', { locationKind: 'exact' }, true);
    preview.start(target('d', first));
    expect(preview.focus?.mountedOnly).toBe(true);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '3', pending: '1' }));
    preview.result('4', 'd', { hidden: true }, false);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: '3', pending: '5' }));
  } finally { preview.reset(); }
});

it('reuses a retained replay frame when returning to a cached page', () => {
  const render = vi.fn();
  let serial = 0;
  const preview = createCommentPreviewLifecycle({
    requestId: () => String(++serial), canReplay: () => true, render, abort: vi.fn(), timedOut: vi.fn(),
  });
  const target = (id: string, pageId: string) => ({ id, position: { anchorId: id, pageId,
    replay: { steps: [{}] }, artifactAnchor: { sourceRevision: '1:abcd', target: { tag: 'p' } } } });
  const locate = (id: string, pageId: string) => {
    const comment = target(id, pageId);
    preview.start(comment);
    const request = preview.focus!.id;
    preview.result(request, id, { locationKind: 'exact', pageId }, true);
    return request;
  };
  const checkin = locate('checkin-1', 'checkin');
  const assets = locate('assets-1', 'assets');
  expect(assets).toBe('2');
  expect(preview.focus).toBeNull();

  preview.start(target('checkin-2', 'checkin'));

  expect(preview.focus?.id).toBe('3');
  expect(preview.focus?.mountedOnly).toBe(true);
  expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ visible: assets, pending: checkin }));
});

it('uses one task number for the same marked target within an artifact', () => {
  const position = { x: 10, y: 20, width: 120, height: 48, anchorId: 'anc_device-name' };
  const numbers = taskCommentPinNumbers([
    comment({ id: 'second', createdAt: 2, position, taskPinNumber: 5 }),
    comment({ id: 'first', createdAt: 1, position, taskPinNumber: 3 }),
    comment({ id: 'elsewhere', createdAt: 3, filePath: 'other.html', position, taskPinNumber: 7 }),
  ]);
  expect(Array.from(numbers)).toEqual([['first', 3], ['second', 3], ['elsewhere', 7]]);
});

function commentAttachment(
  overrides: Partial<ChatCommentAttachment> = {},
): ChatCommentAttachment {
  return {
    id: 'att-1',
    order: 1,
    filePath: 'deck.html',
    elementId: 'el-1',
    selector: '[data-od-id="el-1"]',
    label: 'span.capsule.accent',
    comment: 'make it white',
    currentText: 'DTC launches',
    pagePosition: { x: 0, y: 0, width: 10, height: 10 },
    htmlHint: '<span></span>',
    ...overrides,
  };
}

describe('preview comment attachment helpers', () => {
  it('builds compact target context from an iframe snapshot', () => {
    const target = targetFromSnapshot({
      filePath: 'index.html',
      elementId: 'hero-title',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: `  ${'Title '.repeat(80)}  `,
      htmlHint: `<h1 class="hero-title" data-od-id="hero-title">${'x'.repeat(240)}</h1>`,
      position: { x: 10.4, y: 20.5, width: 300.2, height: 88.8 },
      style: {
        color: 'rgb(26, 25, 22)',
        fontSize: '13.5px',
        fontFamily: 'Inter, sans-serif',
      },
    });

    expect(target.text.length).toBeLessThanOrEqual(160);
    expect(target.htmlHint.length).toBeLessThanOrEqual(180);
    expect(target.position).toEqual({ x: 10, y: 21, width: 300, height: 89 });
    expect(target.style).toMatchObject({
      color: 'rgb(26, 25, 22)',
      fontSize: '13.5px',
      fontFamily: 'Inter, sans-serif',
    });
  });

  it('stores the pointer offset relative to the DOM bounds in position JSON', () => {
    const target = targetFromSnapshot({
      filePath: 'index.html',
      elementId: 'hero-title',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: 'Hero title',
      position: { x: 10.4, y: 20.5, width: 300.2, height: 88.8 },
      hoverPoint: { x: 120.6, y: 44.4 },
      htmlHint: '<h1 data-od-id="hero-title">',
    });

    expect(target.position).toEqual({
      x: 10,
      y: 21,
      width: 300,
      height: 89,
      mx: 111,
      my: 23,
    });
  });

  it('omits incomplete or invalid pointer coordinates from position JSON', () => {
    const base = {
      filePath: 'index.html',
      elementId: 'hero-title',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: 'Hero title',
      position: { x: 10, y: 20, width: 300, height: 80 },
      htmlHint: '<h1 data-od-id="hero-title">',
    };

    expect(targetFromSnapshot({
      ...base,
      hoverPoint: { x: 121, y: Number.NaN },
    }).position).toEqual(base.position);
    expect(targetFromSnapshot({
      ...base,
      hoverPoint: { x: Number.POSITIVE_INFINITY, y: 44 },
    }).position).toEqual(base.position);
  });

  it('creates ordered compact send payloads from attached comments', () => {
    const attachments = commentsToAttachments([
      comment({ id: 'c1', elementId: 'hero-title', note: 'Shorten this title' }),
      comment({ id: 'c2', elementId: 'chart', note: 'Make it feel real' }),
    ]);

    expect(attachments).toMatchObject([
      { id: 'c1', order: 1, elementId: 'hero-title', comment: 'Shorten this title' },
      { id: 'c2', order: 2, elementId: 'chart', comment: 'Make it feel real' },
    ]);
  });

  it('keeps saved comment images in send payloads even when the note is empty', () => {
    const [attachment] = commentsToAttachments([
      comment({
        id: 'c1',
        note: '',
        attachments: [{ path: 'uploads/reference.png', name: 'reference.png' }],
      }),
    ]);

    expect(attachment).toMatchObject({
      id: 'c1',
      comment: 'Use the attached image as the comment reference.',
      imageAttachments: [{ path: 'uploads/reference.png', name: 'reference.png' }],
    });
    expect(messageContentWithCommentAttachments('', attachment ? [attachment] : []))
      .toContain('image.1: uploads/reference.png | reference.png');
  });

  it('keeps the task query out of context when a comment is promoted to message text', () => {
    const [attachment] = commentsToAttachments([
      comment({ id: 'c1', elementId: 'hero-title', note: 'Make the title factual' }),
    ]);
    const contextOnly = attachment
      ? [{ ...attachment, comment: '', commentContext: 'query' as const }]
      : [];

    const content = messageContentWithCommentAttachments('Make the title factual', contextOnly);

    expect(content).toContain('Make the title factual');
    expect(content).toContain('selector: [data-od-id="hero-title"]');
    expect(content).not.toContain('comment: Make the title factual');
  });

  it('merges saved preview comment image attachments without duplicates', () => {
    expect(
      mergePreviewCommentAttachments(
        [
          { path: 'uploads/ref-a.png', name: 'ref-a.png' },
          { path: 'uploads/ref-b.png', name: 'ref-b.png' },
        ],
        [
          { path: 'uploads/ref-b.png', name: 'duplicate.png' },
          { path: 'uploads/ref-c.png', name: '' },
        ],
      ),
    ).toEqual([
      { path: 'uploads/ref-a.png', name: 'ref-a.png' },
      { path: 'uploads/ref-b.png', name: 'ref-b.png' },
      { path: 'uploads/ref-c.png', name: 'ref-c.png' },
    ]);
  });

  it('builds grouped board payloads for pod selections', () => {
    const attachments = buildBoardCommentAttachments({
      target: {
        filePath: 'atlas.html',
        elementId: 'pod-1',
        selector: '[data-od-id="hero"], [data-od-id="chart"]',
        label: 'Hero and chart',
        text: 'Hero title Chart value',
        position: { x: 10, y: 20, width: 300, height: 200 },
        htmlHint: '<section data-od-id="hero">',
        selectionKind: 'pod',
        memberCount: 2,
        podMembers: [
          {
            elementId: 'hero',
            selector: '[data-od-id="hero"]',
            label: 'section.hero',
            text: 'Hero title',
            position: { x: 10, y: 20, width: 200, height: 100 },
            htmlHint: '<section data-od-id="hero">',
          },
          {
            elementId: 'chart',
            selector: '[data-od-id="chart"]',
            label: 'section.chart',
            text: 'Chart value',
            position: { x: 120, y: 80, width: 190, height: 120 },
            htmlHint: '<section data-od-id="chart">',
          },
        ],
      },
      notes: ['Tighten the hierarchy', 'Make the chart feel premium'],
    });

    expect(attachments).toHaveLength(2);
    expect(attachments[0]).toMatchObject({
      selectionKind: 'pod',
      memberCount: 2,
      source: 'board-batch',
      comment: 'Tighten the hierarchy',
    });
    expect(messageContentWithCommentAttachments('', attachments)).toContain('memberCount: 2');
  });

  it('omits blank notes from board comment payloads', () => {
    const attachments = buildBoardCommentAttachments({
      target: {
        filePath: 'atlas.html',
        elementId: 'hero-title',
        selector: '[data-od-id="hero-title"]',
        label: 'Hero title',
        text: 'HiDesign',
        position: { x: 10, y: 20, width: 300, height: 80 },
        htmlHint: '<h1 data-od-id="hero-title">',
        selectionKind: 'element',
      },
      notes: ['  '],
    });

    expect(attachments).toEqual([]);
  });

  it('builds visual annotation payloads without requiring a selector', () => {
    const attachment = buildVisualAnnotationAttachment({
      order: 1,
      screenshotPath: 'uploads/drawing.png',
      markKind: 'stroke',
      note: '',
      bounds: { x: 12, y: 24, width: 140, height: 80 },
      target: {
        filePath: 'index.html',
        position: { x: 12, y: 24, width: 140, height: 80 },
      },
    });

    expect(attachment).toMatchObject({
      selectionKind: 'visual',
      screenshotPath: 'uploads/drawing.png',
      markKind: 'stroke',
      selector: '',
      comment: expect.stringContaining('red strokes'),
      intent: expect.stringContaining('red strokes'),
    });
    expect(messageContentWithCommentAttachments('', [attachment])).toContain('targetKind: visual');
    expect(messageContentWithCommentAttachments('', [attachment])).toContain('screenshot: uploads/drawing.png');
    expect(messageContentWithCommentAttachments('', [attachment])).toContain('markKind: stroke');
    expect(messageContentWithCommentAttachments('', [attachment])).not.toContain('selector: ');
  });

  // Issue #4084: a failed screenshot capture (#4080) must not strip the mark's
  // structured location. The payload still carries bounds/markKind/filePath so
  // the agent can locate the region without pixels.
  it('builds visual annotation payloads without a screenshot', () => {
    const attachment = buildVisualAnnotationAttachment({
      order: 1,
      idSeed: 'box-1',
      markKind: 'stroke',
      note: 'Make this part bigger',
      bounds: { x: 120, y: 60, width: 300, height: 200 },
      target: {
        filePath: 'index.html',
        position: { x: 120, y: 60, width: 300, height: 200 },
      },
    });

    expect(attachment).toMatchObject({
      selectionKind: 'visual',
      markKind: 'stroke',
      filePath: 'index.html',
      comment: 'Make this part bigger',
    });
    expect(attachment.screenshotPath).toBeUndefined();
    expect(attachment.pagePosition).toMatchObject({ x: 120, y: 60, width: 300, height: 200 });
    expect(attachment.id).toContain('box-1');
    // The prompt context must not point the agent at a screenshot that does
    // not exist — it renders the structured location instead.
    const content = messageContentWithCommentAttachments('', [attachment]);
    expect(content).toContain('targetKind: visual');
    expect(content).not.toContain('screenshot:');
    expect(content).toContain('no screenshot');
    expect(content).toContain('position: x120 y60 300x200');
  });

  it('keeps large queued board-note batches ordered in one send payload', () => {
    const notes = Array.from({ length: 8 }, (_, index) => `Note ${index + 1}`);
    const attachments = buildBoardCommentAttachments({
      target: {
        filePath: 'atlas.html',
        elementId: 'pod-2',
        selector: '[data-od-id="card"]',
        label: 'Card pod',
        text: 'Heading Body CTA',
        position: { x: 20, y: 30, width: 240, height: 160 },
        htmlHint: '<section data-od-id="card">',
        selectionKind: 'pod',
        memberCount: 3,
        podMembers: [
          {
            elementId: 'card-heading',
            selector: '[data-od-id="card-heading"]',
            label: 'h2.card-heading',
            text: 'Heading',
            position: { x: 24, y: 34, width: 100, height: 32 },
            htmlHint: '<h2 data-od-id="card-heading">',
          },
          {
            elementId: 'card-body',
            selector: '[data-od-id="card-body"]',
            label: 'p.card-body',
            text: 'Body',
            position: { x: 24, y: 72, width: 180, height: 48 },
            htmlHint: '<p data-od-id="card-body">',
          },
          {
            elementId: 'card-cta',
            selector: '[data-od-id="card-cta"]',
            label: 'button.card-cta',
            text: 'CTA',
            position: { x: 24, y: 128, width: 96, height: 32 },
            htmlHint: '<button data-od-id="card-cta">',
          },
        ],
      },
      notes,
    });

    expect(attachments).toHaveLength(8);
    expect(attachments.map((attachment) => attachment.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(attachments.map((attachment) => attachment.comment)).toEqual(notes);
    expect(messageContentWithCommentAttachments('', attachments)).toContain('8. pod-2');
  });

  it('updates and removes attached comments by saved comment id', () => {
    const first = comment({ id: 'c1', elementId: 'hero-title', note: 'Original' });
    const updated = comment({ id: 'c1', elementId: 'hero-title', note: 'Updated' });
    const chart = comment({ id: 'c2', elementId: 'chart', note: 'Fix chart' });

    const merged = mergeAttachedComments([first, chart], updated);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.note).toBe('Updated');

    const remaining = removeAttachedComment(merged, 'c1');
    expect(commentsToAttachments(remaining)).toEqual([
      expect.objectContaining({ id: 'c2', elementId: 'chart' }),
    ]);
  });

  it('converts iframe snapshot bounds into scaled overlay bounds', () => {
    expect(overlayBoundsFromSnapshot({
      filePath: 'index.html',
      elementId: 'hero-title',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: '',
      htmlHint: '',
      position: { x: 10, y: 20, width: 120, height: 40 },
    }, 1.25)).toEqual({
      left: 12.5,
      top: 25,
      width: 150,
      height: 50,
    });
  });




  it('shows deck comments only on their saved slide index', () => {
    expect(commentVisibleOnDeckSlide({ slideIndex: 2 }, 2)).toBe(true);
    expect(commentVisibleOnDeckSlide({ slideIndex: 2 }, 1)).toBe(false);
    expect(commentVisibleOnDeckSlide({}, 1)).toBe(true);
  });

  it('keeps overlay equality separate from stored target metadata updates', () => {
    const base: PreviewCommentSnapshot = {
      filePath: 'index.html',
      elementId: 'hero-title',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: 'Hello',
      htmlHint: '',
      position: { x: 12, y: 24, width: 120, height: 32 },
    };
    const current = new Map([['hero-title', base]]);
    const next = new Map([['hero-title', { ...base, text: 'Hello world' }]]);
    expect(commentSnapshotOverlayEqual(base, next.get('hero-title')!)).toBe(true);
    expect(liveCommentTargetMapsEqual(current, next)).toBe(false);
    next.set('hero-title', { ...base, position: { x: 13, y: 24, width: 120, height: 32 } });
    expect(liveCommentTargetMapsEqual(current, next)).toBe(false);
  });

  it('serializes selected comments into API-mode prompt context without visible input', () => {
    const attachments = commentsToAttachments([
      comment({
        id: 'c1',
        elementId: 'hero-title',
        note: 'Only shorten this title',
        style: {
          color: 'rgb(26, 25, 22)',
          backgroundColor: 'rgba(255, 255, 255, 0)',
          fontSize: '13.5px',
          fontWeight: '500',
          fontFamily: 'Inter, sans-serif',
        },
      }),
    ]);

    const content = messageContentWithCommentAttachments('', attachments);

    expect(content).toContain('(No extra typed instruction.)');
    expect(content).toContain('<attached-preview-comments>');
    expect(content).toContain('selector: [data-od-id="hero-title"]');
    expect(content).toContain('computedStyle: color: rgb(26, 25, 22)');
    expect(content).toContain('fontSize: 13.5px');
    expect(content).toContain('comment: Only shorten this title');
    // The hard-scope sentence IS the behavior change. Assert its key phrases
    // so a future edit that softens or drops the directive lights the suite
    // red instead of silently re-opening the over-broad edit bug.
    expect(content).toContain('Hard scope: change ONLY');
    expect(content).toContain('Do NOT modify sibling sub-pages, parent layout, global CSS, design tokens, or unrelated rules');
    expect(content).toContain('ask the user before proceeding');
  });

  it('adds hidden comment context only to the current user message sent to API providers', () => {
    const attachments = commentsToAttachments([
      comment({ id: 'c1', elementId: 'hero-title', note: 'Make it bolder' }),
    ]);
    const history: ChatMessage[] = [
      {
        id: 'old',
        role: 'user',
        content: 'Previous request',
        createdAt: 0,
        commentAttachments: attachments,
      },
      {
        id: 'u1',
        role: 'user',
        content: '',
        createdAt: 1,
        commentAttachments: attachments,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Ready',
        createdAt: 2,
        commentAttachments: attachments,
      },
    ];

    const next = historyWithCommentAttachmentContext(history, 'u1');

    expect(next[0]?.content).toBe('Previous request');
    expect(next[1]?.content).toContain('<attached-preview-comments>');
    expect(next[1]?.content).toContain('comment: Make it bolder');
    expect(next[2]?.content).toBe('Ready');
    expect(history[1]?.content).toBe('');
  });
});

function comment(patch: Partial<PreviewComment>): PreviewComment {
  return {
    id: 'c1',
    projectId: 'project-1',
    conversationId: 'conversation-1',
    filePath: 'index.html',
    elementId: 'hero-title',
    selector: '[data-od-id="hero-title"]',
    label: 'h1.hero-title',
    text: 'Current title',
    position: { x: 1, y: 2, width: 3, height: 4 },
    htmlHint: '<h1 data-od-id="hero-title">',
    note: 'Comment',
    status: 'open',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

describe('queuedSlideNavTarget', () => {
  it('returns the slide a queued send should flip the deck to', () => {
    const target = queuedSlideNavTarget([
      commentAttachment({ filePath: 'deck.html', slideIndex: 1 }),
    ]);
    expect(target).toEqual({ filePath: 'deck.html', slideIndex: 1 });
  });

  it('uses the first attachment that names a deck file and a slide', () => {
    const target = queuedSlideNavTarget([
      commentAttachment({ id: 'a', filePath: 'deck.html', slideIndex: undefined }),
      commentAttachment({ id: 'b', filePath: 'deck.html', slideIndex: 3 }),
      commentAttachment({ id: 'c', filePath: 'deck.html', slideIndex: 5 }),
    ]);
    expect(target).toEqual({ filePath: 'deck.html', slideIndex: 3 });
  });

  it('floors fractional slide indices and accepts slide zero', () => {
    expect(
      queuedSlideNavTarget([commentAttachment({ slideIndex: 0 })]),
    ).toEqual({ filePath: 'deck.html', slideIndex: 0 });
    expect(
      queuedSlideNavTarget([commentAttachment({ slideIndex: 2.9 })]),
    ).toEqual({ filePath: 'deck.html', slideIndex: 2 });
  });

  it('returns null when nothing is slide-scoped', () => {
    expect(queuedSlideNavTarget(undefined)).toBeNull();
    expect(queuedSlideNavTarget(null)).toBeNull();
    expect(queuedSlideNavTarget([])).toBeNull();
    expect(
      queuedSlideNavTarget([commentAttachment({ slideIndex: undefined })]),
    ).toBeNull();
    expect(
      queuedSlideNavTarget([commentAttachment({ filePath: '', slideIndex: 2 })]),
    ).toBeNull();
    expect(
      queuedSlideNavTarget([commentAttachment({ slideIndex: -1 })]),
    ).toBeNull();
  });
});
