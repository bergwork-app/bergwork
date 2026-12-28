import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

async function workerRuntime(t) {
  const url = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(url);
  const source = await readFile(url, 'utf8');
  const bundle = await build({
    stdin: {
      contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, checkpointBindingRecords, putSessionResource, applySessionTransaction, saveDocument, base14FontIdentitiesMatch, fidelityBaselineYieldChannel };`,
      resolveDir: dirname(filename), sourcefile: filename,
    },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) }, external: ['harfbuzzjs'],
  });
  const module = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(url), module, module.exports,
    filename, dirname(filename),
  );
  t.after(() => {
    module.exports.fidelityBaselineYieldChannel?.port1.close();
    module.exports.fidelityBaselineYieldChannel?.port2.close();
  });
  return module.exports;
}

async function fragmentedHelveticaFixture(standardFont = StandardFonts.Helvetica) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 480]);
  const font = await document.embedFont(standardFont);
  let x = 70;
  for (const fragment of ['Complete ', 'fragmented ', 'line']) {
    page.drawText(fragment, { x, y: 360, size: 24, font });
    x += font.widthOfTextAtSize(fragment, 24);
  }
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('distinct Base14 handles require matching program, descriptor, and glyph metrics', async t => {
  const api = await workerRuntime(t);
  const identity = {
    baseFont: 'Helvetica', embedded: false, fontSize: 24, familyName: 'Helvetica',
    flags: 32, weight: 400, italicAngle: 0, ascent: 17.25, descent: -5.25,
    glyphWidths: [4, 8, null],
    fontData: { available: true, valid: true, byteLength: 4, hash: 'same-program' },
  };
  assert.equal(api.base14FontIdentitiesMatch(identity, structuredClone(identity)), true);
  assert.equal(api.base14FontIdentitiesMatch(identity, {
    ...structuredClone(identity), fontData: { ...identity.fontData, hash: 'different-program' },
  }), false);
  assert.equal(api.base14FontIdentitiesMatch(identity, {
    ...structuredClone(identity), flags: 4,
  }), false);
  assert.equal(api.base14FontIdentitiesMatch(identity, {
    ...structuredClone(identity), glyphWidths: [4, 9, null],
  }), false);
});

test('pasted Base14 fragments remain exactly editable before and after a move', async t => {
  const api = await workerRuntime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  try {
  for (const [label, standardFont, moveBeforeEdit] of [
    ['regular-direct', StandardFonts.Helvetica, false],
    ['regular-moved', StandardFonts.Helvetica, true],
    ['oblique-moved', StandardFonts.HelveticaOblique, true],
    ['bold-oblique-moved', StandardFonts.HelveticaBoldOblique, true],
  ]) {
  const bytes = await fragmentedHelveticaFixture(standardFont);
  const session = api.openEngineSession(pdfium, {
    payload: { bytes, requestedSessionId: `base14-fragmented-paste-${label}`, warmFidelityBaseline: false },
  });
  let reopened = null;
  try {
    const phrase = 'Complete fragmented line';
    const sourceObjects = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .filter(object => object.typeName === 'text' && !object.nested)
      .sort((left, right) => left.bounds.left - right.bounds.left);
    assert.equal(sourceObjects.length, 3);
    const sourceSeed = api.checkpointBindingRecords(session)
      .find(binding => binding.stableId === sourceObjects[0].stableId);
    const logicalSeed = { ...sourceSeed, logicalTextGroup: {
      text: phrase,
      bounds: {
        left: sourceObjects[0].bounds.left,
        bottom: Math.min(...sourceObjects.map(object => object.bounds.bottom)),
        right: sourceObjects.at(-1).bounds.right,
        top: Math.max(...sourceObjects.map(object => object.bounds.top)),
      },
      members: sourceObjects.map(object => ({ locator: object.locator, fingerprint: object.fingerprint })),
    } };
    const hash = createHash('sha256').update(bytes).digest('hex');
    await api.putSessionResource(pdfium, session, {
      kind: 'pdf-snapshot', hash, bytes, bindings: [logicalSeed],
    });
    const pasted = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'paste-fragments', revision: 0,
      payload: { commands: [{
        commandId: 'paste-fragments', type: 'object.paste', targetId: 'fragment-copy',
        payload: { pageIndex: 0, resourceHash: hash, sourceStableId: logicalSeed.stableId,
          sourceText: phrase, transform: [1, 0, 0, 1, 16, -16] },
      }] },
    });
    assert.equal(pasted.effects[0].logicalObjectCount, 3);
    let copied = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .find(object => object.stableId === 'fragment-copy');
    assert.equal(copied?.text, phrase);

    let revision = 1;
    if (moveBeforeEdit) {
      const matrix = copied.matrix;
      const moved = await api.applySessionTransaction(pdfium, session, {
        transactionId: 'move-pasted-fragments', revision,
        payload: { commands: [{
          commandId: 'move-pasted-fragments', type: 'object.transform', targetId: 'fragment-copy',
          payload: { pageIndex: 0, semanticText: true, sourceText: phrase,
            matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e + 20, matrix.f - 12] },
        }] },
      });
      assert.equal(moved.effects[0].logicalObjectCount, 3, label);
      revision += 1;
    }

    const replacement = 'COPIED FOLLOWUP';
    const edited = await api.applySessionTransaction(pdfium, session, {
      transactionId: 'edit-pasted-fragments', revision,
      payload: { commands: [{
        commandId: 'edit-pasted-fragments', type: 'text.replace', targetId: 'fragment-copy',
        payload: { pageIndex: 0, semanticText: true, sourceText: phrase, text: replacement,
          fontOverride: false, fontSizeOverride: false },
      }] },
    });
    assert.equal(edited.effects[0].removedObjectCount, 3);
    assert.equal(edited.effects[0].fontPolicy, 'line-fonts-kept');
    assert.notEqual(edited.effects[0].fontPolicy, 'standard-font-fallback');

    reopened = api.openEngineSession(pdfium, {
      payload: { bytes: api.saveDocument(pdfium, session.documentHandle),
        requestedSessionId: 'base14-fragmented-paste-reopen', warmFidelityBaseline: false },
    });
    assert.ok(api.inspectSessionPage(pdfium, reopened, { pageIndex: 0 }).objects
      .some(object => object.text === replacement));
  } finally {
    if (reopened) api.closeEngineSession(pdfium, reopened);
    api.closeEngineSession(pdfium, session);
  }
  }
  } finally {
    pdfium.FPDF_DestroyLibrary();
  }
});
