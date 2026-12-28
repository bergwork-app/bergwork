// Inventory of the editor's UI surfaces (PDF-T8): every bar, panel, popover, menu and dialog, with a way to open and
// close it in the real editor with a PDF loaded (the system plan fixture, see system-fixtures.mjs). UI lint
// (pdf-ui-lint.spec.ts) walks this list; the gallery (PDF-T9) can reuse it. Each entry names the selector of the
// surface's root(s) once open, so a check can look only at the surface and not at the whole page.
//
// Add an entry when you add a surface. `open` starts from the chrome at rest (see resetChrome in editor.ts) and leaves
// the surface on screen; `close` puts it away the way a user would.
import { expect, Page } from '@playwright/test';
import type { Device } from './editor';
import { pagePoint } from './editor';

export type SurfaceKind = 'bar' | 'popover' | 'menu' | 'panel' | 'dialog' | 'banner';

export interface UiSurface {
  name: string;
  kind: SurfaceKind;
  /** CSS selector of the surface root(s) when open. */
  root: string;
  devices: Device[];
  /** Fixture it needs: the 3-page plan (default), the dense page (progressive inspection banner) or the page with text in an embedded font. */
  fixture?: 'plan' | 'dense' | 'embedded';
  open(page: Page): Promise<void>;
  close(page: Page): Promise<void>;
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) <= 600;
const press = (page: Page, selector: string) => isPhone(page)
  ? page.locator(selector).filter({ visible: true }).first().tap()
  : page.locator(selector).filter({ visible: true }).first().click();

/** The trigger of one of the chrome's popover buttons (a split button's arrow, else the button). */
function popoverTrigger(host: string) {
  return `${host} > .oo-pdf-chrome-button[aria-haspopup]`;
}

async function openPopover(page: Page, host: string) {
  const trigger = page.locator(popoverTrigger(host)).filter({ visible: true }).first();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await (isPhone(page) ? trigger.tap() : trigger.click());
  await expect(page.locator(`${host} .oo-pdf-chrome-popover`).filter({ visible: true }).first()).toBeVisible();
}

async function closePopover(page: Page, host: string) {
  const trigger = page.locator(popoverTrigger(host)).filter({ visible: true }).first();
  if (await trigger.getAttribute('aria-expanded').catch(() => null) === 'true') await page.keyboard.press('Escape');
  if (await trigger.getAttribute('aria-expanded').catch(() => null) === 'true') await trigger.click();
}

async function choosePan(page: Page) {
  await press(page, '.oo-pdf-shell button[aria-label="Pan"]');
}

async function chooseTool(page: Page, group: 'add' | 'markup', label: string) {
  const host = `.oo-pdf-tool-group-${group}`;
  await openPopover(page, host);
  const item = page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: label, exact: true });
  await (isPhone(page) ? item.tap() : item.click());
  await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first()).toBeVisible();
}

async function startEditPdf(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
  if (await main.getAttribute('aria-pressed') !== 'true') await (isPhone(page) ? main.tap() : main.click());
  await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.tool)).toBe('select');
}

/** Selects the stacked shapes on page 1 (three objects at one point) with Edit PDF. */
export async function selectStackedShapes(page: Page) {
  await startEditPdf(page);
  const point = await pagePoint(page, 0, 620, 280);
  if (isPhone(page)) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection)).not.toBeNull();
}

async function openMiniToolbar(page: Page) {
  await selectBuilding(page);
  await expect(page.locator('.oo-pdf-mini-toolbar')).toBeVisible();
  // Between the two taps of a double tap the phone's card lets the finger through to the page (tap-pause.js, 320 ms).
  await expect(page.locator('.oo-pdf-phone-card.is-fresh')).toHaveCount(0);
}

/** Selects the red building (one shape) on page 1 with Edit PDF. */
export async function selectBuilding(page: Page) {
  await startEditPdf(page);
  const point = await pagePoint(page, 0, 410, 250);
  if (isPhone(page)) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection)).not.toBeNull();
}

async function openDrawerTool(page: Page, label: string) {
  const drawer = page.locator('.oo-pdf-drawer');
  if (await drawer.evaluate(node => node.classList.contains('is-open')).catch(() => false)) {
    await drawer.locator('.oo-pdf-rail .oo-pdf-drawer-tool', { hasText: new RegExp(`^${label}$`) }).click();
  } else {
    await openPopover(page, '.oo-pdf-topbar-tools');
    const item = page.locator('.oo-pdf-topbar-tools .oo-pdf-chrome-popover .oo-pdf-chrome-menu-item', { hasText: new RegExp(`^${label}$`) });
    await (isPhone(page) ? item.tap() : item.click());
  }
  await expect(drawer).toHaveClass(/is-open/);
  await drawer.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
}

async function closeDrawer(page: Page) {
  const close = page.locator('.oo-pdf-drawer.is-open .oo-pdf-drawer-head [aria-label="Close"]').filter({ visible: true }).first();
  if (await close.count()) await (isPhone(page) ? close.tap() : close.click());
}

const popoverSurface = (name: string, host: string, devices: Device[] = ['desktop', 'phone'], kind: SurfaceKind = 'popover'): UiSurface => ({
  name, kind, devices, root: `${host} .oo-pdf-chrome-popover`,
  open: page => openPopover(page, host),
  close: page => closePopover(page, host),
});

const toolBarSurface = (group: 'add' | 'markup', label: string, devices: Device[] = ['desktop', 'phone']): UiSurface => ({
  name: `${label} options bar`, kind: 'bar', devices, root: '.oo-pdf-contextbar',
  open: page => chooseTool(page, group, label),
  close: page => choosePan(page),
});

const drawerSurface = (label: string, devices: Device[] = ['desktop', 'phone']): UiSurface => ({
  name: `Document tools › ${label}`, kind: 'panel', devices, root: '.oo-pdf-drawer.is-open',
  open: page => openDrawerTool(page, label),
  close: page => closeDrawer(page),
});

export const UI_SURFACES: UiSurface[] = [
  // The chrome at rest: the two top islands and the bottom island.
  { name: 'Top islands at rest', kind: 'bar', devices: ['desktop', 'phone'], root: '.oo-pdf-topbar, .oo-pdf-toolbar',
    open: async () => {}, close: async () => {} },
  popoverSurface('Edit PDF › Editable objects', '.oo-pdf-tool-group-select', ['desktop']),
  popoverSurface('Insert menu', '.oo-pdf-tool-group-add', ['desktop', 'phone'], 'menu'),
  popoverSurface('Markup menu', '.oo-pdf-tool-group-markup', ['desktop', 'phone'], 'menu'),
  popoverSurface('Guides popover', '.oo-pdf-tool-group-guides', ['desktop']),
  popoverSurface('Save menu', '.oo-pdf-topbar-save', ['desktop'], 'menu'),
  popoverSurface('Document tools menu', '.oo-pdf-topbar-tools', ['desktop', 'phone'], 'menu'),
  { name: 'Zoom popover', kind: 'popover', devices: ['desktop', 'phone'], root: '.oo-pdf-zoom-popover',
    open: page => press(page, '.oo-pdf-zoom-level'), close: page => page.keyboard.press('Escape') },
  { name: 'Document menu', kind: 'menu', devices: ['desktop', 'phone'], root: '.oo-pdf-doc-menu-list',
    open: page => press(page, '.oo-pdf-doc-menu-button'), close: page => page.keyboard.press('Escape') },
  // Tool option bars.
  ...['Text', 'Image', 'Rect', 'Ellipse', 'Arrow', 'Draw', 'Visual signature'].map(label => toolBarSurface('add', label)),
  ...['Highlight', 'Underline', 'Strikethrough', 'Redact', 'Text box', 'Line', 'Shape', 'Stamp', 'Distance', 'Perimeter', 'Area',
    'Calibrate scale'].map(label => toolBarSurface('markup', label)),
  // Calibrate runs in the measure bar's popover (PDF-F12): step 1 (draw a line), step 2 (enter its length).
  { name: 'Calibrate scale dialog', kind: 'dialog', devices: ['desktop', 'phone'], root: '.oo-ui-popover.is-panel',
    open: async page => {
      await chooseTool(page, 'markup', 'Calibrate scale');
      const a = await pagePoint(page, 0, 300, 450);
      const b = await pagePoint(page, 0, 520, 450);
      if (isPhone(page)) { await page.touchscreen.tap(a.x, a.y); await page.touchscreen.tap(b.x, b.y); }
      else { await page.mouse.click(a.x, a.y); await page.mouse.click(b.x, b.y); }
      await expect(page.getByRole('dialog', { name: 'Calibrate scale' }).getByText('Calibrate · step 2 of 2')).toBeVisible();
    },
    close: async page => {
      const cancel = page.getByRole('dialog', { name: 'Calibrate scale' }).getByRole('button', { name: 'Cancel' });
      if (await cancel.isVisible().catch(() => false)) await cancel.click();
      await choosePan(page);
    } },
  // The scale popover of the Distance bar.
  { name: 'Distance scale popover', kind: 'popover', devices: ['desktop', 'phone'], root: '.oo-ui-popover.is-panel',
    open: async page => {
      await chooseTool(page, 'markup', 'Distance');
      const button = page.locator('.oo-pdf-measure-options').locator('.oo-pdf-measure-scale, .oo-ui-status-main').first();
      await (isPhone(page) ? button.tap() : button.click());
      await expect(page.getByRole('dialog', { name: 'Scale' })).toBeVisible();
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  // Left drawer: Pages and every document tool.
  { name: 'Pages panel', kind: 'panel', devices: ['desktop'], root: '.oo-pdf-drawer.is-open',
    open: page => press(page, '.oo-pdf-topbar-pages-control'), close: page => closeDrawer(page) },
  ...['Pages', 'Bookmarks', 'Page numbers', 'Watermark', 'Crop & resize pages', 'Forms', 'Comments', 'Sign', 'OCR', 'Metadata',
    'Optimize', 'Security', 'Compare', 'Batch', 'Guides & rulers']
    .map(label => drawerSurface(label, label === 'Pages' ? ['phone'] : ['desktop', 'phone'])),
  // Two surfaces at once: a tool bar while the left drawer is open (the drawer must not cover the bar).
  { name: 'Distance options bar with the Pages panel', kind: 'bar', devices: ['desktop'], root: '.oo-pdf-contextbar, .oo-pdf-drawer.is-open',
    open: async page => {
      await chooseTool(page, 'markup', 'Distance');
      await press(page, '.oo-pdf-topbar-pages-control');
      const drawer = page.locator('.oo-pdf-drawer');
      await expect(drawer).toHaveClass(/is-open/);
      await drawer.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    },
    close: async page => { await closeDrawer(page); await choosePan(page); } },
  // Right side: Properties and Layers.
  { name: 'Layers panel', kind: 'panel', devices: ['desktop', 'phone'], root: '.oo-pdf-inspector',
    open: async page => {
      await press(page, '[data-pdf-layers-trigger="true"]');
      const layers = page.locator('.oo-pdf-inspector').getByRole('tab', { name: 'Layers', exact: true });
      if (await layers.getAttribute('aria-selected') !== 'true') await layers.click();
    },
    close: page => press(page, '.oo-pdf-inspector [aria-label="Close layers"]') },
  { name: 'Properties with a selection', kind: 'panel', devices: ['desktop', 'phone'], root: '.oo-pdf-inspector',
    open: async page => {
      await selectBuilding(page);
      const trigger = page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first();
      if (await trigger.getAttribute('aria-pressed') !== 'true') await (isPhone(page) ? trigger.tap() : trigger.click());
      await expect(page.locator('.oo-pdf-inspector:not(.is-headless)')).toBeVisible();
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  // Selection chrome on the page.
  { name: 'Mini toolbar with a selection', kind: 'bar', devices: ['desktop', 'phone'], root: '.oo-pdf-mini-toolbar',
    open: openMiniToolbar,
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  { name: 'Context menu on an object', kind: 'menu', devices: ['desktop'], root: '.oo-pdf-context-menu',
    open: async page => {
      await startEditPdf(page);
      const point = await pagePoint(page, 0, 410, 250);
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await expect(page.locator('.oo-pdf-context-menu')).toBeVisible();
      // The selection's mini toolbar follows a moment later; look at what the user then sees.
      await page.waitForTimeout(800);
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  // Phone: a selection on stacked objects shows one card (name, stack ↑ n / m ↓, quick tools) above the bottom island
  // (PDF-F14); nothing else stacks over it.
  { name: 'Phone selection card on stacked objects', kind: 'panel', devices: ['phone'],
    root: '.oo-pdf-phone-card, .oo-pdf-inspector:not(.is-headless), .oo-pdf-mini-toolbar:not(.is-in-card)',
    open: async page => {
      await selectStackedShapes(page);
      await expect(page.locator('.oo-pdf-phone-card')).toBeVisible();
      await page.waitForTimeout(400);
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  { name: 'Phone selection card, stack list open', kind: 'menu', devices: ['phone'],
    root: '.oo-ui-stack-list',
    open: async page => {
      await selectStackedShapes(page);
      await page.locator('.oo-pdf-phone-card .oo-ui-stack-name').tap();
      await expect(page.locator('.oo-ui-stack-list')).toBeVisible();
      await page.waitForTimeout(300);
    },
    close: async page => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await choosePan(page); } },
  // Desktop: the stack chip next to the selection and its list (PDF-A17). The chip belongs to the selection (Escape
  // closes the list; the chip goes with the selection).
  // With the mini toolbar (the shipped default) the stack switcher is part of it; without, it is a chip of its own.
  { name: 'Stack chip', kind: 'bar', devices: ['desktop'], root: '.oo-pdf-stack-chip, .oo-pdf-mini-toolbar:has(.oo-ui-stack)',
    open: async page => {
      await selectStackedShapes(page);
      await expect(page.locator('.oo-pdf-stack-chip, .oo-pdf-mini-toolbar:has(.oo-ui-stack)').first()).toBeVisible();
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  { name: 'Stack chip with its list', kind: 'menu', devices: ['desktop'], root: '.oo-ui-stack-list',
    open: async page => {
      await selectStackedShapes(page);
      await page.locator('.oo-pdf-stack-chip .oo-ui-stack-name, .oo-pdf-mini-toolbar .oo-ui-stack-name').first().click();
      await expect(page.locator('.oo-ui-stack-list')).toBeVisible();
    },
    close: async page => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await choosePan(page); } },
  // A path selected (PDF-T10): its mini toolbar at full opacity, close to it and inside the window (PDF-F24).
  { name: 'Path selected', kind: 'bar', devices: ['desktop'], root: '.oo-pdf-mini-toolbar',
    open: openMiniToolbar,
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  // The mini toolbar of text, in the three ways it is built (PDF-F32: the font size field tore it apart): text that comes with the
  // PDF (legacy route, here in an embedded font), text made with the Text tool (rich route), and a text box.
  { name: 'Mini toolbar, text from the PDF', kind: 'bar', devices: ['desktop', 'phone'], fixture: 'embedded', root: '.oo-pdf-mini-toolbar',
    open: async page => {
      await startEditPdf(page);
      const text = page.locator('.oo-pdf-textbox[data-source-text*="EMBEDDED_FONT_ORIGINAL"]').first();
      await expect(text).toBeVisible({ timeout: 30_000 });
      await (isPhone(page) ? text.tap() : text.click());
      await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()).toBeVisible();
      await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('.oo-ui-preset-button')).toBeVisible();
      await page.waitForTimeout(500);
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  // The same text while it is edited (PDF-F42: the bar changed width and layout between selected and editing). Desktop only: on a phone
  // the card is there or gone depending on the moment (checked three times, three different answers), which no rule can pin.
  { name: 'Editing text, mini toolbar', kind: 'bar', devices: ['desktop'], fixture: 'embedded', root: '.oo-pdf-mini-toolbar',
    open: async page => {
      await startEditPdf(page);
      const text = page.locator('.oo-pdf-textbox[data-source-text*="EMBEDDED_FONT_ORIGINAL"]').first();
      await expect(text).toBeVisible({ timeout: 30_000 });
      if (isPhone(page)) { await text.tap(); await page.waitForTimeout(150); await text.tap(); } else await text.dblclick();
      await expect(page.locator('.oo-pdf-textbox textarea').first()).toBeFocused({ timeout: 15_000 });
      await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(800);
    },
    close: async page => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await choosePan(page); } },
  // Properties of a text from the PDF (Inbox 2026-11-06 4d: B/I/U/S are checkboxes here and buttons in the mini toolbar).
  { name: 'Properties, text from the PDF', kind: 'panel', devices: ['desktop'], fixture: 'embedded', root: '.oo-pdf-inspector',
    open: async page => {
      await startEditPdf(page);
      const text = page.locator('.oo-pdf-textbox[data-source-text*="EMBEDDED_FONT_ORIGINAL"]').first();
      await expect(text).toBeVisible({ timeout: 30_000 });
      await text.click();
      await expect.poll(() => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection)).not.toBeNull();
      const trigger = page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first();
      if (await trigger.getAttribute('aria-pressed') !== 'true') await trigger.click();
      await expect(page.locator('.oo-pdf-inspector:not(.is-headless)')).toBeVisible();
      await page.waitForTimeout(600);
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  { name: 'Mini toolbar, created text', kind: 'bar', devices: ['desktop', 'phone'], root: '.oo-pdf-mini-toolbar',
    open: async page => {
      await chooseTool(page, 'add', 'Text');
      const point = await pagePoint(page, 0, 200, 300);
      if (isPhone(page)) await page.touchscreen.tap(point.x, point.y); else await page.mouse.click(point.x, point.y);
      await page.keyboard.type('Hello created');
      await page.keyboard.press('Escape');
      await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('.oo-ui-preset-button')).toBeVisible();
      await page.waitForTimeout(500);
    },
    close: async page => { await page.keyboard.press('Escape'); await choosePan(page); } },
  { name: 'Command palette', kind: 'dialog', devices: ['desktop'], root: '.oo-pdf-command-palette',
    open: async page => { await page.keyboard.press('Control+Shift+K'); await expect(page.locator('.oo-pdf-command-palette')).toBeVisible(); },
    close: page => page.keyboard.press('Escape') },
  // The banner on pages with more objects than one inspection batch (PDF-F11).
  { name: 'Progressive inspection banner', kind: 'banner', devices: ['desktop', 'phone'], fixture: 'dense',
    root: '.oo-pdf-progressive-inspection',
    open: async page => { await expect(page.locator('.oo-pdf-progressive-inspection')).toBeVisible({ timeout: 60_000 }); },
    close: async () => {} },
];

export function surfacesFor(device: Device, fixture: 'plan' | 'dense' | 'embedded' = 'plan') {
  return UI_SURFACES.filter(surface => surface.devices.includes(device) && (surface.fixture ?? 'plan') === fixture);
}
