// Run after npm run build:web -w @bergwork/pdf. The public four-page fixture is part of the app.
// Usage: node apps/bergwork-pdf/tests/language.mjs <output-directory>
import { inspectDialogs } from './lib/language-dialogs.mjs';
import { chromium } from 'playwright';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import appDe from '../web/src/de.js';
import de from '../../../packages/pdf-editor/src/pdf-editor/i18n/de.js';

const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the screenshots.');
await mkdir(output, { recursive: true });
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const path = resolve(dist, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
  try {
    const file = path === resolve(dist) ? resolve(dist, 'index.html') : path;
    if (!file.startsWith(resolve(dist) + sep) || !(await stat(file)).isFile()) throw new Error();
    res.setHeader('content-type', types[extname(file)] || 'application/octet-stream');
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ headless: true });
const reports = [];
const errors = [];
const catalog = { ...appDe, ...de };
const german = new Set(Object.values(catalog));
const english = Object.keys(catalog).filter(key => key !== catalog[key] && key.length > 2 && !key.includes('{') && !german.has(key));
const sizes = [[1280, 900, 'light'], [1280, 900, 'dark'], [360, 800, 'light'], [390, 844, 'dark'], [430, 932, 'light']];
async function inspect(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // A sliding drawer is intentionally outside the viewport until its transition ends.
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
    }
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const result = await page.evaluate(keys => {
    const missing = new Set(), clipped = new Set(), overlap = new Set();
    const raw = new Set(keys);
    const measure = document.createElement('canvas').getContext('2d');
    const controls = 'button, label, [role=button], [role=radio], [role=menuitem], [role=tab], [role=option], [role=heading], h1, h2, h3, summary, kbd, .oo-ui-button-label, .oo-pdf-chrome-button-text, .oo-ui-field-label';
    const visible = node => {
      const r = node.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight &&
        node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    };
    const skip = '[contenteditable=true], .oo-pdf-sheet, .oo-pdf-doc-menu-title, .oo-pdf-doc-tab-name, .bw-licence-entry, .bw-titlebar-document, .oo-pdf-page-thumbnail, .oo-pdf-viewport canvas, .oo-ui-sr-only';
    for (const node of document.querySelectorAll('body *')) {
      if (node.closest(skip) || !visible(node) || node.closest('.oo-pdf-drawer:not(.is-open)')) continue;
      for (const value of ['title','aria-label','placeholder','alt','data-tip'].map(key => node.getAttribute(key))
        .concat([...node.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()))) {
        if (value && raw.has(value) && !(node.closest('.bw-menu') && value === 'English')) missing.add(value);
      }
      if (node.matches('input:placeholder-shown') && node.placeholder) {
        const style = getComputedStyle(node, '::placeholder');
        measure.font = style.font || [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
        const box = getComputedStyle(node);
        const available = node.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
        if (measure.measureText(node.placeholder).width > available + 1) clipped.add(node.placeholder);
      }
      if (!node.matches(controls) || !node.innerText?.trim() || node.clientWidth < 2) continue;
      const style = getComputedStyle(node);
      const r = node.getBoundingClientRect();
      const content = node.innerText.trim().slice(0, 90);
      let inScroller = false;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (['auto', 'scroll'].includes(getComputedStyle(parent).overflowX) && parent.scrollWidth > parent.clientWidth) {
          inScroller = true;
          break;
        }
      }
      const island = node.closest('.oo-pdf-topbar.is-islands > .oo-pdf-island');
      if (island && !node.closest('.oo-pdf-chrome-popover') && r.right > island.getBoundingClientRect().right + 1) clipped.add(content);
      // The active tool's underline extends below its button on phones and adds to scrollHeight.
      // Measure the rendered label itself against both the label box and the button.
      let tooTall = node.scrollHeight > node.clientHeight + 2;
      const label = node.matches('.is-phone-layout .oo-pdf-drawer-tool') && node.querySelector('.oo-pdf-rail-label');
      if (label) {
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        tooTall = text.top < r.top - 1 || text.bottom > r.bottom + 1 || label.scrollHeight > label.clientHeight + 2;
        if (text.left < Math.max(r.left, box.left) - 1 || text.right > Math.min(r.right, box.right) + 1) clipped.add(content);
      }
      if ((node.scrollWidth > node.clientWidth + 2 && !['auto','scroll'].includes(style.overflowX)) ||
        (tooTall && !['auto','scroll'].includes(style.overflowY)) ||
        (r.right > innerWidth + 1 || r.left < -1) && !inScroller) {
        clipped.add(content + ' (' + node.tagName + '.' + node.className + ', ' +
          node.scrollWidth + '/' + node.clientWidth + '×' + node.scrollHeight + '/' + node.clientHeight + ')');
      }
      const next = node.nextElementSibling;
      if (node.matches('button') && next?.matches('button') && visible(next)) {
        const b = next.getBoundingClientRect();
        if (Math.min(r.right,b.right) - Math.max(r.left,b.left) > 2 && Math.min(r.bottom,b.bottom) - Math.max(r.top,b.top) > 2)
          overlap.add(content + ' / ' + next.innerText);
      }
    }
    return { missing: [...missing], clipped: [...clipped], overlap: [...overlap] };
  }, english);
  reports.push({name, ...result});
  await page.screenshot({timeout:30000, path: resolve(output, name + '.png'), animations: 'disabled'});
  if (Object.values(result).some(values => values.length)) console.log(name, JSON.stringify(result));
}
async function run(width, height, colorScheme) {
  const phone = width < 600;
  const context = await browser.newContext({ locale: 'de-DE', viewport:{ width,height }, colorScheme,
    hasTouch:phone, isMobile:phone, deviceScaleFactor:1, reducedMotion:'reduce' });
  const page = await context.newPage();
  const id = width + '-' + colorScheme + '-';
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => { errors.push(id + e.stack); console.error(id, e.stack); });
  const button = name => page.getByRole('button', { name, exact:true }).filter({visible:true}).first();
  const press = async name => button(name).click();
  const close = async () => { await page.keyboard.press('Escape'); };
  const capture = name => inspect(page,id+name);
  const popover = id => page.locator('[data-chrome-popover="' + id + '"] > button[aria-haspopup]').filter({visible:true}).first();
  async function tryState(label, fn) {
    try { await fn(); }
    catch (error) {
      console.error(label, String(error).slice(0,350));
      errors.push(id + label + ' ' + String(error).slice(0,350));
      await page.screenshot({timeout:30000, path:resolve(output,id+label+'-failed.png')});
      await close();
    }
  }
  async function change(about, menu, value) {
    await press(about);
    await page.getByRole('menuitem',{name:menu,exact:true}).click();
    await page.getByText(value,{exact:true}).filter({visible:true}).last().click();
  }
  try {
    await page.goto(url, {timeout:30000});
    await page.getByText(de['Try a sample PDF'],{exact:true}).first().waitFor({timeout:15000});
    assert.equal(await page.locator('html').getAttribute('lang'),'de');
    await capture('empty');
    await tryState('about', async () => {
      await press('Über berg:work PDF');
      await capture('about');
      await page.getByText('Sprache',{exact:true}).filter({visible:true}).first().click();
      await capture('language');
      await close();
      await close();
    });
    await page.getByText(de['Try a sample PDF'],{exact:true}).first().click();
    await page.locator('.oo-pdf-sheet').first().waitFor({timeout:15000});
    await button(de.Pan).waitFor();
    await capture('open');
    for (const [label, name] of [['Lizenzen…','licences'], ['Für Firmen…','enterprise'], ['Fehlerbericht erstellen…','report']]) {
      await tryState(name, async () => {
        await press('Über berg:work PDF');
        await page.getByRole('menuitem',{name:label,exact:true}).click();
        await page.getByRole('dialog').filter({visible:true}).first().waitFor();
        await capture(name);
        await close();
      });
    }
    if (process.env.PDF_DIALOGS_ONLY) return await inspectDialogs(page, capture);
    await tryState('switch', async () => {
      const sheet = await page.locator('.oo-pdf-sheet').first().elementHandle();
      await change('Über berg:work PDF','Sprache','English');
      await button('Pan').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('bergwork.pdf.language')), 'en');
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      assert.ok(await sheet.evaluate(node => node.isConnected));
      await change('About berg:work PDF','Language','Deutsch');
      await button(de.Pan).waitFor();
      assert.ok(await sheet.evaluate(node => node.isConnected));
      await change('Über berg:work PDF','Sprache','System');
      assert.equal(await page.evaluate(() => localStorage.getItem('bergwork.pdf.language')), 'system');
      await button(de.Pan).waitFor();
    });
    await tryState('documents', async () => {
      const selector = page.locator('.oo-pdf-doc-menu [aria-haspopup=listbox]').filter({visible:true}).first();
      if (await selector.isVisible()) {
        await selector.click();
        await capture('documents');
        await close();
      }
    });
    await tryState('zoom', async () => {
      const selector = page.locator('.oo-pdf-zoom-host > button[aria-haspopup]').filter({visible:true}).first();
      if (await selector.isVisible()) {
        await selector.click();
        await capture('zoom');
        await close();
      }
    });
    for (const menu of ['select','add','markup','guides','save','more','tools']) {
      if (!await popover(menu).isVisible()) continue;
      await tryState(menu, async () => {
        await popover(menu).click();
        if (menu === 'select' && !await page.locator('[data-chrome-popover=select] .oo-pdf-chrome-popover').isVisible())
          await popover(menu).click();
        await capture(menu);
        await close();
      });
    }
    await tryState('pages', async () => {
      const pages = page.locator('.oo-pdf-topbar-pages-control').filter({visible:true}).first();
      if (await pages.isVisible()) await pages.click();
      else {
        await popover('tools').click();
        await page.locator('[data-chrome-popover=tools]').getByRole('button',{name:de.Pages,exact:true}).click();
      }
      await page.locator('.oo-pdf-page-actions').waitFor();
      await capture('pages');
      await page.locator('.oo-pdf-thumb').first().click({button:'right'});
      await page.getByRole('menu', {name:de['Page actions']}).waitFor();
      await capture('page-menu');
      await close();
      await close();
    });
    for (const key of ['Bookmarks','Page numbers','Watermark','Crop & resize pages','Forms','Comments','Sign','OCR',
      'Metadata','Optimize','Export images','Security','Compare','Batch','Guides & rulers']) {
      await tryState(key, async () => {
        await popover('tools').click();
        const option = page.locator('[data-chrome-popover=tools]').getByRole('button',{name:de[key] || key,exact:true});
        await option.click();
        await page.locator('.oo-pdf-drawer.is-open').first().waitFor();
        await capture(key.toLowerCase().replace(/[^a-z]+/g,'-'));
        await close();
      });
    }
    const palette = page.locator('.oo-pdf-command-palette');
    await tryState('commands', async () => {
      await page.keyboard.press('Control+k');
      await palette.waitFor();
      await capture('commands');
      await close();
    });
    for (const [command, label, selector] of [
      ['Insert pages from a file…','add-pages','.oo-pdf-add-page-modal'],
      ['Split PDF into files…','split','.oo-pdf-drawer.is-open'],
      ['Properties and layers','properties','.oo-pdf-inspector'],
    ]) {
      await tryState(label, async () => {
        await page.keyboard.press('Control+k');
        await palette.locator('input').fill(de[command]);
        await palette.getByText(de[command],{exact:true}).first().click();
        await page.locator(selector).first().waitFor();
        await capture(label);
        await close();
      });
    }
    await tryState('shortcuts',async () => {
      await page.keyboard.press('?');
      await page.getByRole('dialog').filter({visible:true}).first().waitFor();
      await capture('shortcuts');
      await close();
    });
    for (const [menu, key] of [['add','Text'], ['add','Rect'], ['markup','Highlight'], ['markup','Distance']]) {
      await tryState('tool-' + key, async () => {
        await popover(menu).click();
        const option = page.locator('[data-chrome-popover=' + menu + '] .oo-pdf-chrome-popover').getByRole('button',{name:de[key],exact:true});
        await option.click();
        await capture('tool-' + key.toLowerCase());
        if (key === 'Distance') {
          if (phone) await page.getByText(de['One finger marks · two fingers move the page'], {exact:true}).waitFor({state:'hidden'});
          const scale = page.locator('.oo-pdf-measure-scale, .oo-pdf-measure-options .oo-ui-status-main').filter({visible:true}).first();
          if (await scale.isVisible()) {
            await scale.click();
            await capture('scale');
            await close();
          }
          await press(de['Measurement style']);
          await capture('dimensions');
          await close();
        }
        await close();
        await button(de.Pan).click();
      });
    }
    await tryState('search',async () => {
      await page.keyboard.press('Control+f');
      await capture('search');
      await close();
      await page.keyboard.press('Control+h');
      await capture('replace');
      await close();
    });
    if (phone) await tryState('filling', async () => {
      const field = page.locator('.oo-pdf-sheet [data-field-name="checked_by"]').first();
      await field.tap();
      await page.keyboard.type('Test');
      const bar = page.getByRole('toolbar', { name:de['Form field navigation'] });
      await bar.getByRole('button', { name:de['Save PDF'], exact:true }).waitFor();
      await capture('filling');
      await bar.getByRole('button', { name:de['Done filling in'] }).tap();
    });
    await inspectDialogs(page, capture);
  } catch (error) {
    await page.screenshot({timeout:30000, path:resolve(output,id+'failed.png')});
    console.error(id, (await page.locator('body').innerText()).slice(0,800));
    throw error;
  } finally { await context.close(); }
}

try {
  for (const size of sizes.filter(([width]) => !process.env.PDF_WIDTH || width === Number(process.env.PDF_WIDTH))) {
    await run(...size);
    await writeFile(resolve(output,'report.json'), JSON.stringify({errors,reports},null,2));
  }
} finally {
  await browser.close();
  server.close();
  await writeFile(resolve(output,'report.json'), JSON.stringify({errors,reports},null,2));
}
assert.deepEqual(errors, []);
assert.deepEqual(reports.filter(item => item.clipped.length || item.missing.length || item.overlap.length), []);
