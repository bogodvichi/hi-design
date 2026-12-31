import { expect, it } from 'vitest';
import { mergePreviewCommentRecovery, normalizePreviewCommentMarker, previewCommentSourceRevision } from '../../src/api/comments.js';

it('keeps the replay revision across editor typography changes without ignoring application edits', () => {
  const source = '<head><style>body{margin:0}</style></head><body><button>Next</button></body>';
  const style = '<style data-od-manual-edit-runtime-overrides="">body > section:nth-of-type(2) {\n'
    + '  font-size: 18px !important;\n  color: rgb(12, 34, 56) !important;\n}\n</style>';
  const edited = source.replace('</head>', style + '</head>');
  const original = previewCommentSourceRevision(source);
  expect(previewCommentSourceRevision(edited)).not.toBe(original);
  expect(previewCommentSourceRevision(edited, true)).toBe(original);
  const secondRule = '[data-od-id="title"] {\n  line-height: 1.5 !important;\n}\n';
  expect(previewCommentSourceRevision(edited.replace('</style></head>', secondRule + '</style></head>'), true)).toBe(original);
  expect(previewCommentSourceRevision(edited.replace('}\n</style>', '</style>'), true)).not.toBe(original);
  expect(previewCommentSourceRevision(edited.replace('Next', 'Delete'), true)).not.toBe(original);
  expect(previewCommentSourceRevision(edited.replace('margin:0', 'margin:1em'), true)).not.toBe(original);
  expect(previewCommentSourceRevision(edited.replace('font-size: 18px', 'pointer-events: none'), true)).not.toBe(original);
});

const choice = { kind: 'radio', group: 'Action', options: ['Work order', 'Reset'], value: 'Work order' };
const view = { hash: '', choices: [choice] };
const target = { tag: 'textarea', selector: 'form textarea', placeholder: 'Repairs' };
const sourceRevision = '123:abcd';
const marker = {
  anchorId: 'auto_1234567890abcdef', artifactAnchor: { sourceRevision, target, view },
  reference: { view, fingerprint: target, ancestorChain: [], viewportOffset: { x: 0.4, y: 0.7 } },
};

it('round trips observed transitions for both pins and controls and rejects partial paths', () => {
  const node = { tag: 'button', path: '0123456789abcdef', identity: '1000000000000000' };
  const step = { action: 'click', control: node, before: '2222222222222222', effect: '1111111111111111' };
  const replay = { version: 1, sourceRevision, steps: [step], target: node, view: '1111111111111111',
    offset: { x: 0.3, y: 0.2 }, kind: 'element' };
  const read = (plan: unknown) => normalizePreviewCommentMarker({ replay: plan }).replay;
  expect(read({ ...replay, script: 'ignored' })).toEqual(replay);
  const frame = { ...replay, target: { ...node, tag: 'iframe' }, child: replay };
  expect(read({ ...frame, child: { ...replay, script: 'ignored' } })).toEqual(frame);
  expect(read({ ...frame, child: { ...replay, view: 'invalid' } })).toBeUndefined();
  expect(read({ ...replay, child: replay })).toBeUndefined();
  const regional = (region: string) => read({ ...replay, steps: [{ ...step, control: { ...node, region } }] });
  expect(regional('3333333333333333')?.steps[0]?.control.region).toBe('3333333333333333');
  expect(regional('section')).toBeUndefined();
  expect(read({ ...replay, kind: 'point', steps: [] })?.kind).toBe('point');
  const layout = { ...replay, kind: 'point', steps: [], layoutHash: 'abcdabcdabcdabcd' };
  expect(read(layout)).toEqual(layout);
  expect(read({ ...layout, layoutHash: 'section' })).toBeUndefined();
  expect(read({ ...layout, steps: [step] })).toBeUndefined();
  expect(read({ ...layout, kind: 'element' })).toBeUndefined();
  const pagination = { binding: node.path, page: 73, size: 8 };
  const paged = (value: unknown) => read({ ...replay, steps: [{ ...step, pagination: value }] });
  expect(paged({ ...pagination, selector: 'ignored' })?.steps[0]?.pagination).toEqual(pagination);
  for (const invalid of [{ page: 0 }, { page: 1.5 }, { size: -1 }, { binding: '#table' }]) {
    expect(paged({ ...pagination, ...invalid })).toBeUndefined();
  }
  expect(read({ ...replay, steps: [step, { ...step, action: 'submit' }] })).toBeUndefined();
  expect(read({ ...replay, steps: Array(25).fill(step) })).toBeUndefined();
  expect(read({ ...replay, offset: { x: 1.1, y: 0 } })).toBeUndefined();
  expect(read({ ...replay, steps: [{ ...step, before: 'URL' }] })).toBeUndefined();
  expect(read({ ...replay, hit: node.identity })?.hit).toBe(node.identity);
  const caption = { ...replay, hit: node.identity, captionHash: 'abcdabcdabcdabcd' };
  expect(read(caption)).toEqual(caption);
  const direct = { ...caption, target: { ...node, region: node.path }, captionOnTarget: true };
  expect(read(direct)).toEqual(direct);
  expect(read({ ...direct, captionOnParent: true })).toBeUndefined();
  expect(read({ ...direct, captionHash: undefined })).toBeUndefined();
  expect(read({ ...direct, target: node })).toBeUndefined();
  expect(read({ ...direct, captionOnTarget: 'true' })).toBeUndefined();
  expect(read({ ...caption, captionOnParent: true })).toEqual({ ...caption, captionOnParent: true });
  expect(read({ ...replay, captionOnParent: true })).toBeUndefined();
  expect(read({ ...caption, captionOnParent: 2 })).toBeUndefined();
  expect(read({ ...caption, captionHash: 'tooltip text' })).toBeUndefined();
  expect(read({ ...replay, captionHash: caption.captionHash })).toBeUndefined();
  expect(read({ ...replay, kind: 'point', hit: node.identity })).toBeUndefined();
});

it('keeps table header identity separate from paged records and preserves the opener region', () => {
  const row = { cells: ['ID', 'Team'], column: 1, columnKey: 'team', headerRow: true };
  const save = (evidence: unknown) => normalizePreviewCommentMarker({
    ...marker, artifactAnchor: { ...marker.artifactAnchor, row: evidence },
  }).artifactAnchor;
  expect(save(row)?.row).toEqual(row);
  expect(save({ ...row, page: 2 })).toBeUndefined();
  expect(save({ ...row, key: { property: 'id', value: 'R101' } })).toBeUndefined();

  const scope = { tag: 'section', selector: '#list', key: { attribute: 'id', value: 'list' } };
  const table = { sourceRevision, row: { cells: ['R101', 'View'], column: 1 }, scope };
  const step = { kind: 'dialog', action: 'click', trigger: { selector: 'button', tag: 'button', text: 'View' },
    container: { tag: 'dialog', selector: 'dialog', text: 'Details' }, table };
  const read = (scope: unknown) => normalizePreviewCommentMarker({
    ...marker, artifactAnchor: { ...marker.artifactAnchor, display: { view: { hash: '', tabs: [] },
      steps: [{ ...step, table: { ...table, scope } }] } },
  }).artifactAnchor;
  expect(read(scope)?.display?.steps[0]?.table).toEqual(table);
  expect(read({ tag: 'section', selector: '#list', text: 'List' })).toBeUndefined();
});

it('preserves panel and field evidence for live verification of per-mount IDs', () => {
  const field = { selector: '#panel input', tag: 'input', key: { attribute: 'id', value: 'h-id-345-1' },
    placeholder: 'Find a book', label: 'Search', attributes: { 'aria-label': 'Search', type: 'text' } };
  const scope = { selector: '#panel', tag: 'div', key: { attribute: 'id', value: 'panel' }, attributes: { role: 'tabpanel' } };
  const save = (target: unknown, panel: unknown) => normalizePreviewCommentMarker({
    ...marker, artifactAnchor: { ...marker.artifactAnchor, scope: panel, target },
  }).artifactAnchor?.target;
  expect(save(field, scope)?.key).toEqual(field.key);
  expect(save(field, scope)).toMatchObject({ label: 'Search', placeholder: 'Find a book', attributes: field.attributes });
  expect(save(field, undefined)?.key).toEqual(field.key);
  expect(save({ ...field, key: { attribute: 'id', value: 'search' } }, scope)?.key?.value).toBe('search');
});

it('round trips field identity and required choices without persisting typed values', () => {
  const input = { ...marker, artifactAnchor: { ...marker.artifactAnchor, target: { ...target, value: 'private' } } };
  expect(normalizePreviewCommentMarker(normalizePreviewCommentMarker(input))).toEqual(marker);
});

it.each([[{ ...choice, value: 'Other' }], [choice, choice], [{ ...choice, options: ['Work order', 'Work order'] }]].map(choices => ({ choices })))(
  'rejects an automatic marker rather than dropping an invalid choice ($choices)', ({ choices }) => {
    const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...marker.artifactAnchor, view: { ...view, choices } } });
    expect(saved.anchorId).toBeUndefined();
    expect(saved.reference?.unresolved).toMatchObject({ sourceRevision, reason: 'invalidEvidence' });
  },
);

it('keeps scoped dependencies and the selected record through persistence and rejects a partial owner', () => {
  const root = { selector: '#detail', tag: 'section', key: { attribute: 'id', value: 'detail' } };
  const owner = { root, record: { key: 'data-key:order1', tag: 'button', list: { selector: '#list', tag: 'div' }, link: 'controls' } };
  const choices = [{ ...choice, scope: root }];
  const artifactAnchor = { ...marker.artifactAnchor, owner, view: { ...view, choices } };
  const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor });
  expect(normalizePreviewCommentMarker(saved).artifactAnchor).toEqual(artifactAnchor);
  const invalid = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...artifactAnchor, owner: { root, record: {} } } });
  expect(invalid.anchorId).toBeUndefined();
  expect(invalid.reference?.unresolved?.reason).toBe('invalidEvidence');
});

it('preserves a keyed item as the target and rejects a self reference without a key', () => {
  const root = { selector: '#list', tag: 'section' };
  const owner = { root, itemKey: 'vue:row-42', itemSelf: true };
  const artifactAnchor = { ...marker.artifactAnchor, owner };
  const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor });
  expect(normalizePreviewCommentMarker(saved).artifactAnchor?.owner).toEqual(owner);
  const invalid = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...artifactAnchor, owner: { root, itemSelf: true } } });
  expect(invalid.anchorId).toBeUndefined();
  expect(invalid.reference?.unresolved?.reason).toBe('invalidEvidence');
});

it('keeps the full ownership path independently of an executable display', () => {
  const root = { selector: '#details', tag: 'section' };
  const owner = { root, parentKeys: ['data-record-id:r1', 'vue:line2'], itemKey: 'data-key:amount', itemSelf: true,
    record: { key: 'data-key:order1', tag: 'button', list: { selector: '#orders', tag: 'nav' }, link: 'controls' } };
  const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...marker.artifactAnchor, owner } });
  expect(normalizePreviewCommentMarker(saved).artifactAnchor?.owner).toEqual(owner);
  const unresolved = { sourceRevision, reason: 'targetInsufficient', owner };
  const partial = normalizePreviewCommentMarker({ reference: { ...marker.reference, unresolved } });
  expect(normalizePreviewCommentMarker(partial).reference?.unresolved).toEqual(unresolved);
  const broken = { ...owner, parentKeys: ['ok', ''] };
  const invalid = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...marker.artifactAnchor, owner: broken } });
  expect(invalid.reference?.unresolved?.reason).toBe('invalidEvidence');
  expect(invalid.anchorId).toBeUndefined();
});
it('never promotes an ambiguous candidate into executable display steps', () => {
  const candidate = { view: { hash: '' }, steps: [{ kind: 'menu', action: 'click',
    trigger: { selector: 'button', tag: 'button', text: 'Open' }, container: { selector: 'ul', tag: 'ul', text: 'One' } }] };
  const unresolved = { sourceRevision, reason: 'entryAmbiguous', candidate };
  const saved = normalizePreviewCommentMarker({ reference: { ...marker.reference, unresolved: { ...unresolved, display: candidate } } });
  expect(normalizePreviewCommentMarker(saved).reference?.unresolved).toEqual(unresolved);
  const bounds = { x: 1, y: 2, width: 3, height: 4 };
  const recovery = { ...marker, artifactAnchor: { ...marker.artifactAnchor, display: candidate } };
  expect(mergePreviewCommentRecovery({ ...bounds, ...saved }, recovery)).toBeUndefined();
  expect(mergePreviewCommentRecovery(bounds, recovery)?.anchorId).toBe(marker.anchorId);
});

it('distinguishes an empty parent path from missing historical evidence', () => {
  const owner = { root: { selector: '#list', tag: 'section' }, itemKey: 'data-key:entry', parentKeys: [] };
  const artifactAnchor = { ...marker.artifactAnchor, owner, target: { ...target, label: 'Notes' } };
  const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor });
  expect(normalizePreviewCommentMarker(JSON.parse(JSON.stringify(saved))).artifactAnchor).toEqual(artifactAnchor);
});

it('keeps hover opener evidence only for a button click that opens a dialog', () => {
  const step = { kind: 'dialog', action: 'click', trigger: { selector: 'button', tag: 'button', text: 'Edit' },
    container: { selector: 'dialog', tag: 'dialog', text: 'Editor' }, hoverOwnerHash: '1234567890abcdef' };
  const save = (change: object) => normalizePreviewCommentMarker({ ...marker,
    artifactAnchor: { ...marker.artifactAnchor, display: { steps: [{ ...step, ...change }], view: { hash: '' } } },
  }).artifactAnchor;
  expect(save({})?.display?.steps[0]).toEqual(step);
  for (const change of [{ hoverOwnerHash: 'wrong' }, { kind: 'menu' }, { action: 'focus' },
    { trigger: { ...step.trigger, tag: 'a' } }]) expect(save(change)).toBeUndefined();
});

it('rejects malformed layer ownership instead of replaying a partial path', () => {
  const step = { kind: 'dialog', action: 'click', trigger: { selector: 'button', tag: 'button', text: 'Edit' },
    container: { selector: 'dialog', tag: 'dialog', text: 'Editor' } };
  for (const invalid of [{ contentKeys: ['order', ''] }, { contentKeys: [], contentOwner: {} }]) {
    const display = { steps: [{ ...step, ...invalid }], view: { hash: '' } };
    const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...marker.artifactAnchor, display } });
    expect(saved.anchorId).toBeUndefined();
    expect(saved.reference?.unresolved?.reason).toBe('invalidEvidence');
  }
});

it('keeps both sides of a record link, target attributes and each layer’s required choices', () => {
  const root = { selector: '#details', tag: 'div' };
  const record = { key: 'data-key:line', tag: 'button', list: { selector: '#orders', tag: 'nav' }, link: 'controls',
    listKeys: ['data-key:account'], detailKeys: ['data-key:account', 'data-key:order'] };
  const step = { kind: 'dialog', action: 'click', trigger: { selector: '#edit', tag: 'button', text: 'Edit' },
    container: { selector: '#editor', tag: 'dialog', label: 'Order' }, contentKeys: [], contentChoices: [choice] };
  const artifactAnchor = { ...marker.artifactAnchor, target: { ...target, attributes: { name: 'notes', 'data-comment-key': 'field' } },
    owner: { root, record }, display: { steps: [step], view: { hash: '' } } };
  const save = (anchor: unknown) => normalizePreviewCommentMarker(JSON.parse(JSON.stringify({ ...marker, artifactAnchor: anchor })));
  expect(save(artifactAnchor).artifactAnchor).toEqual(artifactAnchor);
  for (const invalid of [
    { ...artifactAnchor, owner: { root, record: { ...record, listKeys: [''] } } },
    { ...artifactAnchor, target: { ...target, attributes: { value: 'private' } } },
    { ...artifactAnchor, display: { ...artifactAnchor.display, steps: [{ ...step, contentChoices: [{}] }] } },
  ]) {
    expect(save(invalid).anchorId).toBeUndefined();
    expect(save(invalid).reference?.unresolved?.reason).toBe('invalidEvidence');
  }
});

it('preserves both sides of an object transition and rejects incomplete evidence', () => {
  const trigger = { tag: 'button', selector: 'button', key: { attribute: 'aria-label', value: 'Edit North' }, text: 'Edit' };
  const caption = { tag: 'span', selector: 'span', text: 'North' };
  const artifactAnchor = { ...marker.artifactAnchor, objectView: { trigger, caption } };
  const saved = normalizePreviewCommentMarker({ ...marker, artifactAnchor });
  expect(normalizePreviewCommentMarker(JSON.parse(JSON.stringify(saved))).artifactAnchor).toEqual(artifactAnchor);
  for (const objectView of [{ trigger }, { caption }, { trigger, caption: { ...caption, text: 'South' } }]) {
    const invalid = normalizePreviewCommentMarker({ ...marker, artifactAnchor: { ...artifactAnchor, objectView } });
    expect(invalid.anchorId).toBeUndefined();
    expect(invalid.reference?.unresolved?.reason).toBe('invalidEvidence');
  }
});

it('keeps detail field and region identities independent of the displayed column count', () => {
  const region = { tag: 'section', selector: 'section', text: 'TeamNorth', detailHash: '0123456789abcdef' };
  const row = { cells: ['North'], column: 0, detailField: 'Team' };
  const save = (field: unknown, scope: unknown) => normalizePreviewCommentMarker({
    ...marker, artifactAnchor: { ...marker.artifactAnchor, row: field, target: { tag: 'td', selector: 'td', text: 'North' } },
    reference: { ...marker.reference, ancestorChain: [{ identity: scope, anchorOffset: { x: 0, y: 0 } }] },
  });
  expect(save(row, region).artifactAnchor?.row).toEqual(row);
  expect(save(row, region).reference?.ancestorChain[0]?.identity).toEqual(region);
  expect(save({ ...row, page: 2 }, region).artifactAnchor).toBeUndefined();
  expect(save({ ...row, detailField: ' ' }, region).artifactAnchor).toBeUndefined();
  expect(save(row, { ...region, detailHash: 'invalid' }).reference?.ancestorChain[0]).toBeUndefined();
});

it('preserves the label or value of a description independently of record rows', () => {
  const detail = { field: 'Site', part: 'value', self: true };
  const save = (data: unknown, row?: unknown) => normalizePreviewCommentMarker({
    ...marker, artifactAnchor: { ...marker.artifactAnchor, detail: data, row },
  }).artifactAnchor;
  expect(save(detail)?.detail).toEqual(detail);
  expect(save({ ...detail, field: '' })).toBeUndefined();
  expect(save({ ...detail, part: 'other' })).toBeUndefined();
  expect(save(detail, { cells: ['North'], column: 0, page: 1 })).toBeUndefined();
});

it('preserves overlapping input on one control and rejects invented event sequences', () => {
  const key = '0123456789abcdef';
  const control = { tag: 'button', identity: key, path: key };
  const step = { action: 'click', control, before: 'fedcba9876543210', effect: key, precedingActions: ['hover', 'pointerdown'] };
  const replay = { version: 1, sourceRevision, kind: 'element', target: { ...control, tag: 'iframe' },
    offset: { x: 0.5, y: 0.4 }, view: key, steps: [step] };
  expect(normalizePreviewCommentMarker({ replay }).replay).toEqual(replay);
  for (const invalid of [{ action: 'pointerdown' }, { action: 'hover' }, { precedingActions: ['hover', 'click'] },
    { precedingActions: ['hover', 'pointerdown', 'pointerdown'] }, { precedingActions: [] }, { precedingActions: 'hover' }]) {
    expect(normalizePreviewCommentMarker({ replay: { ...replay, steps: [{ ...step, ...invalid }] } })).toEqual({ replayIncomplete: true });
  }
});

it('preserves required local choice and group evidence through nested replay normalization', () => {
  const key = '0123456789abcdef';
  const control = { tag: 'button', identity: key, path: key };
  const choice = { before: 'fedcba9876543210', after: key };
  const child = { version: 1, sourceRevision, kind: 'element', target: { ...control, context: key },
    offset: { x: 0.5, y: 0.4 }, view: key, steps: [{ action: 'click', control, before: key, effect: key, choice }] };
  const replay = { ...child, target: { ...control, tag: 'iframe' }, steps: [], child };
  expect(normalizePreviewCommentMarker({ replay }).replay).toEqual(replay);
  choice.after = 'invalid';
  const incomplete = normalizePreviewCommentMarker({ replay });
  expect(normalizePreviewCommentMarker(incomplete)).toEqual({ replayIncomplete: true });
  expect(normalizePreviewCommentMarker({ replay }).replay).toBeUndefined();
});
