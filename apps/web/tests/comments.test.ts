import { describe, expect, it } from 'vitest';
import { mergeObservedCommentRecovery, mergeSavedCommentRecovery, normalizePreviewCommentInteractionSteps } from '@open-design/contracts';
import {
  buildBoardCommentAttachments,
  buildVisualAnnotationAttachment,
  commentSnapshotOverlayEqual,
  commentVisibleOnDeckSlide,
  commentsToAttachments,
  historyWithCommentAttachmentContext,
  liveCommentTargetMapsEqual,
  liveSnapshotForComment,
  resolveCommentAnchor,
  mergeAttachedComments,
  mergePreviewCommentAttachments,
  messageContentWithCommentAttachments,
  overlayBoundsFromSnapshot,
  queuedSlideNavTarget,
  removeAttachedComment,
  savedCommentHoverPoint,
  targetFromSnapshot,
} from '../src/comments';
import type { PreviewCommentSnapshot } from '../src/comments';
import type { ChatCommentAttachment, ChatMessage, PreviewComment } from '../src/types';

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

it('restores only the missing actions for the same saved view, collection and row', () => {
  const position: PreviewComment['position'] = {
    x: 10, y: 20, width: 120, height: 48,
    interactionSteps: [{ kind: 'view', selector: '#view', contentKey: 'abc' }],
    collectionAnchor: { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: ' > td:nth-of-type(1)' },
  };
  const evidence: PreviewComment['position'] = {
    ...position, x: 90,
    interactionSteps: [{ kind: 'view', selector: '#view', contentKey: 'abc', trigger: '#stock', triggerLabel: 'Stock' }],
    collectionAnchor: { ...position.collectionAnchor!, pager: { selector: '#pager', page: 2 } },
  };
  const recovered = mergeObservedCommentRecovery(position, evidence);
  expect(recovered).toEqual({ ...position, interactionSteps: evidence.interactionSteps, collectionAnchor: evidence.collectionAnchor });
  expect(mergeObservedCommentRecovery(recovered, evidence)).toBe(recovered);
  expect(mergeObservedCommentRecovery(position, {
    ...evidence, collectionAnchor: { ...evidence.collectionAnchor!, itemKey: '1122334455667788' },
  })).toBe(position);
  expect(mergeObservedCommentRecovery(recovered, {
    ...evidence,
    interactionSteps: [{ kind: 'view', selector: '#view', contentKey: 'abc', trigger: '#orders', triggerLabel: 'Orders' }],
    collectionAnchor: { ...evidence.collectionAnchor!, pager: { selector: '#pager', page: 3 } },
  })).toBe(recovered);
});

it('learns an observed ability for a legacy row and the opener for the exact saved page-size popup', () => {
  const row: PreviewComment['position'] = {
    x: 10, y: 20, width: 120, height: 48,
    collectionAnchor: { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' },
  };
  const ability = { kind: 'view', selector: 'main', contentKey: 'abc', trigger: '#access', triggerLabel: 'ability:event_acs' };
  const rowEvidence = { ...row, interactionSteps: [ability] };
  expect(mergeObservedCommentRecovery(row, rowEvidence)).toEqual(rowEvidence);
  expect(mergeObservedCommentRecovery(row, { ...rowEvidence, interactionSteps: [{ ...ability, triggerLabel: 'Access' }] })).toBe(row);

  const saved = { kind: 'popover' as const, selector: 'body > div:nth-of-type(2)', contentKey: '64d3o5' };
  const popup: PreviewComment['position'] = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [saved] };
  const observed = { ...saved, trigger: '#page-size', triggerLabel: '每页条数', triggerAction: 'click' };
  const popupEvidence = { ...popup, interactionSteps: [observed] };
  const recovered = mergeObservedCommentRecovery(popup, popupEvidence);
  expect(recovered).toEqual(popupEvidence);
  expect(mergeObservedCommentRecovery(recovered, popup)).toBe(recovered);
  expect(mergeObservedCommentRecovery(popup, { ...popupEvidence, interactionSteps: [{ ...observed, contentKey: 'other' }] })).toBe(popup);
});

it('adds an observed dismissal without replacing any saved steps', () => {
  const tab = { kind: 'tab' as const, selector: '#pane', trigger: '#tab' };
  const dialog = { kind: 'dialog' as const, selector: '#dialog', trigger: '#open', contentKey: 'abc' };
  const position: PreviewComment['position'] = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [tab, dialog] };
  const dismiss = { selector: '#cancel', label: 'Cancel', contentKey: 'abc' };
  const evidence = { ...position, interactionSteps: [tab, { ...dialog, dismiss }] };
  const recovered = mergeObservedCommentRecovery(position, evidence);
  expect(recovered).toEqual(evidence);
  expect(mergeObservedCommentRecovery(position, {
    ...evidence, interactionSteps: [tab, { ...dialog, trigger: '#another', dismiss }],
  })).toBe(position);
  expect(mergeObservedCommentRecovery(recovered, position)).toBe(recovered);
});

it('prepends observed navigation only for the same saved collection row and ability', () => {
  const view = { kind: 'view' as const, selector: 'main', contentKey: 'abc', trigger: '#ability', triggerLabel: 'ability:events_access', routeHash: '#/events' };
  const position: PreviewComment['position'] = {
    x: 10, y: 20, width: 120, height: 48, interactionSteps: [view],
    collectionAnchor: { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' },
  };
  const route = { kind: 'view' as const, selector: 'main', trigger: '#events', triggerLabel: 'Events', routeHash: '#/events' };
  const evidence = { ...position, interactionSteps: [route, view] };
  expect(mergeObservedCommentRecovery(position, evidence)).toEqual(evidence);
  expect(mergeObservedCommentRecovery(position, {
    ...evidence, collectionAnchor: { ...position.collectionAnchor!, itemKey: '1122334455667788' },
  })).toBe(position);
  expect(mergeObservedCommentRecovery(position, {
    ...evidence, interactionSteps: [route, { ...view, trigger: '#other-ability' }],
  })).toBe(position);

  const oldPopup = { kind: 'popover' as const, selector: '#options', contentKey: 'abc' };
  const popupPosition = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [oldPopup] };
  const observed = { ...oldPopup, trigger: '#size', triggerLabel: '每页条数', triggerAction: 'click' };
  const popupEvidence = { ...popupPosition, interactionSteps: [route, observed] };
  expect(mergeObservedCommentRecovery(popupPosition, popupEvidence)).toBe(popupPosition);
  expect(mergeSavedCommentRecovery(popupPosition, popupEvidence)).toEqual(popupEvidence);
});

it('keeps the confirmed outer page while filling an inner view and exact pager later', () => {
  const route = { kind: 'view' as const, selector: 'main', trigger: '#events', triggerLabel: 'Events', routeHash: '#/events', routePageKey: 'def' };
  const inner = { kind: 'view' as const, selector: 'main', contentKey: 'abc', routeHash: '#/events' };
  const tab = { kind: 'tab' as const, selector: '#details', trigger: '#details-tab' };
  const collection = { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' };
  const position = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [inner, tab], collectionAnchor: collection };
  const withRoute = { ...position, interactionSteps: [route, inner, tab] };
  const observed = { ...inner, trigger: '#access', triggerLabel: 'ability:events_access' };
  const complete = { ...withRoute, interactionSteps: [route, observed, tab],
    collectionAnchor: { ...collection, pager: { selector: '#pager', page: 3 } } };
  const recovered = mergeObservedCommentRecovery(position, withRoute);
  expect(recovered).toEqual(withRoute);
  expect(mergeObservedCommentRecovery(recovered, complete)).toEqual(complete);
  expect(mergeObservedCommentRecovery(position, complete)).toEqual(complete);
  const { routePageKey: _pageKey, ...legacyRoute } = route;
  expect(mergeObservedCommentRecovery({ ...withRoute, interactionSteps: [legacyRoute, inner, tab] }, complete)).toEqual(complete);
  expect(mergeObservedCommentRecovery(recovered, {
    ...complete, interactionSteps: [{ ...route, routeHash: '#/other' }, observed, tab],
  })).toBe(recovered);
});

it('refuses to add a route that contradicts the original anchor even when the row and view match', () => {
  const inner = { kind: 'view' as const, selector: 'main', contentKey: 'abc', routeHash: '#/events' };
  const position = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [inner],
    collectionAnchor: { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' } };
  const route = { kind: 'view' as const, selector: 'main', trigger: '#other', triggerLabel: 'Other', routeHash: '#/other' };
  expect(mergeObservedCommentRecovery(position, { ...position, interactionSteps: [route, inner] })).toBe(position);
  const { routeHash: _routeHash, ...unboundInner } = inner;
  const unbound = { ...position, interactionSteps: [unboundInner] };
  expect(mergeObservedCommentRecovery(unbound, { ...unbound, interactionSteps: [route, ...unbound.interactionSteps] })).toBe(unbound);
  const storedConflict = { ...position, interactionSteps: [route, inner] };
  expect(mergeSavedCommentRecovery(position, storedConflict)).toBe(position);
  expect(normalizePreviewCommentInteractionSteps([inner, route])).toBeUndefined();
  expect(normalizePreviewCommentInteractionSteps([route, route])).toBeUndefined();
});

it('keeps a verified direct route across later position writes without accepting a newly inferred route', () => {
  const original = { x: 10, y: 20, width: 120, height: 48 };
  const route = { kind: 'view' as const, selector: '.app-shell', routeHash: '#/overview', routePageKey: 'def' };
  const observed = { ...original, x: 12, y: 25, interactionSteps: [route] };
  expect(mergeObservedCommentRecovery(original, observed)).toBe(original);
  expect(mergeSavedCommentRecovery(original, observed)).toEqual({ ...original, interactionSteps: [route] });
});

it('preserves observed CSS hover and drag steps without replacing an existing action', () => {
  const view = { kind: 'view', selector: 'main', contentKey: 'abc' } as const;
  const original = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [view] };
  const hover = { kind: 'popover', selector: '#tip', trigger: '#control', triggerLabel: 'Help',
    triggerAction: 'pointerover', hoverDisplay: 'flex', contentKey: 'tip' } as const;
  const drop = { kind: 'popover', selector: '#result', trigger: '#ticket', triggerLabel: 'drag:abc',
    triggerAction: 'drop', dropTarget: { selector: '#done', key: 'def' }, contentKey: 'done' } as const;
  for (const step of [hover, drop]) {
    const evidence = { ...original, interactionSteps: [view, step] };
    const recovered = mergeObservedCommentRecovery(original, evidence);
    expect(recovered).toEqual(evidence);
    expect(mergeSavedCommentRecovery(original, recovered)).toEqual(evidence);
    expect(mergeObservedCommentRecovery(recovered, {
      ...evidence, interactionSteps: [view, { ...step, trigger: '#other' }],
    })).toBe(recovered);
    expect(mergeObservedCommentRecovery(original, {
      ...evidence, interactionSteps: [{ ...view, contentKey: 'other' }, step],
    })).toBe(original);
  }
  expect(normalizePreviewCommentInteractionSteps([{ ...hover, hoverDisplay: 'none' }])).toBeUndefined();
  expect(normalizePreviewCommentInteractionSteps([{ ...drop, dropTarget: undefined }])).toBeUndefined();
});

it('stores a verified non-hash navigation entry for a coordinate-only legacy view', () => {
  const position = { x: 10, y: 20, width: 120, height: 48, mx: 30, my: 20 };
  const view = { kind: 'view', selector: '#view', contentKey: 'abc', trigger: '#home', triggerLabel: 'Home' } as const;
  const evidence = { ...position, interactionSteps: [view] };
  expect(mergeObservedCommentRecovery(position, evidence)).toEqual(evidence);
  expect(mergeSavedCommentRecovery(position, evidence)).toEqual(evidence);
  expect(mergeObservedCommentRecovery(position, {
    ...evidence, interactionSteps: [{ ...view, routeHash: '#/other' }],
  })).toBe(position);
  expect(mergeObservedCommentRecovery(evidence, {
    ...evidence, interactionSteps: [{ ...view, trigger: '#other' }],
  })).toBe(evidence);
});

it('repairs a CSS tooltip recorded as its own opener without replacing other evidence', () => {
  const view = { kind: 'view', selector: 'main', contentKey: 'abc' } as const;
  const wrong = { kind: 'popover', selector: '#tip', trigger: '#tip', triggerLabel: 'Help text',
    triggerAction: 'pointerover', hoverDisplay: 'flex', contentKey: 'tip' } as const;
  const original = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [view, wrong] };
  const observed = { ...wrong, trigger: '#opener', triggerLabel: 'Help' };
  const evidence = { ...original, interactionSteps: [view, observed] };
  const recovered = mergeObservedCommentRecovery(original, evidence);
  expect(recovered).toEqual(evidence);
  expect(mergeSavedCommentRecovery(original, recovered)).toEqual(evidence);
  expect(mergeObservedCommentRecovery(original, {
    ...original, interactionSteps: [view, { ...observed, contentKey: 'other' }],
  })).toBe(original);
  expect(mergeObservedCommentRecovery(original, {
    ...original, interactionSteps: [{ ...view, contentKey: 'other' }, observed],
  })).toBe(original);
  expect(mergeObservedCommentRecovery(recovered, {
    ...original, interactionSteps: [view, { ...observed, trigger: '#other' }],
  })).toBe(recovered);
});

it('fills a missing expansion page while rejecting changes to the saved route, target, and page', () => {
  const route = { kind: 'view' as const, selector: 'main', trigger: '#stock', triggerLabel: 'Stock', routeHash: '#/stock' };
  const row = { kind: 'details' as const, selector: '#records', trigger: '#expand', triggerLabel: 'hui-row-expand:abc', contentKey: 'def' };
  const tab = { kind: 'tab' as const, selector: '#details', trigger: '#details-tab' };
  const position = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [route, row, tab],
    collectionAnchor: { selector: '#dictionary', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' } };
  const pagedRow = { ...row, pager: { selector: '#pager', page: 2 } };
  const observed = { ...position, interactionSteps: [route, pagedRow, tab] };
  expect(mergeObservedCommentRecovery(position, observed)).toEqual(observed);
  expect(mergeSavedCommentRecovery(position, observed)).toEqual(observed);
  expect(mergeObservedCommentRecovery(position, {
    ...observed, interactionSteps: [{ ...route, routeHash: '#/archive' }, pagedRow, tab],
  })).toBe(position);
  expect(mergeObservedCommentRecovery(position, {
    ...observed, collectionAnchor: { ...position.collectionAnchor, itemKey: '1122334455667788' },
  })).toBe(position);
  expect(mergeObservedCommentRecovery(observed, {
    ...observed, interactionSteps: [route, { ...pagedRow, pager: { selector: '#pager', page: 1 } }, tab],
  })).toBe(observed);
});

it('reloads a saved legacy route after the observer adds a page identity', () => {
  const view = { kind: 'view' as const, selector: 'main', contentKey: 'abc', trigger: '#ability', triggerLabel: 'ability:events_access' };
  const position = { x: 10, y: 20, width: 120, height: 48, interactionSteps: [view],
    collectionAnchor: { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' } };
  const route = { kind: 'view' as const, selector: 'main', trigger: '#events', triggerLabel: 'Events', routeHash: '#/events' };
  const stored = { ...position, interactionSteps: [route, view] };
  const observed = { ...position, interactionSteps: [{ ...route, routePageKey: 'def' }, view] };
  const upgraded = mergeObservedCommentRecovery(mergeSavedCommentRecovery(position, stored), observed);
  expect(upgraded).toEqual(observed);
  expect(mergeSavedCommentRecovery(position, upgraded)).toEqual(observed);
  expect(mergeObservedCommentRecovery(position, observed)).toBe(position);
});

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

  it('expands the saved DOM-relative pointer offset against current bounds', () => {
    expect(savedCommentHoverPoint(
      { x: 10, y: 20, width: 300, height: 80, mx: 110, my: 24 },
      { x: 40, y: 900, width: 300, height: 80 },
    )).toEqual({ x: 150, y: 924 });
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

  it('only resolves saved markers from live snapshots for the same file', () => {
    const saved = comment({ filePath: 'index.html', elementId: 'hero-title' });
    const snapshots = new Map([
      ['hero-title', {
        filePath: 'index.html',
        elementId: 'hero-title',
        selector: '[data-od-id="hero-title"]',
        label: 'h1.hero-title',
        text: '',
        htmlHint: '',
        position: { x: 1, y: 2, width: 3, height: 4 },
      }],
    ]);

    expect(liveSnapshotForComment(saved, snapshots)?.elementId).toBe('hero-title');
    expect(liveSnapshotForComment(comment({ filePath: 'other.html' }), snapshots)).toBeNull();
  });

  it('rehydrates saved free-pin markers from persisted comment position after iframe reload', () => {
    const saved = comment({
      elementId: 'pin-abc123',
      selector: '[data-od-pin="pin-abc123"]',
      label: 'pin',
      text: '',
      htmlHint: '',
      position: { x: 88, y: 144, width: 24, height: 24 },
    });

    expect(liveSnapshotForComment(saved, new Map())).toMatchObject({
      filePath: 'index.html',
      elementId: 'pin-abc123',
      selector: '[data-od-pin="pin-abc123"]',
      label: 'pin',
      position: { x: 88, y: 144, width: 24, height: 24 },
    });
  });

  it('ignores collapsed live snapshots so deck slide changes do not jump markers to 0,0', () => {
    const saved = comment({ filePath: 'index.html', elementId: 'hero-title' });
    const snapshots = new Map([
      ['hero-title', {
        filePath: 'index.html',
        elementId: 'hero-title',
        selector: '[data-od-id="hero-title"]',
        label: 'h1.hero-title',
        text: '',
        htmlHint: '',
        position: { x: 0, y: 0, width: 0, height: 0 },
      }],
    ]);

    expect(liveSnapshotForComment(saved, snapshots)).toBeNull();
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

describe('resolveCommentAnchor drift ladder', () => {
  function snap(patch: Partial<PreviewCommentSnapshot> & { elementId: string }): PreviewCommentSnapshot {
    return {
      filePath: 'index.html',
      selector: '[data-od-id="hero-title"]',
      label: 'h1.hero-title',
      text: 'Current title',
      htmlHint: '<h1 data-od-id="hero-title">',
      position: { x: 10, y: 20, width: 300, height: 80 },
      ...patch,
    };
  }

  it('anchors on an exact live hit', () => {
    const snapshots = new Map([['hero-title', snap({ elementId: 'hero-title' })]]);
    const res = resolveCommentAnchor(comment({ elementId: 'hero-title' }), snapshots);
    expect(res.state).toBe('anchored');
    expect(res.snapshot?.elementId).toBe('hero-title');
  });

  it('restores the saved pointer point on an exact anchor hit', () => {
    const snapshots = new Map([['hero-title', snap({ elementId: 'hero-title' })]]);
    const res = resolveCommentAnchor(
      comment({
        elementId: 'hero-title',
        position: { x: 10, y: 20, width: 300, height: 80, mx: 210, my: 44 },
      }),
      snapshots,
    );

    expect(res.state).toBe('anchored');
    expect(res.snapshot?.hoverPoint).toEqual({ x: 220, y: 64 });
  });

  it('restores the saved pointer point when a moved element is re-found by content', () => {
    const snapshots = new Map([
      ['path-2-9', snap({ elementId: 'path-2-9', position: { x: 40, y: 900, width: 300, height: 80 } })],
    ]);
    const res = resolveCommentAnchor(
      comment({
        elementId: 'path-1-0',
        position: { x: 10, y: 20, width: 300, height: 80, mx: 170, my: 52 },
        lastGoodPosition: { x: 10, y: 20, width: 300, height: 80 },
      }),
      snapshots,
    );

    expect(res.state).toBe('stale');
    expect(res.snapshot?.hoverPoint).toEqual({ x: 210, y: 952 });
  });

  it.each(['', 'nested-frame:attendance_workbench|'])('restores saved free pins and lost anchors with scope "%s"', (scope) => {
    const savedPosition = { x: 30, y: 40, width: 18, height: 18, mx: 5, my: 6 };
    const freePin = resolveCommentAnchor(
      comment({
        elementId: scope + 'pin-saved',
        selector: scope + '[data-od-pin="pin-saved"]',
        position: savedPosition,
      }),
      new Map(),
    );
    expect(freePin.state).toBe('anchored');
    expect(freePin.snapshot?.hoverPoint).toEqual({ x: 35, y: 46 });

    const lost = resolveCommentAnchor(
      comment({
        elementId: 'gone',
        selector: '[data-od-id="gone"]',
        htmlHint: '<div data-od-id="gone">',
        text: 'No live match',
        position: savedPosition,
        lastGoodPosition: { x: 50, y: 60, width: 18, height: 18 },
      }),
      new Map(),
    );
    expect(lost.state).toBe('lost');
    expect(lost.snapshot?.hoverPoint).toEqual({ x: 55, y: 66 });
  });

  it('keeps a nested marker in its original iframe when another frame has matching content', () => {
    const elementId = 'nested-frame:attendance|dom:original';
    const other = snap({ elementId: 'nested-frame:history|dom:other', text: 'Attendance' });
    const resolved = resolveCommentAnchor(comment({ elementId, text: 'Attendance' }), new Map([[other.elementId, other]]));
    expect(resolved.state).toBe('lost');
    expect(resolved.snapshot?.elementId).toBe(elementId);
  });

  it('moves the saved pointer point with the DOM as the page scrolls', () => {
    const saved = comment({
      elementId: 'hero-title',
      position: { x: 10, y: 20, width: 300, height: 80, mx: 110, my: 24 },
    });
    const first = resolveCommentAnchor(
      saved,
      new Map([['hero-title', snap({ elementId: 'hero-title' })]]),
    );
    const scrolled = resolveCommentAnchor(
      saved,
      new Map([[
        'hero-title',
        snap({ elementId: 'hero-title', position: { x: 10, y: -80, width: 300, height: 80 } }),
      ]]),
    );

    expect(first.snapshot?.hoverPoint).toEqual({ x: 120, y: 44 });
    expect(scrolled.snapshot?.hoverPoint).toEqual({ x: 120, y: -56 });
  });

  it('keeps legacy positions without pointer coordinates working', () => {
    const snapshots = new Map([['hero-title', snap({ elementId: 'hero-title' })]]);
    const res = resolveCommentAnchor(
      comment({
        elementId: 'hero-title',
        position: { x: 10, y: 20, width: 300, height: 80 },
      }),
      snapshots,
    );

    expect(res.state).toBe('anchored');
    expect(res.snapshot?.position).toEqual({ x: 10, y: 20, width: 300, height: 80 });
    expect(res.snapshot?.hoverPoint).toBeUndefined();
  });

  it('flags an exact hit against an older content version as reanchored', () => {
    const snapshots = new Map([['hero-title', snap({ elementId: 'hero-title' })]]);
    const saved = comment({ elementId: 'hero-title', anchoredVersion: 3 });
    expect(resolveCommentAnchor(saved, snapshots, 3).state).toBe('anchored');
    expect(resolveCommentAnchor(saved, snapshots, 5).state).toBe('reanchored');
  });

  it('recovers a moved element by content (stale) when the id no longer matches', () => {
    // The author restructured: the same element now lives under a different
    // render-time id, but its selector + htmlHint are unchanged.
    const snapshots = new Map([
      ['path-2-9', snap({ elementId: 'path-2-9', position: { x: 40, y: 900, width: 300, height: 80 } })],
    ]);
    const res = resolveCommentAnchor(
      comment({ elementId: 'path-1-0', lastGoodPosition: { x: 10, y: 20, width: 300, height: 80 } }),
      snapshots,
    );
    expect(res.state).toBe('stale');
    expect(res.snapshot?.elementId).toBe('path-2-9');
  });

  it('does not fuzzy-match on position alone without a content signal', () => {
    const snapshots = new Map([
      ['other', snap({
        elementId: 'other',
        selector: '[data-od-id="unrelated"]',
        htmlHint: '<section data-od-id="unrelated">',
        text: 'Something else entirely',
        position: { x: 10, y: 20, width: 300, height: 80 },
      })],
    ]);
    // Same position, but nothing about the content matches → lost, not stale.
    const res = resolveCommentAnchor(comment({ elementId: 'gone' }), snapshots);
    expect(res.state).toBe('lost');
  });

  it('loses the anchor and ghosts at the last-good position', () => {
    const res = resolveCommentAnchor(
      comment({
        elementId: 'gone',
        selector: '[data-od-id="gone"]',
        htmlHint: '<div data-od-id="gone">',
        text: 'No live match',
        position: { x: 1, y: 1, width: 5, height: 5 },
        lastGoodPosition: { x: 200, y: 300, width: 120, height: 40 },
      }),
      new Map(),
    );
    expect(res.state).toBe('lost');
    // Ghost renders at last-good, NOT the (possibly stale) creation position.
    expect(res.snapshot?.position).toEqual({ x: 200, y: 300, width: 120, height: 40 });
  });
});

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
