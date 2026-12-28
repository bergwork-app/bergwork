import { MISSING_PRIVATE_PDF, privateDoc } from '../support/private-docs.mjs';
import { Page, Locator, expect, Download } from '@playwright/test';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { createPdfToolkit } from 'pdfstudio';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '..', '..');
export const FIXTURES = resolve(REPO_ROOT, 'test', 'fixtures');
export const ARTIFACTS = resolve(REPO_ROOT, 'test', 'artifacts');
if (!existsSync(ARTIFACTS)) mkdirSync(ARTIFACTS, { recursive: true });
/** A folder only this worker writes to. In a shared one, two workers (also two repeats of one test) empty each other's
 *  files: the editor then rightly says that the PDF it is given is empty. */
export const workerArtifacts = (name: string) => join(ARTIFACTS, name, `worker-${process.env.TEST_PARALLEL_INDEX ?? 0}`);

export function fixturePath(name: string) {
  return resolve(FIXTURES, name);
}

/** Open the PDF Tools page on the given sub-tab (defaults to Organize). */
export async function openPdfTools(
  page: Page,
  subTab = 'organize',
  options: { disableNativeSavePicker?: boolean; realRotateHandle?: boolean } = {},
) {
  if (options.disableNativeSavePicker !== false) {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: undefined,
      });
    });
  }
  // With a mouse the frame rotates from zones outside its corners; the round handle, which pointer tests drag at an
  // exact spot, is kept for touch and the keyboard. pdf-island-chrome.spec.ts drives the zones; `realRotateHandle`
  // leaves the handle as the product shows it (hidden with a mouse, PDF-F42).
  if (!options.realRotateHandle) await page.addInitScript(() => {
    const show = () => {
      const style = document.createElement('style');
      style.textContent = '.oo-pdf-shell .oo-pdf-rotate-handle { opacity: 1 !important; pointer-events: auto !important; }';
      document.documentElement.append(style);
    };
    if (document.documentElement) show(); else document.addEventListener('readystatechange', show, { once: true });
  });
  await page.goto(`/tools/pdf-tools${process.env.FW_NATIVE_OVERLAY ? `?nativeOverlay=${encodeURIComponent(process.env.FW_NATIVE_OVERLAY)}` : ''}#${subTab}`);
  await page.waitForLoadState('domcontentloaded');
  // The current PDF workbench is React-owned; wait for the shell and either
  // the empty state or the loaded editor chrome.
  await page.waitForFunction(() => {
    return !!document.querySelector('.oo-pdf-shell') &&
      (!!document.querySelector('.oo-pdf-empty') || !!document.querySelector('.oo-pdf-topbar'));
  });
}

/** Upload one or more PDFs into the primary (empty-state) dropzone. */
export async function uploadPdf(page: Page, ...paths: string[]) {
  const resolved = paths.map(p => paths.length === 1 && !p.includes('/') && !p.includes('\\')
    ? fixturePath(p)
    : p.startsWith('/') || /^[A-Z]:\\/.test(p) ? p : fixturePath(p));
  const before = await page.locator('.oo-pdf-doc-tab').count();
  const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  await input.waitFor({ state: 'attached' });
  await input.setInputFiles(resolved);
  await expect
    .poll(
      async () => page.locator('.oo-pdf-doc-tab').count(),
      { timeout: 30_000 }
    )
    .toBeGreaterThanOrEqual(before + resolved.length);
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
      return !!canvas && canvas.width > 0 && canvas.height > 0;
    },
    undefined,
    { timeout: 30_000 }
  );
}

/** Open a second/third/... PDF as a new document tab. */
export async function addPdfTab(page: Page, fixture: string) {
  const p = fixturePath(fixture);
  const before = await page.locator('.oo-pdf-doc-tab').count();
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(p);
  await expect
    .poll(
      async () => page.locator('.oo-pdf-doc-tab').count(),
      { timeout: 25_000 }
    )
    .toBe(before + 1);
}

/**
 * Pick a canvas tool (Select, Rect, Draw, …). On phones the tools that do not
 * fit into the tool strip are listed in the "More document actions" menu.
 */
const ADD_TOOLS = ['Text', 'Image', 'Rect', 'Ellipse', 'Arrow', 'Draw', 'Comment', 'Visual signature'];
const MARKUP_TOOLS = ['Highlight', 'Underline', 'Strikethrough', 'Redact'];

function pageOf(target: Page | Locator): Page {
  return typeof (target as Locator).page === 'function' ? (target as Locator).page() : target as Page;
}

function canvasToolbar(page: Page) {
  return page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
}

/** Opens one of the canvas toolbar's popovers (Select = Edit PDF's object types, Add, Markup, Guides) and returns it. */
export async function openToolbarPopover(target: Page | Locator, group: 'Select' | 'Add' | 'Markup' | 'Guides') {
  const page = pageOf(target);
  const trigger = page.locator(`.oo-pdf-tool-group-${group.toLowerCase()} > .oo-pdf-chrome-button[aria-haspopup]`);
  // Phones: Edit PDF is one button: a click turns editing on and, clicked again, off (PDF-F8); a long press on the
  // active button opens the object types.
  const compact = group === 'Select' && await trigger.evaluate(node => node.classList.contains('oo-pdf-split-main'));
  if (compact && await trigger.getAttribute('aria-pressed') !== 'true') {
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-pressed', 'true');
  }
  if (await trigger.getAttribute('aria-expanded') !== 'true') {
    if (compact) await trigger.dispatchEvent('contextmenu'); else await trigger.click();
  }
  const panel = page.locator(`.oo-pdf-tool-group-${group.toLowerCase()} .oo-pdf-chrome-popover`);
  await expect(panel).toBeVisible();
  return panel;
}

async function closeToolbarPopover(page: Page, group: string) {
  const trigger = page.locator(`.oo-pdf-tool-group-${group.toLowerCase()} > .oo-pdf-chrome-button[aria-haspopup]`);
  // Escape closes it everywhere; on a phone the Edit PDF button itself would switch editing off.
  if (await trigger.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
}

export type SelectableObjectFilter = 'All' | 'Text' | 'Images' | 'Paths' | 'Forms' | 'Markup';

/**
 * Activates Edit PDF (the Select tool) without toggling an already enabled
 * filter back off. The main button turns it on with every object type; the
 * chevron opens the object types. On phones both stay as icon-only buttons.
 */
export async function activateSelectTool(target: Page | Locator, filter: SelectableObjectFilter = 'All') {
  const page = pageOf(target);
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  if (filter === 'All' && await main.getAttribute('aria-pressed') !== 'true') {
    await main.click();
    await expect(main).toHaveAttribute('aria-pressed', 'true');
  }
  const panel = await openToolbarPopover(page, 'Select');
  const item = filter === 'All'
    ? panel.getByRole('button', { name: filter, exact: true })
    : panel.getByRole('group', { name: 'Selectable PDF object types' })
      .getByRole('button', { name: filter, exact: true });
  if (await item.getAttribute('aria-pressed') !== 'true') await item.click();
  await expect(item).toHaveAttribute('aria-pressed', 'true');
  await closeToolbarPopover(page, 'Select');
  await expect(main).toHaveAttribute('aria-pressed', 'true');
}

/** Turns Select on with every kind of object selectable. */
/** The path editor's action bar (a mini toolbar outside the isolation dialog). */
export function pathBar(page: Page) {
  return page.getByRole('toolbar', { name: 'Edit path' });
}

/** Opens the path bar's "More path actions" menu and returns one of its items (Close/Open path, Reverse, Detach). */
export async function pathMenuItem(page: Page, name: string | RegExp) {
  await pathBar(page).getByRole('button', { name: 'More path actions' }).click();
  const item = page.getByRole('menu', { name: 'More path actions' }).getByRole('menuitem', { name });
  await expect(item).toBeVisible();
  return item;
}

/**
 * The „…“ menu of a layer's head in Properties and in an expanded Layers row (Variant A, Rückmeldung 2026-12-18): hide, lock
 * and rename stay in sight; Bring forward, Send backward, Bring to front, Send to back, Duplicate and Delete live here.
 * Opens it on `layer` (the layer item or any element around its head) and returns the item; a disabled item stays.
 */
export async function layerMenuItem(layer: Locator, name: string | RegExp) {
  const page = layer.page();
  const menu = page.getByRole('menu', { name: 'Layer actions' });
  if (!await menu.isVisible()) await layer.getByRole('button', { name: 'More layer actions', exact: true }).click();
  const item = menu.getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name });
  await expect(item).toBeVisible();
  return item;
}

/** Chooses an item of a layer's „…“ menu (see layerMenuItem). */
export async function layerAction(layer: Locator, name: string | RegExp) {
  await (await layerMenuItem(layer, name)).click();
}

/** Closes a layer's „…“ menu without choosing (after checking an item's state). */
export async function closeLayerMenu(page: Page) {
  const menu = page.getByRole('menu', { name: 'Layer actions' });
  if (await menu.isVisible()) await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

export async function selectAllObjects(target: Page | Locator) {
  return activateSelectTool(target, 'All');
}

/** Chooses a canvas tool by name; tools that add objects or mark text live in the Add and Markup popovers. */
export async function selectPdfTool(target: Page | Locator, name: string) {
  const page = pageOf(target);
  if (name === 'Select') return activateSelectTool(page);
  if (name === 'Pan') {
    const pan = canvasToolbar(page).getByRole('button', { name: 'Pan', exact: true });
    if (await pan.getAttribute('aria-pressed') !== 'true') await pan.click();
    return;
  }
  const group = ADD_TOOLS.includes(name) ? 'Add' : MARKUP_TOOLS.includes(name) ? 'Markup' : null;
  if (!group) throw new Error(`Unknown PDF tool: ${name}`);
  const panel = await openToolbarPopover(page, group);
  const item = panel.getByRole('button', { name, exact: true });
  // Choosing the active tool again would put it down.
  if (await item.getAttribute('aria-pressed') === 'true') await closeToolbarPopover(page, group);
  else await item.click();
  await expect(canvasToolbar(page).locator(`.oo-pdf-tool-group-${group.toLowerCase()} > .oo-pdf-chrome-button`)).toHaveAttribute('aria-pressed', 'true');
}

async function selectableTypeItem(page: Page, label: string) {
  const panel = await openToolbarPopover(page, 'Select');
  return panel.getByRole('group', { name: 'Selectable PDF object types' }).getByRole('button', { name: label, exact: true });
}

/** Whether objects of one type (Text, Images, Paths, Forms, Markup) can be selected. */
export async function selectableTypeState(target: Page | Locator, label: string) {
  const page = pageOf(target);
  const on = await (await selectableTypeItem(page, label)).getAttribute('aria-pressed') === 'true';
  await closeToolbarPopover(page, 'Select');
  return on;
}

/** Makes one object type selectable or not (turning Select on or off as the popover does). */
export async function setSelectableType(target: Page | Locator, label: string, on: boolean) {
  const page = pageOf(target);
  const item = await selectableTypeItem(page, label);
  if ((await item.getAttribute('aria-pressed') === 'true') !== on) await item.click();
  await expect(item).toHaveAttribute('aria-pressed', String(on));
  await closeToolbarPopover(page, 'Select');
}

export async function toggleSelectableType(target: Page | Locator, label: string) {
  const page = pageOf(target);
  await (await selectableTypeItem(page, label)).click();
  await closeToolbarPopover(page, 'Select');
}

/** Makes only the given object types selectable (Select popover). */
export async function setSelectableTypes(page: Page, types: string[]) {
  const panel = await openToolbarPopover(page, 'Select');
  for (const label of ['Text', 'Images', 'Paths', 'Forms', 'Markup']) {
    const item = panel.getByRole('group', { name: 'Selectable PDF object types' }).getByRole('button', { name: label, exact: true });
    const wanted = types.includes(label);
    if ((await item.getAttribute('aria-pressed') === 'true') !== wanted) await item.click();
  }
  await closeToolbarPopover(page, 'Select');
}

/**
 * The Drawing guides / Rulers / Snap toggles: the Guides popover of the canvas
 * toolbar, or on narrow phones (≤ 400 px) the "More document actions" menu.
 * Returns the container and a function that closes it again.
 */
export async function openGuideToggles(target: Page | Locator) {
  const page = pageOf(target);
  const guides = page.locator('.oo-pdf-tool-group-guides > .oo-pdf-chrome-button');
  if (await guides.count()) {
    const panel = await openToolbarPopover(page, 'Guides');
    return { panel, close: () => closeToolbarPopover(page, 'Guides') };
  }
  const more = page.getByRole('button', { name: 'More document actions', exact: true });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  const panel = page.getByRole('group', { name: 'More document actions' });
  return { panel, close: async () => { if (await more.getAttribute('aria-expanded') === 'true') await more.click(); } };
}

/** Presses Zoom in / Zoom out / Fit width in the zoom popover above the zoom level. */
export async function clickZoom(target: Page | Locator, which: 'in' | 'out' | 'fit') {
  const page = pageOf(target);
  const level = canvasToolbar(page).getByRole('button', { name: /^\d+%$/ });
  if (await level.getAttribute('aria-expanded') !== 'true') await level.click();
  const label = which === 'in' ? 'Zoom in' : which === 'out' ? 'Zoom out' : 'Fit width';
  await page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name: label, exact: true }).click();
}

/**
 * Opens Properties/Layers (it may already be open for a selection) and shows
 * the requested tab; by default Properties with a selection, else Layers.
 */
export async function openLayers(target: Page | Locator, tab?: 'Properties' | 'Layers',
  { expandPropertySections = true }: { expandPropertySections?: boolean } = {}) {
  const page = pageOf(target);
  const trigger = page.locator('[data-pdf-layers-trigger="true"]:visible').first();
  const panel = page.locator('.oo-pdf-inspector');
  // Properties that opened for a selection close shortly after it ends, so a
  // panel seen open may still go away: retry until it is open and settled.
  await expect(async () => {
    // Phones: while a field on the page is written (a comment's popover opens with the focus) the bars step aside
    // (phone-typing-state); end the writing first, as Done does.
    if (!await trigger.count()) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    if (await trigger.getAttribute('aria-pressed', { timeout: 2_000 }) !== 'true') await trigger.click({ timeout: 2_000 });
    await expect(panel).toBeVisible({ timeout: 2_000 });
    // Phones: a selection opens the sheet collapsed to one row; raise it first.
    const peek = panel.locator('.oo-pdf-sheet-peek-title');
    if (await peek.isVisible()) await peek.click({ timeout: 2_000 });
    if (tab) {
      const button = panel.getByRole('tab', { name: tab, exact: true });
      if (await button.getAttribute('aria-selected', { timeout: 2_000 }) !== 'true') await button.click({ timeout: 2_000 });
      await expect(button).toHaveAttribute('aria-selected', 'true', { timeout: 2_000 });
    }
  }).toPass({ timeout: 20_000 });
  if ((tab ?? 'Properties') === 'Properties' && expandPropertySections) {
    const active = panel.locator('.oo-pdf-layer-item.is-active').first();
    for (const trigger of await active.locator('.oo-ui-section-toggle').all()) {
      if (await trigger.getAttribute('aria-expanded') !== 'true' && await trigger.isEnabled()) await trigger.click();
    }
  }
  return panel;
}

async function openDocumentMenu(page: Page) {
  const button = page.locator('.oo-pdf-doc-menu-button');
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

/** Clicks a row of the document menu (a former document tab). */
export async function clickDocTab(tab: Locator) {
  await openDocumentMenu(tab.page());
  await tab.locator('.oo-pdf-doc-select').click();
}

/** Clicks a control inside the document menu, e.g. a document's Close button. */
export async function clickInDocumentMenu(target: Locator) {
  await openDocumentMenu(target.page());
  await target.click();
}

/** Rotates the current page; on phones the buttons are in the "More document actions" menu. */
export async function rotatePage(target: Page | Locator, direction: 'left' | 'right') {
  const page = pageOf(target);
  const name = `Rotate page ${direction}`;
  const inTopBar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name, exact: true });
  if (await inTopBar.isVisible()) {
    await inTopBar.click();
    return;
  }
  const more = page.getByRole('button', { name: 'More document actions', exact: true });
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name, exact: true }).click();
  await more.click();
}

/** Switches to an open document through the document menu of the top bar. */
export async function switchDocument(page: Page, name: string | RegExp) {
  const button = page.locator('.oo-pdf-doc-menu-button');
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await page.locator('.oo-pdf-doc-menu-list .oo-pdf-doc-select', { hasText: name }).first().click();
}

/** Switch to a specific PDF-tools sub-tab via the URL hash (sidebar nav). */
export async function switchTab(page: Page, tabId: string) {
  if (tabId === 'find') {
    // Find is the top bar search; #find opens it (Ctrl+F does the same).
    await page.evaluate(() => { window.location.hash = ''; window.location.hash = 'find'; });
    await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toBeVisible();
    return;
  }
  await page.evaluate((id) => { window.location.hash = id; }, tabId);
  const labels: Record<string, string> = {
    organize: 'Pages',
    document: 'Pages',
    pages: 'Pages',
    edit: 'Pages',
    metadata: 'Metadata',
    optimize: 'Optimize',
    security: 'Security',
    ocr: 'OCR',
    forms: 'Forms',
    compare: 'Compare',
    batch: 'Batch',
    find: 'Find',
    outline: 'Bookmarks',
    pageNumbers: 'Page numbers',
    watermark: 'Watermark',
    certificateSignature: 'Sign',
    sign: 'Sign',
  };
  await selectDrawerTool(page, labels[tabId] || tabId);
}

/** Saves every open PDF as an editable .bwpdf workspace from the site Settings menu. */
export async function saveWorkspaceFromSettings(page: Page) {
  const trigger = page.locator('#fw-more');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await page.getByRole('menuitem', { name: 'Save PDF workspace', exact: true }).click();
}

/** Redo from the canvas toolbar, or on phones from "More document actions". */
export async function redoFromChrome(page: Page, { tap = false } = {}) {
  const direct = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Redo', exact: true });
  if (await direct.isVisible()) {
    await expect(direct).toBeEnabled();
    return tap ? direct.tap() : direct.click();
  }
  const more = page.getByRole('button', { name: 'More document actions', exact: true });
  if (await more.getAttribute('aria-expanded') !== 'true') await (tap ? more.tap() : more.click());
  const item = page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Redo', exact: true });
  await expect(item).toBeEnabled();
  await (tap ? item.tap() : item.click());
  if (await more.getAttribute('aria-expanded') === 'true') await (tap ? more.tap() : more.click());
}

/** Opens the Pages drawer (page thumbnails and page actions) unless it is already open. */
export async function openPagesPanel(page: Page) {
  const button = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true });
  if (await button.isVisible()) {
    if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
  } else {
    // Phones: Pages is the first entry of the Document tools menu.
    // The menu is the arrow of the Document tools split button (the only button on phones).
    const trigger = page.locator('.oo-pdf-topbar-tools > [aria-haspopup]').filter({ visible: true }).first();
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    await page.getByRole('group', { name: 'Document tools' }).getByRole('button', { name: 'Pages', exact: true }).click();
  }
  await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
  await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Pages');
  await settleDrawer(page);
}

/** Waits for the drawer's slide-in transition, so measured geometry is final. */
async function settleDrawer(page: Page) {
  await page.locator('.oo-pdf-drawer').evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
}

/**
 * Pick a function in the left drawer: 'Pages' (also 'Document') opens the
 * Pages panel, anything else a Document tool. With the drawer closed the tool
 * is chosen from the top bar's Document tools menu; once open, every function
 * is one button in the drawer's rail (the label is its accessible name).
 */
export async function selectDrawerTool(page: Page, label: string | RegExp) {
  if (label === 'Pages' || label === 'Document') return openPagesPanel(page);
  const pattern = typeof label === 'string' ? new RegExp('^' + label + '$') : label;
  const drawer = page.locator('.oo-pdf-drawer');
  if (await drawer.evaluate(el => el.classList.contains('is-open')).catch(() => false)) {
    await drawer.locator('.oo-pdf-rail .oo-pdf-drawer-tool', { hasText: pattern }).click();
  } else {
    // The menu is the arrow of the Document tools split button (the only button on phones).
    const trigger = page.locator('.oo-pdf-topbar-tools > [aria-haspopup]').filter({ visible: true }).first();
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    await page.getByRole('group', { name: 'Document tools' })
      .locator('.oo-pdf-chrome-menu-item', { hasText: pattern }).click();
  }
  await expect(drawer).toHaveClass(/is-open/);
  await expect(drawer.locator('.oo-pdf-drawer-tool.is-active')).toContainText(pattern);
  await settleDrawer(page);
}

/** Open a legacy <details> or the replacement Properties disclosure. */
export async function openDetails(details: Locator) {
  if (await details.evaluate(element => element.matches('[data-section-key]'))) {
    const trigger = details.getByRole('button').first();
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    return;
  }
  if (await details.getAttribute('open') === null) await details.locator('summary').first().click();
  await expect(details).toHaveAttribute('open', '');
}

/** Open one of the collapsed groups in the selected Properties row. */
export async function openPropertySection(row: Locator, label: string | RegExp) {
  const trigger = row.getByRole('button', { name: label, exact: typeof label === 'string' }).first();
  const section = trigger.locator('xpath=ancestor::section[@data-section-key][1]');
  await expect(trigger).toBeVisible();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  return section;
}

/** Choose an inspector font through the searchable custom picker and wait for its PDF commit. */
export async function chooseFont(row: Locator, labelOrRegex: string | RegExp) {
  const page = row.page();
  if (await row.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(row, 'Font');
  else await openPropertySection(row, 'Appearance');
  const richText = row.getByRole('textbox', { name: 'Rich text', exact: true });
  const richTextWasFocused = await richText.count()
    ? await richText.evaluate(element => document.activeElement === element)
    : false;
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const trigger = row.getByRole('combobox', { name: 'Font', exact: true }).first();
  await trigger.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await expect(picker).toBeVisible();
  const search = picker.getByRole('searchbox', { name: 'Search fonts' });
  const query = typeof labelOrRegex === 'string'
    ? labelOrRegex.replace(/\s+(?:Bold|Italic|Bold Italic)$/u, '')
    : labelOrRegex.source.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/u)[0] || '';
  if (query) await search.fill(query);
  const exact = typeof labelOrRegex === 'string';
  const documentOption = picker.getByRole('group', { name: 'This PDF', exact: true })
    .getByRole('option', { name: labelOrRegex, exact });
  const option = await documentOption.count()
    ? documentOption.first()
    : picker.getByRole('option', { name: labelOrRegex, exact }).first();
  await option.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  if (await richText.count()) {
    await expect(trigger).toContainText(labelOrRegex, { timeout: 30_000 });
    await expect(row.locator('.oo-rich-text-inspector[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    if (richTextWasFocused) {
      await expect(richText).toBeFocused({ timeout: 30_000 });
      await richText.press('Control+Enter');
    }
  }
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
    timeout: 30_000,
  }).toBeGreaterThan(before);
}

/** Upload and apply a font from the final action in the inspector font picker. */
export async function uploadFontThroughPicker(row: Locator, path: string,
  { preserveSelection = false }: { preserveSelection?: boolean } = {}) {
  const page = row.page();
  if (await row.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(row, 'Font');
  else await openPropertySection(row, 'Appearance');
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const richText = row.getByRole('textbox', { name: 'Rich text', exact: true });
  const hadActiveRichSelection = preserveSelection && await richText.count()
    ? await richText.evaluate(node => document.activeElement === node &&
      (node as HTMLTextAreaElement).selectionStart !== (node as HTMLTextAreaElement).selectionEnd)
    : false;
  if (await richText.count() && !hadActiveRichSelection) {
    await richText.focus();
    await richText.press('Control+a');
  }
  const trigger = row.getByRole('combobox', { name: 'Font', exact: true }).first();
  const uploadInput = row.getByLabel('Upload font file', { exact: true });
  const uploadSequence = Number(await uploadInput.getAttribute('data-upload-sequence') || 0);
  await trigger.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('button', { name: 'Upload font file…', exact: true }).click();
  await uploadInput.setInputFiles(path);
  if (await richText.count()) {
    // An already registered face can be applied again without changing the
    // resource count or committing until Control+Enter. The picker's upload
    // sequence advances only after registration and draft application finish.
    await expect.poll(async () => Number(await uploadInput.getAttribute('data-upload-sequence') || 0), {
      timeout: 30_000,
    }).toBeGreaterThan(uploadSequence);
    await expect(row.locator('.oo-rich-text-inspector[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    if (!hadActiveRichSelection) {
      await richText.press('Control+Enter');
      await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
        timeout: 30_000,
      }).toBeGreaterThan(before);
    }
    return;
  }
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
    timeout: 30_000,
  }).toBeGreaterThan(before);
}

/** Choose an option from any custom combobox inside Properties/Layers. */
export async function chooseInspectorOption(scope: Locator, label: string, option: string | RegExp) {
  // A choice in a section's head (Position units) lives beside its fields, not inside them.
  const section = scope.locator('xpath=ancestor-or-self::section[@data-section-key][1]');
  let trigger = scope.getByRole('combobox', { name: label, exact: true }).first();
  if (!(await trigger.count())) trigger = section.getByRole('combobox', { name: label, exact: true }).first();
  if (await trigger.evaluate(node => node.tagName === 'SELECT')) {
    // A short fixed list is the browser's own select (the Select block).
    const labels = await trigger.locator('option').allTextContents();
    const wanted = labels.find(text => typeof option === 'string' ? text === option : option.test(text));
    if (wanted == null) throw new Error(`No option ${option} in ${label}`);
    await trigger.selectOption({ label: wanted });
    return trigger;
  }
  await trigger.click();
  const listbox = scope.page().getByRole('listbox', { name: label, exact: true });
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: option, exact: typeof option === 'string' }).first().click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  return trigger;
}

/** Choose an Optimize mode: vector, images, or a raster profile (quality, balanced, small). */
export async function chooseOptimizationMode(page: Page, mode: 'vector' | 'images' | 'quality' | 'balanced' | 'small') {
  const modes = page.getByRole('radiogroup', { name: 'Optimization mode' });
  if (mode === 'vector') return modes.getByRole('radio', { name: /^Lossless/ }).check();
  if (mode === 'images') return modes.getByRole('radio', { name: /^Compress images/ }).check();
  await modes.getByRole('radio', { name: /^Raster copy/ }).check();
  const dpi = { quality: '220 dpi', balanced: '150 dpi', small: '105 dpi' }[mode];
  await page.getByRole('radiogroup', { name: 'Raster resolution' }).getByRole('radio', { name: dpi, exact: true }).check();
}

/**
 * Click an element and capture the resulting browser download. Saves it to
 * test/artifacts/saved/worker-<n>/<prefix>-<name> and returns the saved path + bytes.
 */
export async function clickAndDownload(
  page: Page,
  clicker: () => Promise<void>,
  prefix = 'out'
): Promise<{ path: string; bytes: Buffer; name: string; download: Download }> {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await clicker();
  const dl = await downloadPromise;
  const name = dl.suggestedFilename() || 'download.bin';
  const dest = join(workerArtifacts('saved'), `${prefix}-${name}`);
  await dl.saveAs(dest);
  return { path: dest, bytes: readFileSync(dest), name, download: dl };
}

/** Parse a PDF from bytes (for assertions on page count / metadata). */
export async function parsePdf(bytes: Buffer | Uint8Array) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return doc;
}

let qpdfToolkitPromise: ReturnType<typeof createPdfToolkit> | null = null;

/** Parse with the product's qpdf-WASM engine, independent of pdf-lib/pdf.js. */
export async function validatePdfWithQpdfWasm(bytes: Buffer | Uint8Array, password = '') {
  qpdfToolkitPromise ||= createPdfToolkit();
  const toolkit = await qpdfToolkitPromise;
  const info = await toolkit.getInfo(bytes, { password });
  if (!Number.isInteger(info.pageCount) || info.pageCount < 1) {
    throw new Error('qpdf-WASM did not find any readable PDF pages.');
  }
  return info;
}

export function availableCommand(command: string, args = ['--version']) {
  const probe = spawnSync(command, args, { encoding: 'utf8' });
  return !probe.error && probe.status === 0;
}

/** Require qpdf's strict structural check for release-gate exports. */
export function validatePdfWithRequiredQpdf(pdfPath: string, password = '') {
  if (!availableCommand('qpdf', ['--version'])) {
    throw new Error('qpdf is required for this PDF release gate but is not installed.');
  }
  const result = spawnSync('qpdf', [
    ...(password ? [`--password=${password}`] : []),
    '--check',
    pdfPath,
  ], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`qpdf rejected ${pdfPath}:\n${result.stderr || result.stdout}`);
  }
  return 'qpdf';
}

/** Validate an exported file with every independent PDF reader available locally. */
export function validatePdfWithExternalReaders(pdfPath: string, password = ''): string[] {
  const validated: string[] = [];
  const run = (reader: string, command: string, args: string[]) => {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`${reader} rejected ${pdfPath}:\n${result.stderr || result.stdout}`);
    }
    validated.push(reader);
  };
  if (availableCommand('pdfinfo', ['-v'])) {
    run('Poppler pdfinfo', 'pdfinfo', [...(password ? ['-upw', password] : []), pdfPath]);
  }
  if (availableCommand('mutool', ['-v'])) {
    run('MuPDF mutool', 'mutool', ['info', ...(password ? ['-p', password] : []), pdfPath]);
  }
  if (availableCommand('qpdf', ['--version'])) {
    run('qpdf', 'qpdf', [...(password ? [`--password=${password}`] : []), '--check', pdfPath]);
  }
  const pythonCandidates = [
    process.env.PYPDF_PYTHON,
    '/tmp/fernwork-pdf-audit-venv/bin/python',
    'python3',
  ].filter((candidate, index, all): candidate is string => Boolean(candidate) && all.indexOf(candidate) === index);
  const python = pythonCandidates.find(candidate => {
    const probe = spawnSync(
      candidate,
      ['-c', password ? 'import pypdf; import cryptography' : 'import pypdf'],
      { encoding: 'utf8' },
    );
    return !probe.error && probe.status === 0;
  });
  if (python) {
    run('pypdf strict', python, [
      '-c',
      [
        'import sys',
        'from pypdf import PdfReader',
        'reader = PdfReader(sys.argv[1], strict=True)',
        'password = sys.argv[2]',
        'reader.decrypt(password) if reader.is_encrypted else None',
        'list(reader.pages)',
        'reader.get_fields()',
      ].join(';'),
      pdfPath,
      password,
    ]);
  }
  return validated;
}

/** Dismiss toasts so they can't cover buttons in subsequent clicks. */
export async function clearToasts(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
  });
}

/** Clear all persisted session state (localStorage + sessionStorage). */
/**
 * A private real-world PDF by its neutral key (test/support/private-docs.mjs: file names and texts live in the gitignored
 * test/pdfs/private-docs.json). When it is missing the path is a neutral one that does not exist: skip with
 * `test.skip(!existsSync(path), MISSING_PRIVATE_PDF)`; the end of the run counts it by spec.
 */
export { MISSING_PRIVATE_PDF };
export const privatePdf = (key: string) => privateDoc(key).path;
/** A text of that document, by name; a placeholder while the document is missing. */
export const privateText = (key: string, name: string) => privateDoc(key).text(name);

/**
 * A freely downloadable PDF of someone else (test/fixtures/external-pdfs.json: source, version, SHA-256), loaded by
 * `node test/fixtures/fetch-external-pdfs.mjs`, which the Playwright setup and `npm run fixtures` run. Skip with
 * `missingExternalPdf(path)`, so the end of the run counts it as "file missing".
 */
export function externalPdf(envVar: string, name: string) {
  return process.env[envVar] || join(FIXTURES, name);
}
export const missingExternalPdf = (path: string) => `File missing (external PDF): ${path}`;

export async function resetAppState(page: Page) {
  await page.addInitScript(() => {
    try { localStorage.clear(); } catch {}
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    // The default-ux project sets this cookie (which survives localStorage.clear) to keep the shipped defaults.
    if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) {
      try { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } catch {}
    }
    try { sessionStorage.clear(); } catch {}
  });
}

/** Open a PDF with pdfjs-dist in Node using its bundled standard-font data. */
export async function openPdfJsNodeDocument(bytes: Buffer | Uint8Array) {
  // Lazy import so the legacy build is only loaded when needed.
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // Standard Type-1 fonts (Helvetica, Times, Courier, etc.) require the font
  // data files at runtime when running in Node — no CDN available.
  const { fileURLToPath: _ftu } = await import('node:url');
  const { join: _join, dirname: _dir } = await import('node:path');
  const _here = _dir(_ftu(import.meta.url));
  const standardFontDataUrl = _join(_here, '../../node_modules/pdfjs-dist/standard_fonts/') + '/';
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes), useWorker: false, isEvalSupported: false, standardFontDataUrl });
  return loadingTask.promise;
}

/** Extract plain text from a PDF buffer using pdfjs-dist (Node). */
export async function extractPdfText(bytes: Buffer | Uint8Array): Promise<string> {
  const doc = await openPdfJsNodeDocument(bytes);
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out += content.items.map((it: any) => it.str).join(' ') + '\n';
  }
  await doc.destroy();
  return out;
}

export function saveArtifact(name: string, data: string | Buffer) {
  const dest = join(ARTIFACTS, name);
  writeFileSync(dest, data);
  return dest;
}

/**
 * Reset the PDF workbench to the empty state without a full page reload.
 * Clicks the app's "close all" button (#pdf-session-clear) if it is visible,
 * otherwise falls back to clearing storage + reload.
 */
export async function resetWorkbench(page: Page) {
  const handled = await page.evaluate(() => {
    const btn = document.getElementById('pdf-session-clear') as HTMLButtonElement | null;
    if (btn && !btn.disabled) { btn.click(); return true; }
    return false;
  });
  if (!handled) {
    await page.evaluate(() => {
      try { localStorage.clear(); } catch {}
      try { sessionStorage.clear(); } catch {}
    });
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
  }
  // Confirm dialog (if the app shows one) — accept quickly if it appears.
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !!document.querySelector('#pdf-drop-empty .dropzone'), undefined, { timeout: 15_000 });
}

/**
 * Upload a file into the already-open workbench as a *second* document tab.
 * Mirrors addPdfTab but takes an absolute path so the corpus spec can feed
 * arbitrary paths outside test/fixtures/.
 */
export async function addPdfTabFromPath(page: Page, absolutePath: string) {
  const before = await page.locator('.pdf-doc-tab:not(.pdf-doc-tab-add)').count();
  await page.locator('#pdf-new-doc-input').setInputFiles(absolutePath);
  await expect
    .poll(
      async () => page.locator('.pdf-doc-tab:not(.pdf-doc-tab-add)').count(),
      { timeout: 25_000 }
    )
    .toBe(before + 1);
}

/**
 * On wider windows the canvas toolbar floats over the bottom of the page area.
 * Scrolls the viewport so `locator` sits in the free area above it (no-op on
 * phones and when it already does). Pointer gestures that start under the
 * toolbar would otherwise hit the toolbar instead of the page.
 */
export async function scrollClearOfFloatingToolbar(page: Page, locator: Locator) {
  const moved = await locator.evaluate((node: Element) => {
    const viewport = node.closest('.oo-pdf-viewport') as HTMLElement | null;
    if (!viewport) return false;
    const shell = viewport.closest('.oo-pdf-shell');
    const toolbar = shell?.querySelector('.oo-pdf-toolbar')?.getBoundingClientRect();
    const topBar = shell?.querySelector('.oo-pdf-topbar')?.getBoundingClientRect();
    const free = viewport.getBoundingClientRect();
    const top = Math.max(free.top, topBar?.height ? topBar.bottom : free.top) + 16;
    const bottom = Math.min(free.bottom, toolbar?.height ? toolbar.top : free.bottom) - 16;
    const rect = node.getBoundingClientRect();
    if (rect.top >= top && rect.bottom <= bottom) return false;
    const before = viewport.scrollTop;
    viewport.scrollTop += (rect.top + rect.height / 2) - (top + bottom) / 2;
    viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    return viewport.scrollTop !== before;
  });
  if (moved) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * Closes the left tools/pages sidebar through its own Close button. On a desktop the sidebar sits beside the
 * document and has no dimming backdrop to click; on a phone the same button is inside the sheet. No-op when closed.
 */
export async function closeToolsDrawer(page: Page) {
  const drawer = page.locator('.oo-pdf-drawer.is-open');
  if (!await drawer.count()) return;
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(drawer).toHaveCount(0);
}

/**
 * Selects `target` from the objects stacked at the last click (PDF-A17): opens the stack chip next to the selection
 * (or the stack switcher in Properties) and picks the target's row. False when there is no stack or it is not listed.
 */
export async function pickFromStack(page: Page, target: Locator) {
  const key = await target.getAttribute('data-selection-key');
  const opener = page.locator('.oo-pdf-stack-chip .oo-ui-stack-name, .oo-pdf-mini-toolbar .oo-ui-stack-name, .oo-pdf-inspector .oo-pdf-stack-nav .oo-ui-stack-name')
    .filter({ visible: true }).first();
  if (!key || !await opener.count()) return false;
  await opener.click();
  const row = page.locator(`.oo-ui-stack-list [data-stack-key="${key}"]`);
  if (!await row.count()) { await page.keyboard.press('Escape'); return false; }
  await row.click();
  return true;
}
