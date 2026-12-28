// Umbau U5b1: the truth table of what draws a text line (interaction/text-item-render-mode.js, TextItem's switches).
// Each row is one situation of the line: at rest, edited (PDFium, DOM fallback, positioned, turned), after a commit
// (PDFium's held picture, the DOM hand-off, the committed picture), a style draft, a drag with PDFium's picture, a
// snapshot preview, a page backed by a preview. The row names the switches that change; the rest must stay as at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  textItemRenderMode, textRenderNeedsSampledAppearance, hasTextAppearanceOverride, textEditObjectDomText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-render-mode.js';

const line = { text: 'Alpha', x: 10, y: 20, w: 50, h: 12, sourceBackground: '#ffffff', color: '#111111' };
const landed = { x: 10, y: 20, w: 50, h: 12 };
const rest = {
  edit: null, editing: false, previewBacked: false, zoom: 1,
  current: line, currentText: 'Alpha', sourceText: 'Alpha',
  dragAppearance: null, sampledAppearance: {},
  onTextEditPreview: () => null, pdfiumFallback: false, onReadTextRunLayout: () => null, richTextFrameDocument: null,
  page: { id: 'p1', rotation: 0 },
  pdfiumHoldText: null, commitHandoff: { held: false },
  restyled: () => false, lastLook: null, lookFields: null,
  pageSurfaceRuntime: () => ({ releaseHandoff: {} }),
  pictureCoveredRef: { current: false }, orientedEditing: false, handoffLiveCommittedRef: { current: null },
};
const edited = { ...line, text: 'Alpha!', currentText: 'Alpha!' };
const committed = { ...edited, liveCommitted: landed };

const SWITCHES = [
  'previewIsSnapshot', 'needsSharperPreview', 'needsSampledAppearance', 'nativeDragPreview', 'nativeRasterDragPreview',
  'useSampledPreview', 'preservePreview', 'pdfiumEligible', 'pdfiumEditing', 'positionedEditorEligible', 'pdfiumHold',
  'committedLook', 'styleDraftCandidate', 'styleDraft', 'domCommitHandoff', 'committedPictureShown', 'domDraftVisible',
  'coverDrawn', 'landedSinceHandoff', 'coverShown', 'domDraftHidden',
];
// At rest an untouched line is the page's: only "committed look" (and PDFium being able to draw it) hold.
const AT_REST = Object.fromEntries(SWITCHES.map(name => [name, false]));
Object.assign(AT_REST, { pdfiumEligible: true, committedLook: true });

const ROWS = [
  ['untouched line at rest', {}, {}],
  ['edited with PDFium drawing the line (PDF-F1)', { editing: true }, {
    committedLook: false, pdfiumEditing: true, needsSampledAppearance: true,
  }],
  ['edited in the DOM fallback: the cover hides the source, the positioned editor may draw', { editing: true, pdfiumFallback: true }, {
    committedLook: false, needsSampledAppearance: true, positionedEditorEligible: true, coverDrawn: true, coverShown: true,
  }],
  ['edited without a PDFium preview, turned text: no cover, no positioned editor', {
    editing: true, onTextEditPreview: null, orientedEditing: true, current: { ...line, angle: 0.5 },
  }, { committedLook: false, needsSampledAppearance: true, pdfiumEligible: false }],
  ['edited rich frame: no positioned editor', { editing: true, pdfiumFallback: true, richTextFrameDocument: { runs: [] } }, {
    committedLook: false, needsSampledAppearance: true, coverDrawn: true, coverShown: true,
  }],
  ['edited on a turned page: no positioned editor', { editing: true, pdfiumFallback: true, page: { id: 'p1', rotation: 90 } }, {
    committedLook: false, needsSampledAppearance: true, coverDrawn: true, coverShown: true,
  }],
  ['an edit waiting for its commit: the DOM draft over the cover', { edit: edited, current: edited, currentText: 'Alpha!' }, {
    committedLook: false, domDraftVisible: true, coverDrawn: true, coverShown: true,
  }],
  ['the commit landed: the page draws it', { edit: committed, current: committed, currentText: 'Alpha!' }, {
    domDraftHidden: true, landedSinceHandoff: true,
  }],
  ['the commit landed and is the one the hand-off began with', {
    edit: committed, current: committed, currentText: 'Alpha!', handoffLiveCommittedRef: { current: landed },
  }, { domDraftHidden: true }],
  ['PDFium\'s last picture held until the page painted the commit', {
    edit: committed, current: committed, currentText: 'Alpha!', pdfiumHoldText: 'Alpha!', commitHandoff: { held: true },
  }, { pdfiumHold: true, domDraftHidden: true, landedSinceHandoff: true }],
  ['a held picture of other text is no hold', {
    edit: committed, current: committed, currentText: 'Alpha!', pdfiumHoldText: 'Alpha', commitHandoff: { held: true },
  }, { domCommitHandoff: true, domDraftVisible: true, landedSinceHandoff: true, coverShown: true }],
  ['the DOM hand-off: draft and cover stay until the page painted the commit', {
    edit: committed, current: committed, currentText: 'Alpha!', commitHandoff: { held: true },
  }, { domCommitHandoff: true, domDraftVisible: true, landedSinceHandoff: true, coverShown: true }],
  ['a style change PDFium draws: no DOM draft, no cover', {
    edit: edited, current: edited, currentText: 'Alpha!', restyled: () => true,
  }, { committedLook: false, styleDraftCandidate: true, styleDraft: true, coverDrawn: true, domDraftHidden: true }],
  ['a style change without a live page: the DOM draft', {
    edit: edited, current: edited, currentText: 'Alpha!', restyled: () => true, pageSurfaceRuntime: () => null,
  }, { committedLook: false, styleDraftCandidate: true, domDraftVisible: true, coverDrawn: true, coverShown: true }],
  ['a turn on release is no style draft', {
    edit: { ...edited, pendingRotationDegrees: 15 }, current: { ...edited, pendingRotationDegrees: 15 }, currentText: 'Alpha!',
    restyled: () => true,
  }, { committedLook: false, domDraftVisible: true, coverDrawn: true, coverShown: true }],
  ['PDFium\'s picture of the committed page covers the draft', {
    edit: edited, current: edited, currentText: 'Alpha!', pictureCoveredRef: { current: true },
  }, { committedLook: false, committedPictureShown: true, coverDrawn: true, domDraftHidden: true }],
  ['a drag with PDFium\'s raster picture: the cover stays under it', {
    dragAppearance: { nativeTextFrameDragPreview: true, previewKind: 'raster' },
  }, { nativeDragPreview: true, nativeRasterDragPreview: true, coverDrawn: true, coverShown: true, domDraftHidden: true }],
  ['a drag with PDFium\'s own picture (not raster): no DOM cover', {
    dragAppearance: { nativeTextFrameDragPreview: true, previewKind: 'vector', glyphDataUrl: 'data:x' },
  }, { nativeDragPreview: true, preservePreview: true, domDraftHidden: true }],
  ['a page backed by a preview draws the edit', { edit: edited, current: edited, currentText: 'Alpha!', previewBacked: true }, {
    committedLook: false, domDraftHidden: true,
  }],
  ['a snapshot preview at zoom 2 asks for a sharper sample, and uses it', {
    edit: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot' },
    current: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot' }, zoom: 2,
    sampledAppearance: { glyphDataUrl: 'data:b' },
  }, {
    committedLook: false, previewIsSnapshot: true, needsSharperPreview: true, needsSampledAppearance: true,
    useSampledPreview: true, preservePreview: true, domDraftVisible: true, coverDrawn: true, coverShown: true,
  }],
  ['a snapshot sampled at this zoom needs no sharper one', {
    edit: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot', sampleRenderScale: 2 },
    current: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot', sampleRenderScale: 2 }, zoom: 2,
  }, { committedLook: false, previewIsSnapshot: true, preservePreview: true, domDraftVisible: true, coverDrawn: true, coverShown: true }],
  ['a snapshot of a line with a chosen font is no snapshot preview', {
    edit: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot', fontOverride: true },
    current: { ...line, dataUrl: 'data:a', preserveSourceAppearance: 'snapshot', fontOverride: true },
  }, { committedLook: false, domDraftVisible: true, coverDrawn: true, coverShown: true }],
];

for (const [name, facts, changes] of ROWS) {
  test(`render mode: ${name}`, () => {
    const mode = textItemRenderMode({ ...rest, ...facts });
    const actual = Object.fromEntries(SWITCHES.map(key => [key, Boolean(mode[key])]));
    assert.deepEqual(actual, { ...AT_REST, ...changes });
  });
}

test('the editor that draws: PDFium, else the positioned editor, never both', () => {
  for (const editing of [false, true]) {
    for (const fallback of [false, true]) {
      for (const preview of [null, () => null]) {
        const mode = textItemRenderMode({ ...rest, editing, pdfiumFallback: fallback, onTextEditPreview: preview });
        assert.equal(Boolean(mode.pdfiumEditing && mode.positionedEditorEligible), false);
        assert.equal(Boolean(mode.pdfiumEditing), editing && !fallback && !!preview);
        assert.equal(Boolean(mode.positionedEditorEligible), editing && !(preview && !fallback));
        // While PDFium draws the line, no DOM cover goes over the page.
        if (mode.pdfiumEditing) assert.equal(Boolean(mode.coverShown), false);
      }
    }
  }
});

test('a JSX condition keeps its falsy value (React draws nothing for it)', () => {
  const mode = textItemRenderMode(rest);
  assert.ok(mode.coverShown === null || mode.coverShown === false || mode.coverShown === undefined, String(mode.coverShown));
});

test('the sampling predicate and the appearance override stay as before', () => {
  assert.equal(hasTextAppearanceOverride({}, { colorOverride: true }), true);
  assert.equal(hasTextAppearanceOverride({ fontSizeOverride: 0 }, {}), false);
  const missing = { sourceBackground: '', color: '', dataUrl: '' };
  assert.equal(textRenderNeedsSampledAppearance(null, false, false, missing, 'a', 'a', false), false);
  assert.equal(textRenderNeedsSampledAppearance(null, true, false, missing, 'a', 'a', false), true);
});

test('a line moved onto another page (TextEditObject) draws DOM text only while PDFium has not painted it', () => {
  const moved = { ...committed, liveCommitted: { ...landed, text: 'Alpha!', uiText: 'Alpha!' } };
  const shown = (facts) => textEditObjectDomText({ editing: false, previewBacked: false, currentText: 'Alpha!', ...facts });
  // Not committed yet: the DOM draft is its only picture.
  assert.equal(shown({ edit: edited }), true);
  // Committed with the text it shows: PDFium's ink alone (note moved-line-double-ink).
  assert.equal(shown({ edit: moved }), false);
  // Typed text not yet committed over an older commit: the draft shows the new text.
  assert.equal(shown({ edit: moved, currentText: 'Alpha!?' }), true);
  // The editor and a preview-backed page draw it themselves.
  assert.equal(shown({ edit: edited, editing: true }), false);
  assert.equal(shown({ edit: edited, previewBacked: true }), false);
});
