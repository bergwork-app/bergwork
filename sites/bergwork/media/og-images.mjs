// Social preview cards, generated offline from the site's own paper models, styles and local fonts.
// Run after changing the models or the claims. No site build or network access required.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { werkzeichen } from '../src/home/icons.mjs';
import { mark, models, scene } from '../src/lib/paper.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const assets = new URL('../src/assets/', import.meta.url);
const data = async (path, type) => `data:${type};base64,${await readFile(new URL(path, assets), 'base64')}`;
const headline = await data('fonts/LeagueSpartan-800.woff2', 'font/woff2');
const label = await data('fonts/inter/inter-latin-600-normal.woff2', 'font/woff2');
const styles = (await Promise.all(['home', 'scene'].map((name) => readFile(new URL(`../src/home/${name}.css`, import.meta.url), 'utf8')))).join('\n').replace(/@font-face \{[^}]*\}/g, '');
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'], executablePath: process.env.PLAYWRIGHT_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: 'reduce' });
  for (const de of [false, true]) {
    const cards = [
      ['bergwork', '', 'Projects, PDF', de ? 'und Image' : 'and Image', de ? 'Apps, die lokal auf deinem Gerät laufen.' : 'Apps that run locally on your device.'],
      ['projects', 'Projects', de ? 'Ein Projekt,' : 'One window', de ? 'ein Fenster' : 'per project', de ? 'Microsoft 365 nach Projekten geordnet.' : 'Microsoft 365 organised by project.'],
      ['pdf', 'PDF', de ? 'PDFs direkt' : 'Edit', de ? 'bearbeiten' : 'PDF files', de ? 'Text, Bilder und Seiten direkt ändern.' : 'Change text, images and pages directly.'],
      ['image', 'Image', de ? 'Arbeiten' : 'Edit images', de ? 'in Ebenen' : 'in layers', de ? 'Freistellen, Masken und Korrekturen lokal.' : 'Cut-outs, masks and adjustments locally.'],
    ];
    for (const [id, product, title, accent, text] of cards) {
      const stage = id === 'bergwork' ? scene('projects').replace('<span class="board">', `${models.pdf}${models.image}<span class="board">`) : scene(id);
      await page.setContent(`<!doctype html><style>${styles}
        @font-face { font-family: 'League Spartan'; font-weight: 800; src: url(${headline}); }
        @font-face { font-family: Inter; src: url(${label}); }
        body { display: flow-root; margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #fbfaf7; font: 600 25px/1.35 Inter; }
        .stage { position: absolute; inset: 0 0 0 auto; width: 640px; filter: drop-shadow(-4px 0 7px #1b1a1859); }
        .diorama { margin: 0; width: 640px; height: 630px; aspect-ratio: auto; box-shadow: none; clip-path: polygon(74px 0, 100% 0, 100% 100%, 0 100%, 40px 83%, 16px 66%, 58px 47%, 38px 30%, 88px 14%); }
        .diorama .range { inset: auto 0 14%; } .diorama .model { width: 340px; left: 170px; bottom: 14.500%; }
        ${id === 'bergwork' ? '.diorama .model { width: 196px; left: 62px; } .diorama .model + .model { left: 252px; } .diorama .model + .model + .model { left: 424px; }' : ''}
        header { display: flex; align-items: center; gap: 12px; margin: 58px 0 118px 60px; font: 800 44px/1 'League Spartan'; letter-spacing: -.045em; }
        header span { padding-top: .16em; } header i, h1 i { color: var(--red); font-style: normal; } .mark, header svg { width: 58px; height: 58px; }
        h1 { font: 800 ${id === 'bergwork' ? 80 : 88}px/.95 'League Spartan'; letter-spacing: -.045em; margin: 0 0 26px 60px; white-space: nowrap; } p { margin: 0 0 0 62px; max-width: 460px; color: var(--fg2); }
      </style><div class="stage">${stage}</div><header>${id === 'bergwork' ? mark : werkzeichen(id)}<span>berg<i>:</i>work ${product}</span></header>
      <h1>${title}<br><i>${accent}</i></h1><p>${text}</p>`);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: fileURLToPath(new URL(`img/og-${id}${de ? '-de' : ''}.jpg`, assets)), type: 'jpeg', quality: 88 });
    }
  }
} finally {
  await browser.close();
}
