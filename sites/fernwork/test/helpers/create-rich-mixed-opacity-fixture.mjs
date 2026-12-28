import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createRichTextDocument } from '../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const output = process.argv[2];
if (!output) throw new Error('Usage: node create-rich-mixed-opacity-fixture.mjs <output.pdf>');
const workerUrl = new URL('../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
const workerFilename = fileURLToPath(workerUrl);
const source = await (await import('node:fs/promises')).readFile(workerUrl, 'utf8');
const bundle = await build({
  stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, inspectSessionPage, applySessionTransaction, saveDocument, fidelityBaselineYieldChannel };`, resolveDir: dirname(workerFilename), sourcefile: workerFilename },
  bundle: true, write: false, platform: 'node', format: 'cjs',
  define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
});
const module = { exports: {} };
new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
  { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), module, module.exports, workerFilename, dirname(workerFilename),
);
const api = module.exports;
const pdfium = await api.init({ wasmBinary: await (await import('node:fs/promises')).readFile(new URL('../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)) });
pdfium.PDFiumExt_Init();
const sourcePdf = await PDFDocument.create();
const page = sourcePdf.addPage([360, 220]);
const font = await sourcePdf.embedFont(StandardFonts.Helvetica);
page.node.set(PDFName.of('Resources'), sourcePdf.context.obj({ Font: { F0: font.ref } }));
page.node.set(PDFName.of('Contents'), sourcePdf.context.register(sourcePdf.context.flateStream('BT /F0 20 Tf 0 0 0 rg 1 0 0 1 40 140 Tm (MIXED ALPHA) Tj ET')));
const input = new Uint8Array(await sourcePdf.save({ useObjectStreams: false }));
const session = api.openEngineSession(pdfium, { payload: { bytes: input, requestedSessionId: 'mixed-alpha-fixture', warmFidelityBaseline: false } });
try {
  const target = api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects.find(object => object.typeName === 'text' && !object.nested);
  if (!target) throw new Error('Fixture source text was not inspected.');
  const regular = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
  const italic = { resourceId: 'base14:Times-BoldItalic', kind: 'base14', family: 'Times', weight: '700', style: 'italic' };
  const first = { ...regular, fontSize: 20, color: '#1649a366' };
  const second = { ...italic, fontSize: 24, color: '#c42b38cc' };
  const paragraph = { alignment: 'start', lineHeight: 1.2, spaceBefore: 0, spaceAfter: 0, indentStart: 0, indentEnd: 0, firstLineIndent: 0, list: null };
  const rich = { version: 1, ...createRichTextDocument({
    text: 'MIXED ALPHA', fontResources: [regular, italic], defaultCharacterStyle: first,
    defaultParagraphStyle: paragraph,
    runs: [{ start: 0, end: 5, style: first }, { start: 5, end: 11, style: second }],
  }) };
  await api.applySessionTransaction(pdfium, session, { transactionId: 'mixed-alpha', revision: 0, payload: { commands: [{
    commandId: 'mixed-alpha', type: 'text-block.replace', targetId: target.stableId,
    payload: { pageIndex: 0, sourceText: rich.text, text: rich.text, richTextDocument: rich,
      block: { width: 220, height: 42, fontSize: 20, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' } },
  }] } });
  const bytes = api.saveDocument(pdfium, session.documentHandle);
  await writeFile(resolve(output), bytes);
  process.stdout.write(`${JSON.stringify({ sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length })}\n`);
} finally {
  api.closeEngineSession(pdfium, session);
  api.fidelityBaselineYieldChannel?.port1.close();
  api.fidelityBaselineYieldChannel?.port2.close();
}
