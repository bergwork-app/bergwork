import './support/not-a-test.mjs';
import { chromium } from '@playwright/test';
import JSZip from 'jszip';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const artifacts = join(repo, 'test', 'artifacts', 'converter-audit');
const fixtures = join(artifacts, 'fixtures');
const downloads = join(artifacts, 'downloads');
const screenshots = join(artifacts, 'screenshots');
const port = Number(process.env.CONVERTER_AUDIT_PORT || 8791);
const baseURL = `http://127.0.0.1:${port}`;
const ffmpeg = process.env.FFMPEG_BIN || '/tmp/fernwork-ffmpeg/node_modules/ffmpeg-static/ffmpeg';
const onlySlugs = new Set(String(process.env.CONVERTER_AUDIT_ONLY || '').split(',').map((slug) => slug.trim()).filter(Boolean));

const intents = [
  { slug: 'jpeg-to-png', tab: 'image', from: 'jpeg', to: 'png', accept: '.jpg,.jpeg', input: 'sample.jpg', outputExt: 'png', kind: 'image' },
  { slug: 'png-to-jpeg', tab: 'image', from: 'png', to: 'jpeg', accept: '.png', input: 'sample.png', outputExt: 'jpg', kind: 'image' },
  { slug: 'webp-to-png', tab: 'image', from: 'webp', to: 'png', accept: '.webp', input: 'sample.webp', outputExt: 'png', kind: 'image' },
  { slug: 'png-to-webp', tab: 'image', from: 'png', to: 'webp', accept: '.png', input: 'sample.png', outputExt: 'webp', kind: 'image' },
  { slug: 'heic-to-jpg', tab: 'image', from: 'heic', to: 'jpeg', accept: '.heic,.heif', input: 'sample.heic', outputExt: 'jpg', kind: 'image' },
  { slug: 'avif-to-png', tab: 'image', from: 'avif', to: 'png', accept: '.avif', input: 'sample.avif', outputExt: 'png', kind: 'image' },
  { slug: 'tiff-to-png', tab: 'image', from: 'tiff', to: 'png', accept: '.tif,.tiff', input: 'sample.tiff', outputExt: 'png', kind: 'image' },
  { slug: 'mp4-to-mp3', tab: 'video', from: 'mp4', to: 'mp3', accept: '.mp4,.m4v,video/mp4,video/x-m4v', input: 'sample.mp4', outputExt: 'mp3', kind: 'video' },
  { slug: 'mov-to-mp4', tab: 'video', from: 'mov', to: 'mp4', accept: '.mov,video/quicktime', input: 'sample.mov', outputExt: 'mp4', kind: 'video' },
  { slug: 'webm-to-mp4', tab: 'video', from: 'webm', to: 'mp4', accept: '.webm,video/webm', input: 'sample.webm', outputExt: 'mp4', kind: 'video' },
  { slug: 'mp4-to-gif', tab: 'video', from: 'mp4', to: 'gif', accept: '.mp4,.m4v,video/mp4,video/x-m4v', input: 'sample.mp4', outputExt: 'gif', kind: 'video' },
  { slug: 'mkv-to-mp4', tab: 'video', from: 'mkv', to: 'mp4', accept: '.mkv,video/x-matroska', input: 'sample.mkv', outputExt: 'mp4', kind: 'video' },
  { slug: 'mp3-to-wav', tab: 'audio', from: 'mp3', to: 'wav', accept: '.mp3,audio/mpeg,audio/mp3', input: 'sample.mp3', outputExt: 'wav', kind: 'audio' },
  { slug: 'wav-to-mp3', tab: 'audio', from: 'wav', to: 'mp3', accept: '.wav,audio/wav,audio/x-wav', input: 'sample.wav', outputExt: 'mp3', kind: 'audio' },
  { slug: 'm4a-to-mp3', tab: 'audio', from: 'm4a', to: 'mp3', accept: '.m4a,audio/mp4,audio/x-m4a', input: 'sample.m4a', outputExt: 'mp3', kind: 'audio' },
  { slug: 'flac-to-mp3', tab: 'audio', from: 'flac', to: 'mp3', accept: '.flac,audio/flac', input: 'sample.flac', outputExt: 'mp3', kind: 'audio' },
  { slug: 'mp3-to-ogg', tab: 'audio', from: 'mp3', to: 'ogg', accept: '.mp3,audio/mpeg,audio/mp3', input: 'sample.mp3', outputExt: 'ogg', kind: 'audio' },
  { slug: 'xlsx-to-csv', tab: 'table-convert', from: 'xlsx', to: 'csv', accept: '.xlsx', input: 'sample.xlsx', outputExt: 'csv', kind: 'table' },
  { slug: 'csv-to-xlsx', tab: 'table-convert', from: 'csv', to: 'xlsx', accept: '.csv', input: 'sample.csv', outputExt: 'xlsx', kind: 'table' },
  { slug: 'ods-to-xlsx', tab: 'table-convert', from: 'ods', to: 'xlsx', accept: '.ods', input: 'sample.ods', outputExt: 'xlsx', kind: 'table' },
  { slug: 'xlsx-to-ods', tab: 'table-convert', from: 'xlsx', to: 'ods', accept: '.xlsx', input: 'sample.xlsx', outputExt: 'ods', kind: 'table' },
  { slug: 'json-to-csv', tab: 'data', from: 'json', to: 'csv', accept: '.json', input: 'sample.json', outputExt: 'csv', kind: 'data' },
  { slug: 'csv-to-json', tab: 'data', from: 'csv', to: 'json', accept: '.csv', input: 'sample.csv', outputExt: 'json', kind: 'data' },
  { slug: 'docx-to-pdf', tab: 'documents', from: 'docx', to: 'pdf', accept: '.docx', input: 'sample.docx', outputExt: 'pdf', kind: 'document' },
  { slug: 'odt-to-pdf', tab: 'documents', from: 'odt', to: 'pdf', accept: '.odt,.fodt', input: 'sample.odt', outputExt: 'pdf', kind: 'document' },
  { slug: 'rtf-to-pdf', tab: 'documents', from: 'rtf', to: 'pdf', accept: '.rtf', input: 'sample.rtf', outputExt: 'pdf', kind: 'document' },
  { slug: 'docx-to-txt', tab: 'documents', from: 'docx', to: 'txt', accept: '.docx', input: 'sample.docx', outputExt: 'txt', kind: 'document' },
  { slug: 'odt-to-docx', tab: 'documents', from: 'odt', to: 'docx', accept: '.odt,.fodt', input: 'sample.odt', outputExt: 'docx', kind: 'document' },
  { slug: 'markdown-to-pdf', tab: 'documents', from: 'md', to: 'pdf', accept: '', input: null, outputExt: 'pdf', kind: 'document-text' },
  { slug: 'html-to-pdf', tab: 'documents', from: 'html', to: 'pdf', accept: '', input: null, outputExt: 'pdf', kind: 'document-text' },
];

function ensureDirs() {
  [artifacts, fixtures, downloads, screenshots].forEach((dir) => mkdirSync(dir, { recursive: true }));
}

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: repo, stdio: options.stdio || 'pipe' });
}

function have(command) {
  try {
    run('which', [command]);
    return true;
  } catch {
    return false;
  }
}

async function generateFixtures() {
  ensureDirs();
  if (have('convert')) {
    run('convert', ['-size', '32x32', 'xc:#c21f32', join(fixtures, 'sample.png')]);
    run('convert', [join(fixtures, 'sample.png'), join(fixtures, 'sample.jpg')]);
    run('convert', [join(fixtures, 'sample.png'), join(fixtures, 'sample.tiff')]);
  }
  if (have('cwebp')) run('cwebp', ['-quiet', join(fixtures, 'sample.png'), '-o', join(fixtures, 'sample.webp')]);
  if (existsSync(ffmpeg)) {
    run(ffmpeg, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=32x32:d=1', '-frames:v', '1', '-c:v', 'libaom-av1', '-still-picture', '1', join(fixtures, 'sample.avif')]);
    run(ffmpeg, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1', '-shortest', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', join(fixtures, 'sample.mp4')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.mp4'), '-c', 'copy', join(fixtures, 'sample.mov')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.mp4'), '-c:v', 'libvpx', '-c:a', 'libvorbis', join(fixtures, 'sample.webm')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.mp4'), '-c', 'copy', join(fixtures, 'sample.mkv')]);
    run(ffmpeg, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=1', join(fixtures, 'sample.wav')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.wav'), '-c:a', 'libmp3lame', join(fixtures, 'sample.mp3')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.wav'), '-c:a', 'aac', join(fixtures, 'sample.m4a')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.wav'), '-c:a', 'flac', join(fixtures, 'sample.flac')]);
    run(ffmpeg, ['-hide_banner', '-y', '-i', join(fixtures, 'sample.wav'), '-c:a', 'libvorbis', join(fixtures, 'sample.ogg')]);
  }
  if (!existsSync(join(fixtures, 'sample.heic'))) {
    await download('https://raw.githubusercontent.com/alexcorvi/heic2any/master/demo/1.heic', join(fixtures, 'sample.heic'));
  }
  writeFileSync(join(fixtures, 'sample.csv'), 'Name,Value\nFernwork,42\nAudit,7\n');
  writeFileSync(join(fixtures, 'sample.json'), JSON.stringify([{ Name: 'Fernwork', Value: 42 }, { Name: 'Audit', Value: 7 }], null, 2));
  writeFileSync(join(fixtures, 'sample.rtf'), '{\\rtf1\\ansi\\deff0 {\\b Fernwork converter audit RTF}\\par Value 42\\par}');
  await writeDocx(join(fixtures, 'sample.docx'));
  await writeOdt(join(fixtures, 'sample.odt'));
  await writeXlsx(join(fixtures, 'sample.xlsx'));
  await writeOds(join(fixtures, 'sample.ods'));
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed ${url}: ${res.status}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

async function writeDocx(dest) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.folder('_rels').file('.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.folder('word').file('document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Fernwork converter audit DOCX</w:t></w:r></w:p>
    <w:p><w:r><w:t>Value 42</w:t></w:r></w:p>
  </w:body>
</w:document>`);
  writeFileSync(dest, Buffer.from(await zip.generateAsync({ type: 'uint8array' })));
}

async function writeOdt(dest) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  zip.folder('META-INF').file('manifest.xml', `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  zip.file('content.xml', `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2">
  <office:body><office:text>
    <text:p>Fernwork converter audit ODT</text:p>
    <text:p>Value 42</text:p>
  </office:text></office:body>
</office:document-content>`);
  writeFileSync(dest, Buffer.from(await zip.generateAsync({ type: 'uint8array' })));
}

async function writeXlsx(dest) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`);
  zip.folder('_rels').file('.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
  zip.folder('xl').file('workbook.xml', `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`);
  zip.folder('xl').folder('_rels').file('workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`);
  zip.folder('xl').folder('worksheets').file('sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Fernwork</t></is></c><c r="B2"><v>42</v></c></row>
  </sheetData>
</worksheet>`);
  writeFileSync(dest, Buffer.from(await zip.generateAsync({ type: 'uint8array' })));
}

async function writeOds(dest) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.spreadsheet', { compression: 'STORE' });
  zip.folder('META-INF').file('manifest.xml', `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  zip.file('content.xml', `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2">
  <office:body><office:spreadsheet><table:table table:name="Sheet1">
    <table:table-row><table:table-cell office:value-type="string"><text:p>Name</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Value</text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell office:value-type="string"><text:p>Fernwork</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell></table:table-row>
  </table:table></office:spreadsheet></office:body>
</office:document-content>`);
  writeFileSync(dest, Buffer.from(await zip.generateAsync({ type: 'uint8array' })));
}

async function waitForServer(proc) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (proc.exitCode != null) throw new Error(`server exited with ${proc.exitCode}`);
    try {
      const res = await fetch(baseURL);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server did not start');
}

async function runAudit() {
  await generateFixtures();
  const server = spawn('python3', ['serve.py', String(port)], { cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr.on('data', (chunk) => process.stderr.write(chunk));
  await waitForServer(server);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  context.setDefaultTimeout(90000);
  const results = [];

  for (const intent of intents.filter((item) => !onlySlugs.size || onlySlugs.has(item.slug))) {
    const page = await context.newPage();
    page.setDefaultTimeout(90000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });
    try {
      await page.goto(`${baseURL}/tools/${intent.slug}`);
      await page.waitForLoadState('domcontentloaded');
      await waitForConverterReady(page, intent);
      await assertAccept(page, intent);
      const output = await convertOne(page, intent);
      await page.screenshot({ path: join(screenshots, `${intent.slug}.png`), fullPage: true });
      await validateOutput(intent, output);
      results.push({ slug: intent.slug, status: 'ok', output: output.name, errors });
      console.log(`ok ${intent.slug} -> ${output.name}`);
    } catch (err) {
      await page.screenshot({ path: join(screenshots, `${intent.slug}-failed.png`), fullPage: true }).catch(() => {});
      results.push({ slug: intent.slug, status: 'failed', error: err.message, errors });
      console.error(`failed ${intent.slug}: ${err.message}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();
  server.kill();
  writeFileSync(join(artifacts, 'summary.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => r.status !== 'ok');
  if (failed.length) {
    console.error(`${failed.length} converter audit(s) failed. Summary: ${join(artifacts, 'summary.json')}`);
    process.exitCode = 1;
  } else {
    console.log(`All ${results.length} converter audits passed. Summary: ${join(artifacts, 'summary.json')}`);
  }
}

async function waitForConverterReady(page, intent) {
  if (intent.kind === 'data') await page.locator('#dc-open').waitFor({ state: 'attached' });
  else await page.locator(`#tab-${intent.tab} input[type="file"]`).first().waitFor({ state: 'attached' });
}

async function assertAccept(page, intent) {
  if (!intent.accept) return;
  const selector = intent.kind === 'data' ? '#dc-open' : `#tab-${intent.tab} input[type="file"]`;
  const actual = await page.locator(selector).first().getAttribute('accept');
  const normalize = (value) => String(value || '').split(',').map((part) => part.trim()).filter(Boolean).sort().join(',');
  if (normalize(actual) !== normalize(intent.accept)) {
    throw new Error(`accept mismatch: expected ${intent.accept}, got ${actual}`);
  }
}

async function convertOne(page, intent) {
  if (intent.kind === 'image') return convertImage(page, intent);
  if (intent.kind === 'video') return convertMedia(page, intent, '#video-convert-btn', '#video-workbench');
  if (intent.kind === 'audio') return convertMedia(page, intent, '#audio-convert-btn', '#audio-workbench');
  if (intent.kind === 'table') return convertTable(page, intent);
  if (intent.kind === 'data') return convertData(page, intent);
  if (intent.kind === 'document') return convertDocumentFile(page, intent);
  if (intent.kind === 'document-text') return convertDocumentText(page, intent);
  throw new Error(`unknown kind ${intent.kind}`);
}

async function downloadFrom(page, clicker, slug) {
  const dlPromise = page.waitForEvent('download', { timeout: 180000 });
  await clicker();
  const dl = await dlPromise;
  const name = dl.suggestedFilename();
  const dest = join(downloads, `${slug}-${name}`);
  await dl.saveAs(dest);
  return { name, path: dest, bytes: readFileSync(dest) };
}

async function convertImage(page, intent) {
  await page.locator('#tab-image input[type="file"]').first().setInputFiles(join(fixtures, intent.input));
  await page.locator('#img-file-list .file-item').first().waitFor({ state: 'visible', timeout: 120000 });
  await page.locator('#img-convert-all').click();
  await page.locator('.dl-single').first().waitFor({ state: 'visible', timeout: 120000 });
  return downloadFrom(page, () => page.locator('.dl-single').first().click(), intent.slug);
}

async function convertMedia(page, intent, button, workbench) {
  await page.locator(`#tab-${intent.tab} input[type="file"]`).first().setInputFiles(join(fixtures, intent.input));
  await page.locator(workbench).waitFor({ state: 'visible' });
  return downloadFrom(page, () => page.locator(button).click(), intent.slug);
}

async function convertTable(page, intent) {
  await page.locator('#tab-table-convert input[type="file"]').first().setInputFiles(join(fixtures, intent.input));
  return downloadFrom(page, () => page.locator('#tc-convert').click(), intent.slug);
}

async function convertData(page, intent) {
  await page.locator('#dc-open').setInputFiles(join(fixtures, intent.input));
  await page.locator('#dc-convert').click();
  await page.waitForFunction(() => {
    const out = document.querySelector('#dc-out');
    return out && out.value && out.value.includes('Fernwork');
  }, undefined, { timeout: 30000 });
  return downloadFrom(page, () => page.locator('#dc-download').click(), intent.slug);
}

async function convertDocumentFile(page, intent) {
  await page.locator('#tab-documents input[type="file"]').first().setInputFiles(join(fixtures, intent.input));
  await page.locator('#doc-file-info').waitFor({ state: 'visible' });
  return downloadFrom(page, () => page.locator('#doc-convert').click(), intent.slug);
}

async function convertDocumentText(page, intent) {
  const text = intent.from === 'md'
    ? '# Fernwork converter audit Markdown\n\nValue **42**\n'
    : '<h1>Fernwork converter audit HTML</h1><p>Value <strong>42</strong></p>';
  await page.locator('#doc-in').fill(text);
  return downloadFrom(page, () => page.locator('#doc-convert').click(), intent.slug);
}

async function validateOutput(intent, output) {
  if (!output.name.toLowerCase().endsWith(`.${intent.outputExt}`)) {
    throw new Error(`download extension mismatch: expected .${intent.outputExt}, got ${output.name}`);
  }
  if (!output.bytes.length) throw new Error('empty download');
  if (intent.outputExt === 'png') expectBytes(output.bytes, [0x89, 0x50, 0x4e, 0x47], 'PNG');
  if (intent.outputExt === 'jpg') expectBytes(output.bytes, [0xff, 0xd8], 'JPEG');
  if (intent.outputExt === 'webp') expectAscii(output.bytes, 8, 'WEBP');
  if (intent.outputExt === 'gif') expectAscii(output.bytes, 0, 'GIF');
  if (intent.outputExt === 'mp4' || intent.outputExt === 'mov' || intent.outputExt === 'm4a') expectContainsAscii(output.bytes, 'ftyp');
  if (intent.outputExt === 'mkv') expectBytes(output.bytes, [0x1a, 0x45, 0xdf, 0xa3], 'Matroska');
  if (intent.outputExt === 'mp3' && !(startsAscii(output.bytes, 0, 'ID3') || output.bytes[0] === 0xff)) throw new Error('MP3 signature missing');
  if (intent.outputExt === 'wav') {
    expectAscii(output.bytes, 0, 'RIFF');
    expectAscii(output.bytes, 8, 'WAVE');
  }
  if (intent.outputExt === 'ogg') expectAscii(output.bytes, 0, 'OggS');
  if (intent.outputExt === 'csv') {
    const text = output.bytes.toString('utf8');
    if (!/Fernwork|Name/.test(text)) throw new Error('CSV content missing expected data');
  }
  if (intent.outputExt === 'json') {
    const parsed = JSON.parse(output.bytes.toString('utf8'));
    if (!JSON.stringify(parsed).includes('Fernwork')) throw new Error('JSON content missing expected data');
  }
  if (intent.outputExt === 'txt' && !output.bytes.toString('utf8').includes('Fernwork converter audit DOCX')) {
    throw new Error('TXT output missing DOCX text');
  }
  if (['docx', 'xlsx', 'ods'].includes(intent.outputExt)) {
    expectBytes(output.bytes, [0x50, 0x4b], 'ZIP container');
    const zip = await JSZip.loadAsync(output.bytes);
    const names = Object.keys(zip.files).join('\n');
    if (intent.outputExt === 'docx' && !names.includes('word/document.xml')) throw new Error('DOCX output missing document.xml');
    if (intent.outputExt === 'xlsx' && !names.includes('xl/workbook.xml')) throw new Error('XLSX output missing workbook.xml');
    if (intent.outputExt === 'ods' && !names.includes('content.xml')) throw new Error('ODS output missing content.xml');
  }
  if (intent.outputExt === 'pdf') {
    expectBytes(output.bytes, [0x25, 0x50, 0x44, 0x46], 'PDF');
    await validatePdfVisual(intent, output);
  }
}

async function validatePdfVisual(intent, output) {
  if (!have('pdftoppm') || !have('identify')) {
    if (output.bytes.length < 5000) throw new Error('PDF too small for visual fallback validation');
    return;
  }
  const renderDir = join(artifacts, 'pdf-render');
  mkdirSync(renderDir, { recursive: true });
  const prefix = join(renderDir, intent.slug);
  run('pdftoppm', ['-png', '-singlefile', output.path, prefix]);
  const png = `${prefix}.png`;
  const raw = execFileSync('identify', ['-format', '%k %[fx:mean]', png], { cwd: repo }).toString().trim();
  const [colorsRaw, meanRaw] = raw.split(/\s+/);
  const colors = Number(colorsRaw);
  const mean = Number(meanRaw);
  if (!Number.isFinite(colors) || !Number.isFinite(mean)) throw new Error(`PDF visual stats unavailable: ${raw}`);
  if (colors <= 1 && mean > 0.999) throw new Error('PDF rendered as a blank white page');
}

function expectBytes(buffer, bytes, label) {
  for (let i = 0; i < bytes.length; i++) {
    if (buffer[i] !== bytes[i]) throw new Error(`${label} signature missing`);
  }
}

function startsAscii(buffer, offset, text) {
  return buffer.subarray(offset, offset + text.length).toString('ascii') === text;
}

function expectAscii(buffer, offset, text) {
  if (!startsAscii(buffer, offset, text)) throw new Error(`${text} signature missing`);
}

function expectContainsAscii(buffer, text) {
  if (!buffer.toString('latin1').includes(text)) throw new Error(`${text} marker missing`);
}

runAudit().catch((err) => {
  console.error(err);
  process.exit(1);
});
