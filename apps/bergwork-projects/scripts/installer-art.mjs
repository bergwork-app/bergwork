// Bilder des Windows-Installers (NSIS) aus den Markenquellen: App-Icon (src-tauri/icons/icon.svg), Wortmarke
// „berg:work“ in League Spartan und „Projects“ in Inter (Schriften wie in der App), Farben aus Tinte dunkel
// (packages/ui-bergwork/schliff/tinte.css). Ausgabe: src-tauri/installer/{sidebar,header}.bmp (24 Bit, wie NSIS sie
// verlangt), dazu PNG-Vorschauen in --preview <ordner>.
//
//   [BERGWORK_CHROMIUM=<chromium>] node scripts/installer-art.mjs [--preview /tmp/installer-art]
//
// Reproduzierbar: Chromium (Playwright, headless) zeichnet eine HTML-Seite in genau der Bildgröße, die Pixel gehen
// über ein Canvas zurück, das Skript schreibt das BMP selbst. Nach Änderungen an Icon, Wortmarke oder Farben neu
// ausführen und die BMPs mit einchecken (docs/RELEASE.md, „Installer“).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const outDir = path.join(app, "src-tauri", "installer");
const args = process.argv.slice(2);
const previewDir = args.includes("--preview") ? path.resolve(args[args.indexOf("--preview") + 1]) : null;

// Tinte, dunkel (packages/ui-bergwork/schliff/tinte.css, Graphit 23.12.2026): Leiste, Schrift primär/sekundär/tertiär, Linie
export const colors = {
  chrome: "#222222",
  fgPrimary: "#e6e6e6",
  fgSecondary: "#b4b4b4",
  fgTertiary: "#9c9c9c",
  line: "#2e2e2e",
  // Rot der Marke auf dunklem Grund (schliff/brand/brand.css)
  brandRed: "#e8413c",
};

const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
const schliff = path.join(app, "../../packages/ui-bergwork/schliff");
const leagueSpartan = dataUrl(path.join(schliff, "fonts/LeagueSpartan-800.woff2"), "font/woff2");
const inter = dataUrl(
  path.join(path.dirname(require.resolve("@fontsource-variable/inter/package.json")), "files/inter-latin-wght-normal.woff2"),
  "font/woff2",
);
const icon = dataUrl(path.join(app, "src-tauri/icons/icon.svg"), "image/svg+xml");
const word = '<div class="word">berg<i>:</i>work</div>';
// Werkzeichen ohne Kachel (src/assets/projects-mark-bare.svg) als ruhige Fläche unten in der Seitenleiste
const mark = dataUrl(path.join(app, "src/assets/projects-mark-bare.svg"), "image/svg+xml");

const base = `
  @font-face { font-family: "League Spartan"; src: url(${leagueSpartan}) format("woff2"); font-weight: 800; }
  @font-face { font-family: "Inter"; src: url(${inter}) format("woff2"); font-weight: 100 900; }
  * { margin: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: ${colors.chrome}; }
  body { position: relative; font-family: "Inter", sans-serif; -webkit-font-smoothing: antialiased; }
  .word { font-family: "League Spartan"; font-weight: 800; letter-spacing: -0.035em; font-synthesis: none; line-height: 1; color: ${colors.fgPrimary}; }
  .word i { padding-inline: 0.03em; color: ${colors.brandRed}; font-style: normal; }
  .product { font-weight: 500; line-height: 1; color: ${colors.fgTertiary}; }
`;

/** Willkommen-/Fertig-Seite links: 164 × 314 (MUI_WELCOMEFINISHPAGE_BITMAP) */
const sidebar = {
  name: "sidebar",
  width: 164,
  height: 314,
  html: `<style>${base}
    .icon { position: absolute; left: 20px; top: 28px; width: 52px; height: 52px; }
    .word { position: absolute; left: 22px; top: 100px; font-size: 28px; }
    .product { position: absolute; left: 23px; top: 132px; font-size: 13px; letter-spacing: 0.01em; }
    .rule { position: absolute; left: 22px; right: 22px; top: 158px; height: 1px; background: ${colors.line}; }
    .mark { position: absolute; right: -46px; bottom: -40px; width: 196px; height: 196px; opacity: 0.07; }
  </style>
  <img class="icon" src="${icon}">${word}<div class="product">Projects</div>
  <div class="rule"></div><img class="mark" src="${mark}">`,
};

/** Kopfzeile der inneren Seiten rechts: 150 × 57 (MUI_HEADERIMAGE_BITMAP mit MUI_HEADERIMAGE_RIGHT) */
const header = {
  name: "header",
  width: 150,
  height: 57,
  html: `<style>${base}
    .row { position: absolute; right: 16px; top: 0; bottom: 0; display: flex; align-items: center; gap: 9px; }
    .icon { width: 28px; height: 28px; }
    .text { display: flex; flex-direction: column; gap: 4px; }
    .word { font-size: 19px; }
    .product { font-size: 10px; letter-spacing: 0.01em; }
  </style>
  <div class="row"><img class="icon" src="${icon}"><div class="text">${word}<div class="product">Projects</div></div></div>`,
};

/** 24-Bit-BMP (BITMAPINFOHEADER, unten beginnend, Zeilen auf 4 Byte aufgefüllt) aus RGBA-Pixeln */
export function bmp24(width, height, rgba) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + stride * height;
  const buf = Buffer.alloc(size);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(size, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(stride * height, 34);
  buf.writeInt32LE(2835, 38); // 72 dpi
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      buf[row + x * 3] = rgba[i + 2];
      buf[row + x * 3 + 1] = rgba[i + 1];
      buf[row + x * 3 + 2] = rgba[i];
    }
  }
  return buf;
}

async function render(browser, { name, width, height, html }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><meta charset="utf-8">${html}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((img) => img.decode()));
  });
  const png = await page.screenshot({ type: "png", omitBackground: false });
  const rgba = await page.evaluate(async ({ src, w, h }) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(0, 0, w, h).data);
  }, { src: `data:image/png;base64,${png.toString("base64")}`, w: width, h: height });
  await page.close();
  writeFileSync(path.join(outDir, `${name}.bmp`), bmp24(width, height, rgba));
  if (previewDir) writeFileSync(path.join(previewDir, `${name}.png`), png);
  console.log(`  → src-tauri/installer/${name}.bmp (${width}×${height})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(outDir, { recursive: true });
  if (previewDir) mkdirSync(previewDir, { recursive: true });
  // wie scripts/shot.mjs: eigenes Chromium über BERGWORK_CHROMIUM, sonst das von Playwright
  const browser = await chromium.launch({ executablePath: process.env.BERGWORK_CHROMIUM || undefined });
  try {
    for (const art of [sidebar, header]) await render(browser, art);
  } finally {
    await browser.close();
  }
}
