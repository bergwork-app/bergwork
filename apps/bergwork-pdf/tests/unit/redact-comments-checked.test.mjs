import { t as tr, locale as pdfLocale, fmt } from '../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { annotationTextsFromNative } from '../../../../packages/pdf-editor/src/pdf-editor/engine/native-page-markup.js';
import { replyRemovalPlan } from '../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { replaceQueryInText, textContainsQuery } from '../../../../packages/pdf-editor/src/pdf-editor/model/redaction-geometry.js';
import { annotationsHolding } from '../../../../packages/pdf-editor/src/pdf-editor/model/redaction-search.js';

// "Removed from 1 comment" must be true (click test of 27 December): the editor's own code, with a document that keeps the words.
const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const body = (from, to) => shell.slice(shell.indexOf(from), shell.indexOf(to, shell.indexOf(from)));

/** `inFile`: the notes the document holds after the words were taken out; `rewrites`: the engine really changes them. */
function marking({ annotations, inFile, rewrites = false, fails = false }) {
  const doc = { id: 'a', bookmarks: [], metadata: {}, pages: [{ id: 'p1', sourceIndex: 0 }], annotations }, deleted = [];
  let file = inFile;
  const env = {
    tr, pdfLocale, fmt,
    useCallback: f => f, activeDoc: doc, workspaceSnapshotRef: { current: { docs: [doc] } }, waitForLiveRuntimeCommits: async () => {}, updateDoc: () => true,
    livePdfRuntimeRef: { current: { engine: { readAnnotations: async () => { if (fails) throw new Error('closed');
      return { pages: [{ pageIndex: 0, annotations: file.map(item => ({ subtype: 1, rect: [10, 10, 30, 30], objectNumber: item.number, entries: { Contents: `(${item.text})` } })) }] }; } } } },
    updateAnnotation: () => { if (rewrites) file = file.map(item => ({ ...item, text: 'x' })); },
    commitGeneratedAnnotations: async (label, create, ids) => { if (ids) { deleted.push(...ids); file = file.filter(item => !annotations.some(known => ids.has(known.id) && known.annotationObjectNumber === item.number)); } return true; },
    commitNativeAnnotationChange: async () => {}, replyRemovalPlan, annotationTextsFromNative, annotationsHolding, textContainsQuery, replaceQueryInText, normalizeBookmarks: items => items, buildPdfOutlineItems: async () => [], uid: () => 'new',
    pdfBoundsToDisplayRect: (_, box) => ({ x: box.left, y: 100 - box.top, w: box.right - box.left, h: box.top - box.bottom }), console: { warn() {} },
  };
  const mark = Function(...Object.keys(env), `${body('function rectIntersectsRect(', 'function pointInRect(')}\n${body('  const markRedactionMatches = useCallback', '  // PDF to images (page-image-export.jsx)')}\nreturn markRedactionMatches;`)(...Object.values(env));
  const run = spared => mark([], { removeElsewhere: true, query: 'Beispiel', elsewhere: { annotations: annotations.map(item => item.id) }, ...(spared ? { spared } : {}) });
  return { run, deleted };
}
const note = (number, id = 'n1') => ({ id, pageId: 'p1', type: 'comment', text: 'Beispiel ruft an', annotationObjectNumber: number });

test('a comment the engine rewrites is said to be rewritten', async () => {
  const { run, deleted } = marking({ annotations: [note(7)], inFile: [{ number: 7, text: 'Beispiel ruft an' }], rewrites: true });
  assert.deepEqual([await run(), deleted], [{ ok: true, message: 'Removed from 1 comment.' }, []]);
});

test('one that keeps the words is deleted, and that is said', async () => {
  const { run, deleted } = marking({ annotations: [note(7)], inFile: [{ number: 7, text: 'Beispiel ruft an' }] });
  assert.deepEqual([await run(), deleted], [{ ok: true, message: '1 comment could not be rewritten and was deleted.' }, ['n1']]);
});

for (const number of [null, undefined]) test(`one just made, without a number (${number}), that keeps the words is no success and no other comment is taken for it`, async () => {
  const { run, deleted } = marking({ annotations: [note(number)], inFile: [{ number, text: 'Beispiel ruft an' }] });
  assert.deepEqual([await run(), deleted], [{ ok: false, message: 'A comment on page 1 still has the text. Delete it before you save.' }, []]);
});

test('a comment the user took out of the list is left alone, one that lies over it is not', async () => {
  const { run } = marking({ annotations: [note(7)], inFile: [{ number: 9, text: 'Beispiel ruft an' }] });
  assert.equal((await run([{ pageId: 'p1', x: 10, y: 70, w: 20, h: 20 }])).ok, true);
  assert.equal((await run([{ pageId: 'p1', x: 12, y: 72, w: 5, h: 5 }])).ok, false);
});

test('comments that cannot be read again: it is said that nobody could check', async () => {
  const { run } = marking({ annotations: [note(7)], inFile: [], fails: true });
  assert.deepEqual(await run(), { ok: false, message: 'It could not be checked whether the comments still have the text. Look at them yourself before you save.' });
});

test('only the reply goes: its comment stays, an answer to it answers the comment, and Undo puts each one back at its place', () => {
  const record = (index, objectNumber, more = {}) => ({ index, objectNumber, stableId: `s${objectNumber}`, ...more });
  const before = [record(0, 10, { popupObjectNumber: 11 }), record(1, 11), record(2, 12, { inReplyToObjectNumber: 10, popupObjectNumber: 15 }), record(3, 13, { inReplyToObjectNumber: 12 }),
    record(4, 14, { inReplyToObjectNumber: 10 }), record(5, 15), record(6, 16)];
  const page = before.map(item => ({ ...item })), gone = new Map();
  const apply = ({ payload }) => {
    const at = number => page.findIndex(item => item.objectNumber === number);
    if (payload.deleted) for (const number of payload.removeObjectNumbers) gone.set(number, page.splice(at(number), 1)[0]);
    else if (payload.reattach) for (const { objectNumber, annotationIndex } of payload.reattach) page.splice(annotationIndex, 0, gone.get(objectNumber));
    else page[at(payload.annotationObjectNumber)].inReplyToObjectNumber = payload.inReplyTo.objectNumber;
  };
  const plan = replyRemovalPlan({ pageIndex: 0, annotations: before }, [12, 14]);
  plan.commands.forEach(apply);
  assert.deepEqual(page.map(item => [item.objectNumber, item.inReplyToObjectNumber]), [[10, undefined], [11, undefined], [13, 10], [16, undefined]]);
  plan.inverseCommands.forEach(apply);
  assert.deepEqual(page, before);
});
