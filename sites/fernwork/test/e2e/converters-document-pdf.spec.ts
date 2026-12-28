import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { clickAndDownload, fixturePath, resetAppState } from './util';

// Convert → Documents: Markdown/HTML/DOCX → PDF is a real text PDF laid out by the browser (no page picture, nothing
// cut at the right margin, every table column, page margins), DOCX → TXT keeps its paragraphs (start check w13, D1–D4).

const LONG = Array.from({ length: 6 }, (_, i) => `Satz ${i + 1}: Fernwork setzt längere Absätze mit Umlauten wie Größe, Übermaß und Äpfel sauber um, ohne dass Wörter am rechten Rand verloren gehen.`).join(' ');
const MARKDOWN = `# Überschrift Eins

${LONG} SCHLUSSWORT-AM-ENDE

## Liste

- Erster Punkt
- Zweiter Punkt mit **fett** und _kursiv_

1. Nummer eins
2. Nummer zwei

| Name | Wert |
|------|-----:|
| Ärger | 12,50 |
| Öl | 3 |

> Ein Zitat steht eingerückt.

\`\`\`
const msg = 'hello';
\`\`\`
`;

function pdfText(path: string) {
  return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
}

function pdfWords(path: string) {
  const xml = execFileSync('pdftotext', ['-bbox', path, '-'], { encoding: 'utf8' });
  const page = /<page width="([\d.]+)" height="([\d.]+)"/.exec(xml)!;
  const words = [...xml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map((m) => ({ xMin: +m[1], yMin: +m[2], xMax: +m[3], yMax: +m[4], text: m[5] }));
  return { width: +page[1], height: +page[2], words };
}

async function convertText(page: Page, slug: string, text: string) {
  await page.goto(`/tools/${slug}`);
  await page.locator('#doc-in').fill(text);
  return clickAndDownload(page, () => page.locator('#doc-convert').click(), `doc-pdf-${slug}`);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('Markdown to PDF writes real, wrapped text with every word, table column and margin', { tag: '@critical' }, async ({ page }) => {
  const pdf = await convertText(page, 'markdown-to-pdf', MARKDOWN);
  expect(pdf.name).toBe('document.pdf');
  const text = pdfText(pdf.path);
  // Every word of the long paragraph arrives once, none cut at the right edge.
  const flat = text.replace(/\s+/g, ' ');
  for (let i = 1; i <= 6; i += 1) expect(flat).toContain(`Satz ${i}: Fernwork setzt längere Absätze mit Umlauten wie Größe, Übermaß und Äpfel sauber um, ohne dass Wörter am rechten Rand verloren gehen.`);
  expect(flat).toContain('SCHLUSSWORT-AM-ENDE');
  // Headings, lists, the right-aligned table column, the quote and the code block.
  for (const piece of ['Überschrift Eins', 'Liste', '• Erster Punkt', 'Zweiter Punkt mit fett und kursiv', '1. Nummer eins', '2. Nummer zwei', 'Ein Zitat steht eingerückt.', "const msg = 'hello';"]) {
    expect(flat).toContain(piece);
  }
  expect(text).toMatch(/Ärger\s+12,50/);
  expect(text).toMatch(/Öl\s+3\b/);
  // No page picture: text only, so no image at all.
  expect(execFileSync('pdfimages', ['-list', pdf.path], { encoding: 'utf8' }).trim().split('\n').length).toBe(2);
  // A4 with margins: every word inside the page with at least 15 mm (42 pt) on each side.
  const { width, height, words } = pdfWords(pdf.path);
  expect(Math.round(width)).toBe(595);
  expect(Math.round(height)).toBe(842);
  expect(words.length).toBeGreaterThan(100);
  for (const word of words) {
    expect(word.xMin, word.text).toBeGreaterThan(42);
    expect(word.xMax, word.text).toBeLessThan(width - 42);
    expect(word.yMin, word.text).toBeGreaterThan(42);
    expect(word.yMax, word.text).toBeLessThan(height - 42);
  }
  // The right-aligned values end where the column ends: 12,50 and 3 share their right edge.
  const value = words.find((w) => w.text === '12,50')!;
  const three = words.find((w) => w.text === '3')!;
  expect(Math.abs(value.xMax - three.xMax)).toBeLessThan(1);
  // The embedded font is a subset with a Unicode map (copy and search work).
  const fonts = execFileSync('pdffonts', [pdf.path], { encoding: 'utf8' });
  expect(fonts).toMatch(/[A-Z]{6}\+\S+\s+CID TrueType\s+Identity-H\s+yes\s+yes\s+yes/);
});

test('a long Markdown document flows onto further pages without losing or cutting lines', async ({ page }) => {
  const paragraphs = Array.from({ length: 40 }, (_, i) => `Absatz ${i + 1}: ${LONG}`).join('\n\n');
  const pdf = await convertText(page, 'markdown-to-pdf', `# Lang\n\n${paragraphs}\n\nENDE-DES-DOKUMENTS`);
  const pages = Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [pdf.path], { encoding: 'utf8' }))![1]);
  expect(pages).toBeGreaterThan(3);
  const flat = pdfText(pdf.path).replace(/\s+/g, ' ');
  for (let i = 1; i <= 40; i += 1) expect(flat).toContain(`Absatz ${i}: Satz 1:`);
  expect(flat.split('ohne dass Wörter am rechten Rand verloren gehen.').length - 1).toBe(240);
  expect(flat).toContain('ENDE-DES-DOKUMENTS');
  const { height, words } = pdfWords(pdf.path);
  for (const word of words) expect(word.yMax, word.text).toBeLessThan(height - 42);
});

test('HTML to PDF keeps text, alignment and embedded images', async ({ page }) => {
  const png = execFileSync('python3', ['-c', 'import base64,zlib,struct\n'
    + 'w=h=8\nraw=b"".join(b"\\x00"+b"\\xff\\x00\\x00"*w for _ in range(h))\n'
    + 'def c(t,d): return struct.pack(">I",len(d))+t+d+struct.pack(">I",zlib.crc32(t+d)&0xffffffff)\n'
    + 'print(base64.b64encode(b"\\x89PNG\\r\\n\\x1a\\n"+c(b"IHDR",struct.pack(">IIBBBBB",w,h,8,2,0,0,0))+c(b"IDAT",zlib.compress(raw))+c(b"IEND",b"")).decode())'], { encoding: 'utf8' }).trim();
  const html = `<h1>Bericht</h1><p style="text-align:right">Rechts ausgerichtet</p><p>${LONG}</p><p><img src="data:image/png;base64,${png}" alt="Rot" width="80" height="80"></p><p>Nach dem Bild</p>`;
  const pdf = await convertText(page, 'html-to-pdf', html);
  const flat = pdfText(pdf.path).replace(/\s+/g, ' ');
  for (const piece of ['Bericht', 'Rechts ausgerichtet', 'Satz 6: Fernwork setzt', 'Nach dem Bild']) expect(flat).toContain(piece);
  const images = execFileSync('pdfimages', ['-list', pdf.path], { encoding: 'utf8' }).trim().split('\n').slice(2);
  expect(images).toHaveLength(1);
  const { width, words } = pdfWords(pdf.path);
  const right = words.find((w) => w.text === 'ausgerichtet')!;
  expect(right.xMax).toBeGreaterThan(width - 80);
});

test('DOCX to PDF and DOCX to TXT keep the paragraphs', async ({ page }) => {
  const letter = fixturePath('smoke/letter.docx');
  await page.goto('/tools/docx-to-txt');
  await page.locator('#tab-documents input[type="file"]').first().setInputFiles(letter);
  await expect(page.locator('#doc-file-info')).toBeVisible();
  const txt = await clickAndDownload(page, () => page.locator('#doc-convert').click(), 'doc-txt');
  expect(txt.bytes.toString('utf8').trim().split(/\n+/)).toEqual(['Fernwork smoke test', 'Value 42']);

  await page.goto('/tools/docx-to-pdf');
  await page.locator('#tab-documents input[type="file"]').first().setInputFiles(letter);
  await expect(page.locator('#doc-file-info')).toBeVisible();
  const pdf = await clickAndDownload(page, () => page.locator('#doc-convert').click(), 'doc-docx-pdf');
  expect(pdfText(pdf.path).trim().split(/\n+/).map((line) => line.trim())).toEqual(['Fernwork smoke test', 'Value 42']);
});
