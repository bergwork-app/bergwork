import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { fixturePath } from './util';

test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

const css = (file: string): string => readFileSync(file, 'utf8').replace(/@import\s+(?:url\()?['"](\.[^'"]+)['"]\)?[^;]*;/gu,
  (_, next) => css(resolve(dirname(file), next))).replace(/url\([^)]*\)/gu, 'none');

async function app(page: Page) {
  const ui = resolve('../../packages/ui-bergwork');
  const styles = [ui + '/src/css/index.css', ui + '/schliff/look.css', ui + '/schliff/tinte.css', ui + '/schliff/enterprise/enterprise-button.css',
    resolve('../../apps/bergwork-pdf/web/src/bergwork-pdf.css')].map(css).join('\n');
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell.is-phone-layout').waitFor();
  await page.addStyleTag({ content: styles });
  await page.evaluate(() => { document.documentElement.dataset.look = 'schliff'; });
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Total: 120', { x: 180, y: 460 });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'offer.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

test('a comment masks the underlying PDF text in both themes', async ({ page }) => {
  await app(page);
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Insert', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Comment', exact: true }).tap();
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width / 2, sheet.y + sheet.height * 0.35);
  const note = page.locator('.oo-pdf-comment-popover');
  await note.locator('textarea').fill('Check the total');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      const root = document.documentElement;
      root.dataset.theme = theme;
      root.classList.remove('hc-theme-light', 'hc-theme-dark');
      root.classList.add('hc-theme-' + theme);
    }, theme);
    await expect(note).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/u);
  }
});

test('phone document tools: the active mark runs under its own label', async ({ page }) => {
  await app(page);
  await page.getByRole('button', { name: 'Document tools', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Forms', exact: true }).tap();
  const active = page.locator('.oo-pdf-drawer.is-open .oo-pdf-rail .is-active');
  await expect(active).toHaveText('Forms');
  const mark = await active.evaluate(node => {
    const css = getComputedStyle(node, '::before');
    return { left: parseFloat(css.left), top: parseFloat(css.top), width: parseFloat(css.width), height: node.clientHeight };
  });
  expect(mark.left).toBeGreaterThanOrEqual(0);
  expect(mark.top).toBeGreaterThanOrEqual(mark.height);
  expect(mark.width).toBeGreaterThan(20);
});

test('the app title bar leaves separate finger-sized targets for its actions', async ({ page }) => {
  await app(page);
  await page.evaluate(() => {
    const header = document.createElement('header');
    header.className = 'bw-titlebar';
    header.innerHTML = `<div class="bw-titlebar-brand">PDF</div><div class="bw-titlebar-document"></div>
      <div class="bw-titlebar-actions"><button class="bw-titlebar-button">Share</button>
      <button class="bw-enterprise-button">For enterprise</button>
      <button class="bw-titlebar-button">Info</button><button class="bw-titlebar-button">Style</button></div>`;
    document.body.prepend(header);
  });
  for (const [width, height] of [[360, 800], [430, 930], [800, 360]]) {
    await page.setViewportSize({ width, height });
    const boxes = await page.locator('.bw-titlebar-actions button:visible').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(width > 640 ? 4 : 3);
    for (const [index, box] of boxes.entries()) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1]?.right ?? 0);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
});

test('licence search and close fit with large text on a phone', async ({ page }, info) => {
  await app(page);
  await page.route('**/licenses.json', route => route.fulfill({ json: {
    app: { name: 'PDF' }, editor: { name: 'Editor', components: [] }, rust: [],
  } }));
  await page.addStyleTag({ content: '.bw-licences-head :is(input, h2) { font-size: 21px; }' });
  // Load the view at its real module path so its catalogue and the shared formatter resolve as in the app.
  const source = '/apps/bergwork-pdf/web/src/';
  for (const file of ['licenses-view.js', 'de.js']) {
    await page.route('**' + source + file, route => route.fulfill({
      path: resolve('../..' + source + file), contentType: 'text/javascript',
    }));
  }
  await page.addScriptTag({ type: 'module',
    content: `import { showLicences } from '${source}licenses-view.js'; void showLicences();`,
  });
  const field = page.getByRole('searchbox', { name: 'Find a component' });
  await expect(field).toBeVisible();
  for (const width of [360, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const space = await field.evaluate((input: HTMLInputElement) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = getComputedStyle(input).font;
      return input.clientWidth - 16 - ctx.measureText(input.placeholder).width;
    });
    expect(space).toBeGreaterThan(0);
    await info.attach('licence-' + width, { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
    await expect(page.getByRole('dialog', { name: 'Licences' })).toBeInViewport({ ratio: 0.99 });
  }
  await page.getByRole('button', { name: 'Close licences' }).tap();
  await expect(field).toBeHidden();
});

test('placing an image takes back the placement hint over its controls', async ({ page }, info) => {
  await app(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#314e63';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#e8b061';
    ctx.fillRect(155, 40, 88, 70);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Insert', exact: true }).tap();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Image', exact: true }).tap();
  await (await chooser).setFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  const hint = page.getByText('Click a page to place the image.', { exact: true });
  await expect(hint).toBeVisible();
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width / 2, sheet.y + sheet.height * 0.35);
  await expect(page.locator('.oo-pdf-object.type-image')).toBeVisible();
  await expect(hint).toHaveCount(0, { timeout: 1_000 });
  await info.attach('image-placed', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
});

test('opening a new PDF leaves the previous insertion tool behind', async ({ page }) => {
  await app(page);
  const bar = page.locator('.oo-pdf-toolbar');
  const hand = bar.getByRole('button', { name: 'Pan', exact: true });
  await bar.getByRole('button', { name: 'Insert', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Text', exact: true }).tap();
  await expect(hand).toHaveAttribute('aria-pressed', 'false');

  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([595, 842]);
  pdf.getForm().createTextField('Department').addToPage(sheet, { x: 46, y: 500, width: 480, height: 34 });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'registration.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const field = page.getByRole('textbox', { name: 'Department', exact: true });
  await expect(field).toBeVisible();
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
  await field.tap();
  await expect(field).toBeFocused();
});

test('phone search keeps all four touch targets below the query', async ({ page }) => {
  await app(page);
  await page.getByRole('button', { name: 'More document actions', exact: true }).tap();
  await page.getByRole('button', { name: 'Find in PDF', exact: true }).tap();
  const search = page.locator('.oo-pdf-searchbox');
  const field = search.getByRole('searchbox');
  await field.fill('Total');
  const next = search.getByRole('button', { name: 'Next match' });
  await expect(next).toBeEnabled();
  for (const [width, height] of [[360, 800], [430, 930], [800, 360]]) {
    await page.setViewportSize({ width, height });
    const input = (await field.boundingBox())!;
    const boxes = await search.getByRole('button').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(4);
    for (const [index, box] of boxes.entries()) {
      expect(box.top).toBeGreaterThanOrEqual(input.y + input.height);
      expect(box.top).toBe(boxes[0].top);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1]?.right ?? 0);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
  await next.tap();
  await search.getByRole('button', { name: 'Close search' }).tap();
  await expect(search).toHaveCount(0);
});

test('file notices leave both rows of phone search reachable', async ({ page }) => {
  await app(page);
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Insert', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Text', exact: true }).tap();
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('encrypted.pdf'));
  const dialog = page.getByRole('dialog', { name: 'Password required' });
  await dialog.getByLabel('Password').fill('test123');
  await dialog.getByRole('button', { name: 'Open PDF' }).tap();
  const notice = page.getByRole('status', { name: 'PDF protection removed' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'More document actions', exact: true }).tap();
  await page.getByRole('button', { name: 'Find in PDF', exact: true }).tap();
  const search = page.locator('.oo-pdf-searchbox');
  await expect(search).toBeVisible();
  for (const [width, height] of [[360, 800], [430, 437], [800, 360]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => {
      const row = (await search.boundingBox())!;
      return (await notice.boundingBox())!.y - (row.y + row.height);
    }).toBeGreaterThanOrEqual(0);
  }
  await search.getByRole('button', { name: 'Close search' }).tap();
  await expect(notice).toBeVisible();
});
