#!/usr/bin/env node
// The matrix "operation x file": every operation a user does every day on real PDFs from many programs, judged by the
// picture (page.js says what is checked). See README.md.
//
//   node apps/bergwork-pdf/tests/matrix/run.mjs [--satz klein|gross|alles] [--teil 1/4] [--bedienung a,b] [--datei id,id] [--jobs 2] [--out dir]
//        [--rotprobe]        breaks something on purpose after an operation: each check has to turn red
//        [--alle-anwenden]   writes every deviation found into offen.json (first run only, look at each one before)
//
// klein: the office documents of this repository and one file per program of the public corpus where it is on this machine;
// gross: 150 files; alles: every usable one; --teil 1/4: every fourth file, to split a set. Exit 1 only for a deviation that is not in offen.json. That list only shrinks: a cell in it that
// works again is reported and has to go.
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleEnginePage } from '../../headless/bundle.mjs';
import { startHost } from '../../headless/host.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), testsDir = path.dirname(here), appDir = path.dirname(testsDir), repo = path.resolve(appDir, '..', '..');
const argv = process.argv.slice(2);
const option = (name, fallback) => { const at = argv.indexOf(`--${name}`); return at < 0 ? fallback : argv[at + 1]; };
const list = name => option(name, '')?.split(',').filter(Boolean);
const satz = option('satz', 'klein'), jobs = Number(option('jobs', 2)), out = path.resolve(option('out', path.join(testsDir, '.out', `matrix-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)));
const openFile = path.join(here, 'offen.json');

// The editor's build: berg:work's dist, else the one the Fernwork site's test setup made (prepare:shared).
const distDir = [process.env.BERGWORK_PDF_DIST, path.join(appDir, 'dist'), path.join(repo, 'sites', 'fernwork')].filter(Boolean).map(dir => path.resolve(dir))
  .find(dir => existsSync(path.join(dir, 'tools', 'vendor', 'pdf-tools', 'pdfium-worker.js')));
if (!distDir) { console.error('matrix: no build of the editor: npm run prepare:shared -w fernwork'); process.exit(2); }

const PROGRAMS = [['Word', /word/i], ['PowerPoint', /powerpoint/i], ['Excel', /excel/i], ['LibreOffice', /libreoffice/i], ['OpenOffice', /openoffice/i], ['InDesign', /adobe pdf library|indesign/i], ['Distiller', /distiller/i],
  ['Quartz', /quartz/i], ['Chrome', /skia/i], ['XeTeX', /xdvipdfmx|xetex/i], ['pdfTeX', /pdftex/i], ['LuaTeX', /luatex|luahb/i], ['Ghostscript', /ghostscript/i], ['iText', /itext/i], ['PDFlib', /pdflib/i], ['FOP', /fop/i], ['Cairo', /cairo/i], ['TCPDF', /tcpdf/i],
  ['Corel', /corel/i], ['CAD', /autocad|pdfplot|bentley/i]];
const program = producer => PROGRAMS.find(([, test]) => test.test(producer ?? ''))?.[0] ?? 'andere';

const office = path.join(testsDir, 'corpus', 'office');
const files = (await fs.readdir(office)).filter(name => name.endsWith('.pdf')).sort().map(name => ({ id: `office/${name}`, file: path.join(office, name),
  producer: { chrome: 'Chrome', writer: 'LibreOffice', calc: 'LibreOffice', impress: 'LibreOffice', word: 'Word', quartz: 'Quartz', xetex: 'XeTeX' }[name.split('.').at(-2)] ?? 'andere' }));
const manifest = JSON.parse(await fs.readFile(path.join(testsDir, 'corpus', 'manifest.json'), 'utf8'));
const corpus = (process.env.BERGWORK_PDF_CORPUS || manifest.defaultRoot).replace(/^~(?=\/)/, os.homedir());
const usable = manifest.files.filter(file => file.tags.includes('text') && !file.tags.some(tag => ['broken', 'encrypted'].includes(tag)) && file.bytes < 4e6 && file.pages <= 60 && existsSync(path.join(corpus, file.id)));
const perProgram = new Map();
for (const file of usable) { const name = program(file.producer); perProgram.set(name, [...(perProgram.get(name) ?? []), file]); }
// Programs in turn, so a set of any size has all of them.
const each = [...perProgram].filter(([name]) => name !== 'andere' || satz !== 'klein'), wanted = { klein: each.length, gross: 150 - files.length, alles: usable.length }[satz];
if (!wanted) { console.error(`matrix: unknown --satz ${satz}`); process.exit(2); }
for (let round = 0, taken = 0; taken < wanted && each.some(([, group]) => group[round]); round += 1)
  for (const [name, group] of each) if (group[round] && taken < wanted) { files.push({ id: group[round].id, file: path.join(corpus, group[round].id), producer: name }); taken += 1; }
// Word is what most people send, and there are few in the corpus: all of them.
for (const file of perProgram.get('Word') ?? []) if (!files.some(taken => taken.id === file.id)) files.push({ id: file.id, file: path.join(corpus, file.id), producer: 'Word' });
// Forms are their own kind: some more files with fields, whatever their program.
const forms = manifest.files.filter(file => file.tags.includes('acroform') && !file.tags.some(tag => ['broken', 'encrypted', 'xfa', 'signed'].includes(tag)) && file.bytes < 4e6 && file.pages <= 60 && existsSync(path.join(corpus, file.id)) && !files.some(taken => taken.id === file.id));
const step = Math.max(1, Math.ceil(forms.length / ({ klein: 8, gross: 60, alles: forms.length }[satz])));
for (const file of forms.filter((_, i) => i % step === 0)) files.push({ id: file.id, file: path.join(corpus, file.id), producer: program(file.producer), only: /^formular-/ });
const [part, parts] = option('teil', '1/1').split('/').map(Number);
const chosen = files.filter(file => !list('datei').length || list('datei').includes(file.id)).filter((_, i) => i % parts === part - 1);
if (!usable.length) console.log('matrix: the public corpus is not on this machine (npm run test:corpus:fetch -w @bergwork/pdf): office documents only');

await fs.mkdir(out, { recursive: true });
const root = path.join(out, 'dateien');
await fs.mkdir(root, { recursive: true });
for (const [i, file] of chosen.entries()) { file.served = `${i}.pdf`; await fs.copyFile(file.file, path.join(root, file.served)); }
const harnessDir = path.join(testsDir, '.build', 'matrix');
await bundleEnginePage({ entry: path.join(here, 'page.js'), html: path.join(here, 'matrix.html'), outDir: harnessDir, internals: ['checkpointToPdfSnapshotResource', 'pdfiumColorWithOpacity'] });
const host = await startHost({ distDir, harnessDir, corpusRoot: root, outDir: out });
if (argv.includes('--rotprobe')) {
  const page = await host.newEnginePage('matrix.html'), file = chosen.find(entry => entry.id === 'office/rechnung.chrome.pdf');
  let blind = 0;
  for (const [check, operation] of await page.evaluate(() => Object.entries(window.BW.SABOTAGE).map(([name, [op]]) => [name, op]))) {
    const [cell] = await page.evaluate(j => window.BW.runFile(j), { id: file.id, producer: file.producer, url: `/__corpus/${file.served}`, operations: [operation], prefix: `rot-${check}`, sabotage: check });
    const seen = cell.ergebnis === 'rot' && cell.grund.includes(`${check.split('_')[0]}:`); // ghost_drawn: the same check, its other way
    if (!seen) blind += 1;
    console.log(`${seen ? 'red as it should be' : 'BLIND'}  ${check} (${operation}): ${cell.ergebnis} ${cell.grund ?? ''}`);
  }
  await host.close();
  process.exit(blind ? 1 : 0);
}
const started = Date.now(), cells = [];
const queue = [...chosen];
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
  let page = await host.newEnginePage('matrix.html');
  const names = list('bedienung').length ? list('bedienung') : await page.evaluate(() => Object.keys(window.BW.OPERATIONS));
  for (let file = queue.shift(); file; file = queue.shift()) {
    const job = { id: file.id, producer: file.producer, url: `/__corpus/${file.served}`, operations: file.only ? names.filter(name => file.only.test(name)) : names, prefix: file.id.replace(/[^\w.-]+/g, '_') };
    let result;
    try { result = await Promise.race([page.evaluate(j => window.BW.runFile(j), job), new Promise((_, no) => setTimeout(() => no(new Error('the file took over 5 min')), 300_000))]); }
    catch (error) {
      result = names.map(name => ({ datei: file.id, erzeuger: file.producer, bedienung: name, ergebnis: 'fehler', grund: `Seite abgestürzt: ${String(error.message).slice(0, 160)}` }));
      await page.close().catch(() => {}); page = await host.newEnginePage('matrix.html');
    }
    cells.push(...result);
    const bad = result.filter(cell => ['rot', 'fehler'].includes(cell.ergebnis));
    console.log(`${file.id} (${file.producer}): ${result.filter(cell => cell.ergebnis === 'ok').length} ok${bad.length ? `, ${bad.map(cell => `${cell.bedienung}: ${cell.grund}`).join(' | ').slice(0, 260)}` : ''}`);
  }
}));
await host.close();
await fs.rm(root, { recursive: true, force: true });

const known = existsSync(openFile) ? JSON.parse(await fs.readFile(openFile, 'utf8')) : { offen: [] };
const key = cell => `${cell.datei} · ${cell.bedienung}`, listed = new Set(known.offen.flatMap(entry => entry.zellen));
cells.sort((a, b) => key(a) < key(b) ? -1 : 1);
await fs.writeFile(path.join(out, 'zellen.jsonl'), cells.map(cell => `${JSON.stringify(cell)}\n`).join(''));
const red = cells.filter(cell => ['rot', 'fehler'].includes(cell.ergebnis)), fresh = red.filter(cell => !listed.has(key(cell))), fixed = cells.filter(cell => cell.ergebnis === 'ok' && listed.has(key(cell)));
const names = [...new Set(cells.map(cell => cell.bedienung))], programs = [...new Set(cells.map(cell => cell.erzeuger))].sort();
const count = group => { const ok = group.filter(cell => cell.ergebnis === 'ok').length, bad = group.filter(cell => ['rot', 'fehler'].includes(cell.ergebnis)).length; return ok + bad ? (bad ? `**${bad}** / ${ok + bad}` : `0 / ${ok}`) : '–'; };
await fs.writeFile(path.join(out, 'matrix.md'), [`# Matrix, Satz ${satz}: ${chosen.length} Dateien`, '', 'Abweichungen / geprüft', '', `| Bedienung | ${programs.join(' | ')} | alle |`, `|---|${programs.map(() => '---|').join('')}---|`,
  ...names.map(name => `| ${name} | ${programs.map(p => count(cells.filter(cell => cell.bedienung === name && cell.erzeuger === p))).join(' | ')} | ${count(cells.filter(cell => cell.bedienung === name))} |`), ''].join('\n'));
if (argv.includes('--alle-anwenden')) await fs.writeFile(openFile, `${JSON.stringify({ ...known, offen: [...known.offen, { grund: 'noch nicht angesehen', seit: new Date().toISOString().slice(0, 10), zellen: fresh.map(key) }] }, null, 2)}\n`);
const tested = new Set(cells.filter(cell => cell.ergebnis !== 'nicht-anwendbar').map(cell => cell.datei)), badFiles = new Set(red.map(cell => cell.datei));
console.log(`\n${tested.size - badFiles.size} of ${tested.size} files without a deviation`);
console.log(`matrix ${satz}: ${chosen.length} files, ${cells.filter(cell => cell.ergebnis === 'ok').length} ok, ${red.length} deviations (${fresh.length} new), ${cells.filter(cell => cell.ergebnis === 'nicht-anwendbar').length} not applicable, ${Math.round((Date.now() - started) / 1000)} s\n${path.join(out, 'matrix.md')}`);
for (const cell of fresh.slice(0, 40)) console.log(`  NEW ${key(cell)}: ${cell.grund}`);
for (const cell of fixed) console.log(`  WORKS AGAIN, take it out of offen.json: ${key(cell)}`);
process.exit(fresh.length ? 1 : 0);
