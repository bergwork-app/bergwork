import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const output = process.argv[2];
const options = process.argv.slice(3);
const overflow = options.find(value => value === 'visible' || value === 'clip') || 'visible';
const upperPaint = options.includes('upper-paint');
if (!output || options.some(value => !['visible', 'clip', 'upper-paint'].includes(value))) {
  throw new Error('Usage: node create-rich-overflow-drag-fixture.mjs <output.pdf> [visible|clip] [upper-paint]');
}
const TEXT = 'ALPHA BAND ONE\nALPHA BAND TWO\nALPHA BAND THREE';
const workerUrl = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const workerFilename = fileURLToPath(workerUrl);
const workerSource = await readFile(workerUrl, 'utf8');
const bundle = await build({
  stdin: { contents: `${workerSource}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`, resolveDir: dirname(workerFilename), sourcefile: workerFilename },
  bundle: true, write: false, platform: 'node', format: 'cjs',
  define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
});
const module = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), module, module.exports, workerFilename, dirname(workerFilename),
);
const api = module.exports;
const pdfium = await api.init({ wasmBinary: await readFile(new URL('../../../../packages/pdf-editor/pdfium/runtime/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();

const document = await PDFDocument.create();
const page = document.addPage([612, 600]);
const font = await document.embedFont(StandardFonts.Helvetica);
page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F0: font.ref } }));
// The owned source starts at the requested native PDF point. The transaction
// below, rather than pdf-lib, is authoritative for the verified frame.
const checker = [];
for (let row = 0; row < 8; row += 1) for (let column = 0; column < 10; column += 1) {
  checker.push(`${(row + column) % 2 ? '0.95 0.48 0.18' : '0.12 0.72 0.52'} rg ${column * 62} ${row * 75} 62 75 re f`);
}
page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream(
  `${checker.join('\n')}\nq BT /F0 24 Tf 0.12549 0.28235 0.69020 rg 1 0 0 1 100 370 Tm (ALPHA BAND ONE) Tj ET Q${
    upperPaint ? '\nq 0.32 0.12 0.72 rg 370 270 80 180 re f Q' : ''}`,
)));
const input = new Uint8Array(await document.save({ useObjectStreams: false }));
const session = api.openEngineSession(pdfium, { payload: { bytes: input, requestedSessionId: 'rich-overflow-drag-fixture', warmFidelityBaseline: false } });
try {
  const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
  if (!target) throw new Error('Fixture source text was not inspected.');
  const style = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal', fontSize: 24, color: '#2048b066' };
  const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
  const richTextDocument = { version: 1, ...createRichTextDocument({
    text: TEXT, fontResources: [style], defaultCharacterStyle: style,
    defaultParagraphStyle: paragraph, runs: [{ start: 0, end: TEXT.length, style }],
  }) };
  const result = await api.applySessionTransaction(pdfium, session, { transactionId: 'make-frame', revision: 0, payload: { commands: [{
    commandId: 'make-frame', type: 'text-block.replace', targetId: target.stableId,
    payload: { pageIndex: 0, sourceText: target.text, text: TEXT, richTextDocument,
      block: { width: 260, height: 24, fontSize: 24, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow } },
  }] } });
  if (result?.committedRevision !== 1 || session.revision !== 1) {
    throw new Error('Fixture frame transaction did not commit exactly once.');
  }
  const bytes = api.saveDocument(pdfium, session.documentHandle);
  await writeFile(resolve(output), bytes);
  process.stdout.write(`${JSON.stringify({ text: TEXT, overflow, upperPaint, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })}\n`);
} finally {
  api.closeEngineSession(pdfium, session);
  api.fidelityBaselineYieldChannel?.port1.close();
  api.fidelityBaselineYieldChannel?.port2.close();
}
