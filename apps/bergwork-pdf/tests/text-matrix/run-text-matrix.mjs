#!/usr/bin/env node
// Changing text in real-world PDFs, judged by the saved file: the operations and the verdict of
// sites/fernwork/test/e2e/pdf-real-text-edit.spec.ts, but through the PDFium worker in Node instead of the page. No
// browser: the whole set takes minutes, and it runs where browsers must not (docs/testing/STRATEGY.md). What only the
// page can show (the picture while typing, the field, undo) stays with the spec.
//
//   npm run test:text-matrix -w @bergwork/pdf -- [--satz klein|gross] [--jobs 4] [--datei <id|pfad> --seite 1] [--out dir]
//
// One JSON line per cell (file x operation) in <out>/zellen.jsonl. Exit code 1 when a cell fails that is not listed in
// open-cases.json, or a listed one works again: that list only shrinks.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const at = file => pathToFileURL(path.join(root, file));
const argv = process.argv.slice(2);
const arg = (name, fallback = '') => { const index = argv.indexOf(`--${name}`); return index < 0 ? fallback : argv[index + 1]; };
const corpus = process.env.BERGWORK_PDF_CORPUS || path.join(os.homedir(), 'Workspace', 'bergwork-pdf-corpus');
const out = path.resolve(arg('out', path.join(here, '..', '.out', 'text-matrix')));
const set = JSON.parse(readFileSync(new URL(at('sites/fernwork/test/fixtures/text-edit-corpus.json')), 'utf8')).files;
const fixtures = ['no-space-glyph', 'simple-subset'].map(name => ({
  id: `fixture/${name}.pdf`, file: path.join(root, 'sites/fernwork/test/fixtures/text-edit', `${name}.pdf`), group: 'selbst erzeugt', page: 1, small: true }));
const files = arg('datei') ? [{ id: arg('datei'), group: 'eigene', page: Number(arg('seite', 1)) }]
  : [...fixtures, ...set].filter(item => arg('satz', 'gross') !== 'klein' || item.small);
const pathOf = item => item.file || (path.isAbsolute(item.id) ? item.id : path.join(corpus, item.id));

if (arg('teil')) await measure();
else await main();

async function main() {
  mkdirSync(out, { recursive: true });
  // Asked for, a measurement without its files is no result.
  const missing = files.filter(item => !existsSync(pathOf(item)));
  if (missing.length) {
    console.error(`${missing.length} corpus files are missing (apps/bergwork-pdf/tests/corpus/fetch-corpus.mjs), e.g. ${missing[0].id}`);
    process.exit(1);
  }
  const jobs = Math.min(files.length, Number(arg('jobs', 4)));
  const parts = await Promise.all(Array.from({ length: jobs }, (_, part) => new Promise(resolve => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv, '--teil', String(part), '--teile', String(jobs)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; let errors = '';
    child.stdout.on('data', data => { text += data; });
    child.stderr.on('data', data => { errors += data; });
    child.on('close', code => resolve({ code, text, errors }));
  })));
  for (const { code, errors } of parts) if (code) { console.error(errors.slice(-2000)); process.exit(1); }
  const cells = parts.flatMap(part => part.text.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line)));
  writeFileSync(path.join(out, 'zellen.jsonl'), cells.map(cell => `${JSON.stringify(cell)}\n`).join(''));
  const byFile = new Map();
  for (const cell of cells) byFile.set(cell.datei, [...(byFile.get(cell.datei) || []), cell]);
  const measured = [...byFile.values()].filter(list => list.some(cell => cell.ergebnis !== 'nicht-anwendbar'));
  const good = measured.filter(list => list.every(cell => cell.ergebnis !== 'rot'));
  console.log(`${good.length} of ${measured.length} files in order (${byFile.size - measured.length} without editable text)`);
  const open = arg('datei') ? {} : JSON.parse(readFileSync(path.join(here, 'open-cases.json'), 'utf8'));
  const name = cell => `${cell.datei} ${cell.bedienung}`;
  const red = cells.filter(cell => cell.ergebnis === 'rot');
  const fresh = red.filter(cell => !(name(cell) in open));
  const names = new Set(cells.map(name)); const redNames = new Set(red.map(name));
  const fixed = Object.keys(open).filter(key => names.has(key) && !redNames.has(key));
  for (const cell of fresh) console.log(`NEW    ${name(cell)}: ${cell.grund}`);
  for (const key of fixed) console.log(`FIXED  ${key}: remove it from open-cases.json`);
  console.log(`${red.length} red cells: ${fresh.length} new, ${red.length - fresh.length} known; ${fixed.length} listed ones work again`);
  process.exit(fresh.length || fixed.length ? 1 : 0);
}

async function engine() {
  const { build } = await import(at('packages/pdf-editor/node_modules/esbuild/lib/main.js'));
  const workerUrl = at('packages/pdf-editor/src/pdfium-worker.js'); const filename = fileURLToPath(workerUrl);
  const names = ['init', 'initializeComplexTextShaper', 'openEngineSession', 'closeEngineSession', 'inspectSessionPage',
    'applySessionTransaction', 'putSessionResource', 'saveDocument'];
  const bundle = await build({ stdin: { contents: `${await readFile(workerUrl, 'utf8')}\nexport { ${names.join(', ')} };`,
    resolveDir: path.dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, logLevel: 'error' });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, path.dirname(filename));
  const api = instance.exports;
  await api.initializeComplexTextShaper(() => import(at('node_modules/harfbuzzjs/dist/index.mjs')));
  const pdfium = await api.init({ wasmBinary: await readFile(at('packages/pdf-editor/pdfium/runtime/pdfium.wasm')) });
  pdfium.PDFiumExt_Init();
  return { api, pdfium };
}

async function measure() {
  const M = await import(at('sites/fernwork/test/support/text-edit-measure.mjs'));
  const { supplementFamily } = await import(at('packages/pdf-editor/src/pdf-editor/model/text-font-supplement.js'));
  const { api, pdfium } = await engine();
  const say = cell => process.stdout.write(`${JSON.stringify(cell)}\n`);
  mkdirSync(path.join(out, 'pdf'), { recursive: true });
  let counter = 0; const next = prefix => { counter += 1; return `${prefix}${counter}`; };
  const upright = inspection => (inspection.textLines || []).filter(line => line.kind === 'text' && line.renderMode !== 3 && Math.abs(line.angle || 0) < 0.5);

  for (const item of files.filter((_, index) => index % Number(arg('teile')) === Number(arg('teil')))) {
    const file = pathOf(item); const bytes = new Uint8Array(await readFile(file));
    const about = { datei: item.id, erzeuger: item.group };
    const { height, words } = await M.popplerWords(file, item.page); const glyphs = await M.mupdfGlyphs(file, item.page);
    const open = () => api.openEngineSession(pdfium, { payload: { bytes: new Uint8Array(bytes), requestedSessionId: next('s'), warmFidelityBaseline: false } });
    const inspect = session => upright(api.inspectSessionPage(pdfium, session, { pageIndex: item.page - 1, fontNames: true }));
    const first = open(); const lines = inspect(first); api.closeEngineSession(pdfium, first);
    const candidates = lines.map((line, index) => {
      const box = line.pageBounds; const top = height - box.top; const bottom = height - box.bottom;
      const inside = words.filter(word => (word.x0 + word.x1) / 2 > box.left && (word.x0 + word.x1) / 2 < box.right &&
        (word.y0 + word.y1) / 2 > top && (word.y0 + word.y1) / 2 < bottom);
      return { index, words: inside, word: M.wordToEdit(inside) };
    }).filter(candidate => candidate.word >= 0);
    const { heading, body } = M.linesToEdit(candidates);
    if (!heading) say({ ...about, bedienung: 'alle', ergebnis: 'nicht-anwendbar', grund: 'keine sichtbare Textzeile mit Wort', messwerte: {} });
    let before = null;
    for (const [kind, line] of [['ueberschrift', heading], ['fliesstext', body]]) {
      if (!line) continue;
      const word = line.words[line.word]; const oldText = M.normal(line.words.map(other => other.text).join(' '));
      const picked = M.wordGlyphs(glyphs, word);
      const oldLine = picked.length ? M.glyphLine(glyphs, { baseline: picked[0].y, em: picked[0].em, x0: line.words[0].x0, x1: line.words.at(-1).x1 }) : [];
      if (oldLine.map(glyph => M.letters(glyph.text)).join('') !== M.letters(oldText)) {
        say({ ...about, bedienung: `${kind}/alle`, ergebnis: 'nicht-anwendbar', grund: 'Buchstaben im Original nicht eindeutig lesbar', messwerte: {} });
        continue;
      }
      before ||= await M.popplerPage(file, item.page, 3, { annotations: false });
      for (const operation of M.textOperations(line)) {
        if (!operation.text) continue;
        const cell = { ...about, bedienung: `${kind}/${operation.name}` };
        const session = open();
        try {
          const source = inspect(session)[line.index]; const target = M.normal(word.text);
          const position = source.text.indexOf(target);
          if (position < 0) { say({ ...cell, ergebnis: 'rot', grund: 'feld_text', messwerte: { feld_text: { ok: false } } }); continue; }
          const text = `${operation.around}${source.text.slice(0, position)}${operation.put}${source.text.slice(position + target.length)}${operation.around}`;
          const box = source.pageBounds;
          const send = extra => api.applySessionTransaction(pdfium, session, { transactionId: next('t'), revision: session.revision,
            payload: { commands: [{ commandId: next('c'), type: 'text.replace', targetId: source.stableId || next('z'), payload: {
              text, sourceText: source.text, semanticText: true, pageIndex: item.page - 1, sourceX: box.left, sourceY: height - box.top,
              sourceW: box.right - box.left, sourceH: box.top - box.bottom, fontSize: source.fontSize, fontOverride: false, allowNaturalWidth: true, ...extra } }] } });
          let family = null;
          try { await send({}); } catch (error) {
            if (error.details?.code !== 'text-replace-exact-font-required') throw error;
            family = supplementFamily(error.details.fontName, error.details.fontTraits);
            const hashes = [];
            for (const face of family.faces) {
              const font = new Uint8Array(await readFile(at(`packages/pdf-editor/assets/fallback-fonts/latin/${face.file}`)));
              hashes.push(createHash('sha256').update(font).digest('hex'));
              await api.putSessionResource(pdfium, session, { hash: hashes.at(-1), kind: 'font', bytes: font, format: 'ttf' });
            }
            await send({ fontSupplement: { hashes, sameFamily: family.sameFamily } });
          }
          const saved = path.join(out, 'pdf', `${item.id.replace(/\W+/gu, '_').slice(-60)}-${kind}-${operation.name}.pdf`);
          writeFileSync(saved, api.saveDocument(pdfium, session.documentHandle));
          const after = await M.popplerPage(saved, item.page, 3, { annotations: false });
          const { checks, info, line: newLine } = M.judgeLine({ oldText, newText: operation.text, oldLine, newGlyphs: await M.mupdfGlyphs(saved, item.page),
            edits: operation.edits, before, after, popplerBefore: before, popplerAfter: after, box: { y0: word.y0 - 1, y1: word.y1 + 1 } });
          const margin = (word.y1 - word.y0) * 0.35; const rest = M.differingOutsideRounded(before, after, word.y0 - margin, word.y1 + margin);
          checks.rest_der_seite = { ok: rest <= M.LIMITS.restPixels, wert: rest };
          if (checks.text_gespeichert.ok && operation.name.startsWith('wort_')) {
            Object.assign(checks, await M.judgeStyle({ file, saved, page: item.page, glyphs, oldLine, newLine, edits: operation.edits }));
          }
          checks.feld_text = { ok: M.normal(source.text) === oldText };
          const bad = Object.entries(checks).filter(([, check]) => !check.ok).map(([check]) => check);
          say({ ...cell, ergebnis: bad.length ? 'rot' : 'ok', grund: bad.join(','), messwerte: { weg: family ? `ergaenzung:${family.entry.id}` : 'quelle', ...info, ...checks },
            pdf: saved, seite: item.page, y: [word.y0, word.y1] });
        } catch (error) {
          say({ ...cell, ergebnis: 'rot', grund: `verweigert: ${String(error.message).slice(0, 140)}`, messwerte: {} });
        } finally {
          try { api.closeEngineSession(pdfium, session); } catch { /* the engine is gone with the file */ }
        }
      }
    }
  }
  process.exit(0);
}
