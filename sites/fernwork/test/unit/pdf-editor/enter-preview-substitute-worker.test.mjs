import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

// Enter in a line whose font lacks a letter of the new one (74 of 179 lines of real files, 2026-12-24): the commit takes the twin
// of the font, the preview knew only the refusal of a single line. It gave up, and until the commit the new line stood behind
// the old one. It asks for the twin now and draws the two lines with it.
let worker;
before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest', 'enqueueSessionOperation', 'putSessionResource', 'initializeComplexTextShaper'] });
  await worker.api.initializeComplexTextShaper(() => import(new URL('../../../../../node_modules/harfbuzzjs/dist/index.mjs', import.meta.url).href)); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

test('a line typed below with letters its font lacks is drawn below, in the twin the commit takes', async t => {
  serveBundledFontsToWorker(t);
  const session = worker.open(new Uint8Array(await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url))));
  const line = worker.inspect(session).textLines[0];
  const bytes = new Uint8Array(await readFile(new URL('../../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSerif-Regular.ttf', import.meta.url)));
  const hash = createHash('sha256').update(bytes).digest('hex');
  await worker.api.putSessionResource(worker.pdfium, session, { hash, kind: 'font', format: 'ttf', bytes });
  const text = `${line.text}\nQ`;
  const fields = { pageIndex: 0, sourceText: line.text, text, fontSize: line.fontSize, fontWeight: '400', fontStyle: 'normal' };
  const block = { width: 300, height: line.fontSize * 1.2, fontSize: line.fontSize, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
  const frame = extra => ({ type: 'text-block.replace', payload: { ...fields, textBlock: true, semanticText: true, block, ...extra } });
  const draw = async (seq, extra = {}) => (await worker.api.executeEngineSessionRequest(worker.pdfium, { requestId: `r${seq}`, type: 'textEditPreview', sessionId: session.id, revision: session.revision,
    payload: { ...fields, op: 'render', editId: 'edit', seq, scale: 1, stableId: line.stableId, frame: frame({}), ...extra } })).response.result;
  const asked = await draw(1);
  assert.equal(asked.supported, true, asked.reason);
  assert.ok(asked.fontSubstitute?.fontName, 'the twin of this font is asked for');
  const retry = { substitute: { hash }, frameSubstitute: frame({ fontOverride: true, fontResourceHash: hash, fontResourceHashes: [hash] }) };
  const drawn = await draw(1, retry);
  assert.deepEqual([drawn.supported, drawn.route, drawn.text], [true, 'frame', text], drawn.reason);

  // The next key arrived while the first draft's font loaded. Its surfaces and its priority in the queue
  // must survive a retry of the older draft, whether that older message arrives before or after painting.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const busy = worker.api.enqueueSessionOperation(session, () => gate);
  const newer = draw(2, { ...retry, surfaces: [] });
  const late = draw(1, { ...retry, surfaces: [{ width: 10, height: 10 }] });
  release();
  await busy;
  assert.equal((await late).superseded, true);
  assert.equal((await newer).text, text);
  assert.deepEqual(session.textEditSurfaces.list, []);
  assert.equal((await draw(1, retry)).superseded, true);
});

// The letters are there, only the space is not (TeX's fonts): the commit takes the twin, the preview drew "AnßdieserßStelle" in the font itself.
test('a font that cannot write its space: the twin is asked for, too', async t => {
  serveBundledFontsToWorker(t);
  const session = worker.open(new Uint8Array(await readFile(new URL('../../fixtures/text-edit/no-space-glyph.pdf', import.meta.url))));
  const line = worker.inspect(session).textLines[0];
  assert.match(line.text, /\S \S/u);
  const text = `${line.text}\n${line.text[0]}`;
  const fields = { pageIndex: 0, sourceText: line.text, text, fontSize: line.fontSize, fontWeight: '400', fontStyle: 'normal' };
  const block = { width: 300, height: line.fontSize * 1.2, fontSize: line.fontSize, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
  const { result } = (await worker.api.executeEngineSessionRequest(worker.pdfium, { requestId: 'r1', type: 'textEditPreview', sessionId: session.id, revision: session.revision,
    payload: { ...fields, op: 'render', editId: 'edit', seq: 1, scale: 1, stableId: line.stableId, frame: { type: 'text-block.replace', payload: { ...fields, textBlock: true, semanticText: true, block } } } })).response;
  assert.ok(result.fontSubstitute?.fontName, result.reason || 'drawn in the font itself');
});
