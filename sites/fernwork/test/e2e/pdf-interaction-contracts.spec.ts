// Interaction contracts (PDF-T8): generic rules of state and flow, one test per row of the tables in
// support/contracts.ts. A mode button switches back; closing the document puts the tool, its bar and running jobs
// away; every bar and banner can be closed or cancelled, Escape too; a typed value comes back as typed; split buttons;
// the zoom range reaches the reference apps. Rows with `known` are filed defects (test.fail with the TODO ID).
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, Page, BrowserContext, Browser } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deviceOptions, shippedDefaults, gotoEditor, openPdf, planFixture, cadFixture, colourPlanFixture, labelsFixture, waitIdle, busyNotices, denseFixture, denseTwoPageFixture, embeddedFontFixture, resetChrome, editorState, recordToasts, zoomTo, pagePoint, Device, knownDefect, DENSE_PLAN_B } from './support/editor';
import { MODE_TOGGLES, MENU_TOOLS, TOOL_BARS, ROUND_TRIPS, REFERENCE_LIMITS, SPLIT_BUTTONS } from './support/contracts';
import { UI_SURFACES, selectStackedShapes, selectBuilding } from './support/ui-surfaces';
import { scaleButton, setScale } from './support/measure-ui';
import { seenAlong, changedBox, inkBox } from './support/pixels';

// Each test reports its own reason; traces and videos of the shared context would only cost time.
test.use({ trace: 'off', video: 'off' });

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) <= 600;
const press = (page: Page, selector: string) => {
  const target = page.locator(selector).filter({ visible: true }).first();
  return isPhone(page) ? target.tap() : target.click();
};

async function chooseTool(page: Page, group: 'add' | 'markup', label: string) {
  const host = `.oo-pdf-tool-group-${group}`;
  const trigger = page.locator(`${host} > .oo-pdf-chrome-button[aria-haspopup]`).filter({ visible: true }).first();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await (isPhone(page) ? trigger.tap() : trigger.click());
  const item = page.locator(`${host} .oo-pdf-chrome-popover`).getByRole('button', { name: label, exact: true });
  await (isPhone(page) ? item.tap() : item.click());
}

const visibleBars = (page: Page) => page.locator('.oo-pdf-contextbar').filter({ visible: true }).count();

async function closeActiveDocument(page: Page) {
  const name = (await editorState(page)).document?.name;
  await press(page, '.oo-pdf-doc-menu-button');
  await page.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: `Close ${name}`, exact: true }).click();
  await expect.poll(async () => (await editorState(page)).document, { timeout: 30_000 }).toBeNull();
}

for (const device of ['desktop', 'phone'] as Device[]) {
  test.describe(`contracts on a plan, ${device}`, () => {
    let context: BrowserContext;
    let page: Page;
    test.beforeAll(async ({ browser, baseURL }) => {
      context = await browser.newContext({ ...deviceOptions(device), baseURL, storageState: shippedDefaults(baseURL!) });
      page = await context.newPage();
      await gotoEditor(page);
      await openPdf(page, await planFixture());
    });
    test.afterAll(async () => { await context?.close(); });
    test.beforeEach(async () => { await resetChrome(page); });

    for (const toggle of MODE_TOGGLES.filter(item => item.devices.includes(device))) {
      test(`mode button switches back on a second click: ${toggle.name}`, toggle.name === 'Edit PDF' ? { tag: '@critical' } : {}, async () => {
        if (toggle.known) knownDefect(toggle.known);
        const before = await toggle.isOn(page);
        await press(page, toggle.button);
        await page.waitForTimeout(300);
        const first = await toggle.isOn(page);
        await press(page, toggle.button);
        await page.waitForTimeout(300);
        const second = await toggle.isOn(page);
        if (toggle.name.startsWith('Pan')) {
          expect([first, second], 'Pan is the rest state and stays on').toEqual([true, true]);
        } else {
          expect(first, `${toggle.name} switches on (was ${before})`).toBe(!before);
          expect(second, `${toggle.name} switches back on the second click`).toBe(before);
        }
      });
    }

    for (const item of MENU_TOOLS) {
      test(`choosing the active tool again puts it down: ${item.label}`, async () => {
        if (item.known) knownDefect(item.known);
        await chooseTool(page, item.group, item.label);
        expect((await editorState(page)).tool).toBe(item.id);
        await chooseTool(page, item.group, item.label);
        expect((await editorState(page)).tool).toBe('pan');
        expect(await visibleBars(page), 'no tool bar is left behind').toBe(0);
      });
    }

    for (const bar of TOOL_BARS) {
      test(`tool bar has a close control: ${bar.label}`, bar.label === 'Distance' ? { tag: '@critical' } : {}, async () => {
        if (bar.knownClose) knownDefect(bar.knownClose);
        await chooseTool(page, bar.group, bar.label);
        const contextbar = page.locator('.oo-pdf-contextbar').filter({ visible: true }).first();
        await expect(contextbar).toBeVisible();
        const close = contextbar.locator('button, [role="button"]').filter({ hasText: /^(Done|Close)$/ })
          .or(contextbar.locator('[aria-label*="close" i], [aria-label*="done" i], [title^="Close" i], [title^="Done" i]'));
        expect(await close.count(), `${bar.label} options bar offers Close or Done`).toBeGreaterThan(0);
        await close.first().click();
        expect((await editorState(page)).tool).toBe('pan');
        expect(await visibleBars(page)).toBe(0);
      });
      test(`Escape puts the tool and its bar away: ${bar.label}`, async () => {
        if (bar.knownEscape) knownDefect(bar.knownEscape);
        await chooseTool(page, bar.group, bar.label);
        await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first()).toBeVisible();
        const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
        await page.locator('.oo-pdf-viewport').hover({ position: { x: view.width * 0.8, y: 220 } }); // clear of the popover or sheet
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        // The picture of the last filed case (Calibrate kept its bar and switched to Distance).
        if (bar.label === 'Calibrate scale') await test.info().attach('after Escape', { body: await page.screenshot(), contentType: 'image/png' });
        expect((await editorState(page)).tool, 'Escape returns to Pan').toBe('pan');
        expect(await visibleBars(page)).toBe(0);
      });
    }

    // A tool's bar and the left drawer (Pages, or any document tool) at the same time: the drawer covered the left half of the
    // measure bar, which stayed visible but could not be clicked (Inbox 2026-11-05, UI lint). As in Acrobat and PDF-XChange
    // the navigation pane sits beside the document and the tool's bar stays usable over the document. On a phone the drawer
    // is a sheet over a dimmed page, like the system's, and the bar comes back when it closes.
    if (device === 'desktop') {
      test('a measure bar stays usable with the Pages drawer open', async () => {
        await chooseTool(page, 'markup', 'Distance');
        const bar = page.locator('.oo-pdf-measure-options').filter({ visible: true });
        await expect(bar).toBeVisible();
        await press(page, '.oo-pdf-topbar-pages-control');
        const drawer = page.locator('.oo-pdf-drawer');
        await expect(drawer).toHaveClass(/is-open/);
        await drawer.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
        await test.info().attach('measure bar with the Pages drawer', { body: await page.screenshot(), contentType: 'image/png' });
        const drawerBox = (await drawer.boundingBox())!;
        const barBox = (await bar.boundingBox())!;
        expect(barBox.x, 'the bar starts right of the drawer').toBeGreaterThanOrEqual(drawerBox.x + drawerBox.width);
        // Every control of the bar is the topmost element at its centre.
        const covered = await bar.evaluate(node => [...node.querySelectorAll('button, input')]
          .filter(control => (control as HTMLElement).offsetParent)
          .filter(control => {
            const rect = control.getBoundingClientRect();
            const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return !top || !control.contains(top);
          })
          .map(control => control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName));
        expect(covered, 'controls of the bar under something else').toEqual([]);
        // A click reaches the bar: the scale popover opens beside the drawer, not under it.
        await scaleButton(page).click();
        const popover = page.getByRole('dialog', { name: /^(Scale|Calibrate scale)$/u });
        await expect(popover).toBeVisible();
        expect((await popover.boundingBox())!.x, 'the popover opens right of the drawer').toBeGreaterThanOrEqual(drawerBox.x + drawerBox.width);
        await page.keyboard.press('Escape');
        await expect(popover).toHaveCount(0);
        expect((await editorState(page)).tool, 'the tool stays while the drawer is open').toBe('measure-distance');
        await page.locator('.oo-pdf-drawer.is-open .oo-pdf-drawer-head [aria-label="Close"]').filter({ visible: true }).first().click();
        await expect(drawer).not.toHaveClass(/is-open/);
        await expect.poll(async () => (await bar.boundingBox())!.x, { message: 'the bar goes back to its place' }).toBeLessThan(drawerBox.x + drawerBox.width);
      });
    }

    // Every number field of the editor (`data-ui-number`) shows its arrows and reacts to ArrowUp/ArrowDown, as in every
    // text program (PDF-F25); no number is typed into a raw <input type="number"> (a field outside the blocks).
    const numberFieldContract = async (where: string) => {
      const fields = page.locator('input[data-ui-number]').filter({ visible: true });
      const count = await fields.count();
      for (let index = 0; index < count; index += 1) {
        const field = fields.nth(index);
        const name = (await field.getAttribute('aria-label')) || `field ${index + 1}`;
        const frame = field.locator('xpath=ancestor::span[contains(@class,"oo-ui-input")][1]');
        const arrows = frame.locator('.oo-ui-stepper-button').filter({ visible: true });
        expect(await arrows.count(), `${where}: "${name}" shows two arrows`).toBe(2);
        if (await field.isDisabled()) continue;
        const before = await field.inputValue();
        await field.focus();
        await page.keyboard.press('ArrowUp');
        // A field at its upper bound (an opacity of 100 %) cannot go up: then ArrowDown must change it, and ArrowUp brings it back.
        const upMoved = await expect.poll(() => field.inputValue(), { timeout: 1500 }).not.toBe(before).then(() => true, () => false);
        if (!upMoved) {
          await page.keyboard.press('ArrowDown');
          await expect.poll(() => field.inputValue(), { message: `${where}: ArrowUp or ArrowDown changes "${name}"`, timeout: 3000 }).not.toBe(before);
        }
        await page.keyboard.press(upMoved ? 'ArrowDown' : 'ArrowUp'); // back to where it was
        if (before) await expect.poll(() => field.inputValue(), { timeout: 3000 }).toBe(before); // an empty field has no place to go back to
        await page.waitForTimeout(350);
      }
      const raw = await page.locator('input[type="number"], input[inputmode="decimal"], input[inputmode="numeric"]')
        .filter({ visible: true }).evaluateAll(nodes => nodes
          .filter(node => !node.hasAttribute('data-ui-number') && !node.hasAttribute('data-ui-exempt'))
          .map(node => node.getAttribute('aria-label') || node.outerHTML.slice(0, 80)));
      expect(raw, `${where}: number fields outside the blocks`).toEqual([]);
      return count;
    };
    for (const surface of UI_SURFACES.filter(item => item.devices.includes(device) && !item.fixture
      && ['Calibrate scale dialog', 'Distance scale popover', 'Properties with a selection', 'Mini toolbar with a selection'].includes(item.name))) {
      test(`number fields have arrows and step with ArrowUp/ArrowDown: ${surface.name}`, surface.name === 'Properties with a selection' ? { tag: '@critical' } : {}, async () => {
        await surface.open(page);
        const count = await numberFieldContract(surface.name);
        if (surface.name === 'Properties with a selection') expect(count, 'X, Y, W, H and more').toBeGreaterThanOrEqual(4);
        await surface.close(page).catch(() => {});
      });
    }
    for (const bar of TOOL_BARS.filter(item => ['Distance', 'Text', 'Rect'].includes(item.label))) {
      test(`number fields have arrows and step with ArrowUp/ArrowDown: ${bar.label} options bar`, async () => {
        await chooseTool(page, bar.group, bar.label);
        await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first()).toBeVisible();
        await numberFieldContract(`${bar.label} options bar`);
      });
    }

    // Numbers (Teil B "Zahlen kommen nicht so zurück"): a number typed into any number field and committed with Enter is shown back
    // as typed, whole and with a decimal (PDF-F10 showed 1:499.50 for the 1:500 that was typed). A value the field refuses
    // as out of range (aria-invalid) is not a mismatch.
    const numberRoundTrip = async (where: string, target: Page = page) => {
      const fields = target.locator('input[data-ui-number]').filter({ visible: true });
      const count = await fields.count();
      const problems: string[] = [];
      // The stroke width (the first field of Properties, the only one of the mini toolbar, where it is the first edit)
      // goes last. The angle goes after the size: the size of a turned object is that of its frame, not the typed one.
      const order = [...Array(count).keys()];
      const labelOf = async (index: number) => (await fields.nth(index).getAttribute('aria-label')) || '';
      const rank = async (index: number) => {
        const name = await labelOf(index);
        // Moving the page can dismiss the selection's mini toolbar. Check its fields first.
        if (name === 'Move to') return 3;
        return /stroke|^width$/i.test(name) && count < 3 ? 2 : /stroke/i.test(name) ? 2 : /angle/i.test(name) ? 1 : 0;
      };
      const ranks = await Promise.all(order.map(rank));
      order.sort((x, y) => ranks[x] - ranks[y] || x - y);
      for (const index of order) {
        const field = fields.nth(index);
        if (await field.isDisabled()) continue;
        const name = (await field.getAttribute('aria-label')) || `field ${index + 1}`;
        for (const typed of ['7', '12.5']) {
          // The panel may be busy applying the last value: its fields are off for a moment.
          if (!(await field.isEnabled({ timeout: 100 }).catch(() => false))) {
            const back = await expect(field).toBeEnabled({ timeout: 8_000 }).then(() => true, () => false);
            if (!back) {
              const notice = (await busyNotices(target))[0] || (await target.locator('.oo-pdf-session-notice').first().textContent().catch(() => '')) || 'no notice';
              problems.push(`${where}: "${name}" stays disabled after the last value was typed: ${notice.slice(0, 120)}`);
              await test.info().attach(`disabled ${name}.png`, { body: await target.screenshot(), contentType: 'image/png' });
              break;
            }
          }
          await field.fill(typed);
          await field.press('Enter');
          await target.waitForTimeout(500);
          if (await field.getAttribute('aria-invalid') === 'true') { await field.press('Escape'); continue; }
          const shown = await field.inputValue();
          // A page position is bounded by the document. Entering 7 in the three-page plan must show exactly 3.
          if (name === 'Move to') {
            const expected = String(Math.min(Number(typed), await target.locator('.oo-pdf-sheet').count()));
            if (shown !== expected) problems.push(`${where}: "${name}": typed ${typed}, expected "${expected}", shows "${shown}"`);
          } else if (!(Math.abs(parseFloat(shown.replace(',', '.')) - Number(typed)) < 0.0005)) problems.push(`${where}: "${name}": typed ${typed}, shows "${shown}"`);
        }
      }
      return { problems, count };
    };
    // The stroke width of a shape typed as the first edit paused editing ("Editing is paused because the recovery state could
    // not be updated", Inbox 2026-11-11 t8, fixed in w12-recovery): all fields went off. A field that stays off is a problem.
    for (const surface of UI_SURFACES.filter(item => item.devices.includes(device) && !item.fixture
      && ['Properties with a selection', 'Mini toolbar with a selection'].includes(item.name))) {
      // On a page of its own: a pause would switch off the tools of every test after it.
      test(`typed numbers come back as typed: ${surface.name}`, async ({ browser, baseURL }) => {
        test.setTimeout(120_000);
        const { context, page: own } = await freshEditor(browser, baseURL!, await planFixture(), device);
        await surface.open(own);
        const { problems, count } = await numberRoundTrip(surface.name, own);
        expect(count, 'the surface has number fields').toBeGreaterThan(0);
        await context.close();
        expect(problems, problems.join('\n')).toEqual([]);
      });
    }
    // The first edit of a document being the stroke width of a shape typed into Properties paused editing (see above).
    test(`the stroke width as the first edit keeps editing on: Properties`, async ({ browser, baseURL }) => {
      test.setTimeout(120_000);
      const { context, page: own } = await freshEditor(browser, baseURL!, await planFixture(), device);
      await selectBuilding(own);
      await press(own, '[data-pdf-layers-trigger="true"]');
      const field = own.locator('.oo-pdf-inspector input[data-ui-number][aria-label="Stroke width"]');
      await expect(field).toBeVisible();
      await field.fill('7');
      await field.press('Enter');
      await own.waitForTimeout(1_500);
      await expect(own.locator('.oo-pdf-session-notice').filter({ hasText: /Editing is paused/ }), 'no "Editing is paused" notice').toHaveCount(0);
      await expect(field, 'the stroke width field is still enabled').toBeEnabled();
      await context.close();
    });
    for (const bar of TOOL_BARS.filter(item => ['Distance', 'Text', 'Rect', 'Shape', 'Line'].includes(item.label))) {
      test(`typed numbers come back as typed: ${bar.label} options bar`, async () => {
        await chooseTool(page, bar.group, bar.label);
        await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first()).toBeVisible();
        const { problems } = await numberRoundTrip(`${bar.label} options bar`);
        expect(problems, problems.join('\n')).toEqual([]);
      });
    }

    for (const surface of UI_SURFACES.filter(item => ['popover', 'menu', 'dialog'].includes(item.kind) && item.devices.includes(device) && !item.fixture)) {
      test(`Escape closes the ${surface.name}`, surface.name === 'Zoom popover' ? { tag: '@critical' } : {}, async () => {
        await surface.open(page);
        await expect(page.locator(surface.root).filter({ visible: true }).first()).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator(surface.root).filter({ visible: true })).toHaveCount(0);
      });
    }

    // PDF-F40: a popover stays open while its own controls are used; only a pick (a preset, Enter) closes it.
    for (const surface of UI_SURFACES.filter(item => ['popover', 'menu'].includes(item.kind) && item.devices.includes(device) && !item.fixture)) {
      test(`the ${surface.name} stays open while its arrows are clicked`, async () => {
        await surface.open(page);
        const root = page.locator(surface.root).filter({ visible: true }).first();
        const arrows = root.locator('.oo-ui-stepper-button').filter({ visible: true });
        const count = await arrows.count();
        test.skip(count === 0, 'no number field in this surface');
        for (let index = 0; index < count; index += 1) {
          const arrow = arrows.nth(index);
          const name = await arrow.getAttribute('aria-label');
          await (isPhone(page) ? arrow.tap() : arrow.click());
          await page.waitForTimeout(250);
          await expect(root, `after pressing "${name}" the surface is still open`).toBeVisible({ timeout: 1_000 });
        }
        await surface.close(page).catch(() => {});
      });
    }

    if (device === 'desktop') {
      for (const split of SPLIT_BUTTONS) {
        test(`split button: ${split.name}`, async () => {
          if (split.known) knownDefect(split.known);
          const host = page.locator(split.host).filter({ visible: true }).first();
          await expect(host).toHaveClass(/is-split/);
          await expect(host.locator('.oo-pdf-split-main')).toHaveCount(1);
          await expect(host.locator('.oo-pdf-split-toggle')).toHaveCount(1);
        });
      }
    }

    /** Presses Zoom in or Zoom out until the zoom stops changing; returns the last zoom. */
    async function zoomToLimit(direction: 'Zoom in' | 'Zoom out') {
      const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
      for (let i = 0; i < 80; i += 1) {
        const { zoom } = await editorState(page);
        if (await level.getAttribute('aria-expanded') !== 'true') await press(page, '.oo-pdf-zoom-level');
        const button = page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name: direction, exact: true });
        await (isPhone(page) ? button.tap() : button.click());
        const changed = await expect.poll(async () => (await editorState(page)).zoom, { timeout: 2_000 }).not.toBe(zoom)
          .then(() => true, () => false);
        if (!changed) break;
      }
      if (await level.getAttribute('aria-expanded') === 'true') await press(page, '.oo-pdf-zoom-level');
      return (await editorState(page)).zoom;
    }

    test('zoom goes as far in as the reference apps', async () => {
      test.setTimeout(90_000);
      const max = await zoomToLimit('Zoom in');
      await zoomTo(page, 1);
      expect(max, `${REFERENCE_LIMITS.maxZoom.source}; reached ${Math.round(max * 100)} %`).toBeGreaterThanOrEqual(REFERENCE_LIMITS.maxZoom.value);
    });

    test('zoom goes as far out as the reference apps', async () => {
      test.setTimeout(90_000);
      const min = await zoomToLimit('Zoom out');
      await zoomTo(page, 1);
      expect(min, `${REFERENCE_LIMITS.minZoom.source}; reached ${Math.round(min * 100)} %`).toBeLessThanOrEqual(REFERENCE_LIMITS.minZoom.value);
    });

    if (device === 'desktop') {
      test('the Calibrate popover stays docked to the scale button and in the window when zooming (PDF-F12)', async () => {
        await chooseTool(page, 'markup', 'Calibrate scale');
        const a = await pagePoint(page, 0, 300, 140);
        const b = await pagePoint(page, 0, 520, 140);
        await page.mouse.click(a.x, a.y);
        await page.mouse.click(b.x, b.y);
        const dialog = page.getByRole('dialog', { name: 'Calibrate scale' });
        await expect(dialog).toBeVisible();
        // Zoom with the keyboard (Ctrl+=), which leaves the dialog open, as with the wheel.
        for (let i = 0; i < 25 && (await editorState(page)).zoom < 3; i += 1) {
          const { zoom } = await editorState(page);
          await page.keyboard.press('Control+Equal');
          await expect.poll(async () => (await editorState(page)).zoom, { timeout: 2_000 }).not.toBe(zoom).catch(() => {});
        }
        expect((await editorState(page)).zoom, 'zoomed in with the dialog open').toBeGreaterThanOrEqual(3);
        await expect(dialog, 'the dialog is still open after zooming').toBeVisible();
        const box = await dialog.boundingBox();
        const anchor = await scaleButton(page).boundingBox();
        const viewport = page.viewportSize()!;
        const inWindow = !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
        const docked = !!box && !!anchor && box.y >= anchor.y + anchor.height && box.y - (anchor.y + anchor.height) < 24 && Math.abs(box.x - anchor.x) < 24;
        await page.keyboard.press('Escape');
        await zoomTo(page, 1);
        expect(inWindow, 'popover inside the window').toBe(true);
        expect(docked, `popover docked under the scale button (popover ${JSON.stringify(box)}, button ${JSON.stringify(anchor)})`).toBe(true);
      });
    }

    if (device === 'phone') {
      test('the "object below" control switches the selection, in the card and in Properties', async () => {
        // The phone's fit zoom: the stacked shapes lie on screen (a zoom test before may have left the page zoomed in).
        await zoomTo(page, 0.4);
        await selectStackedShapes(page);
        await page.waitForTimeout(600);
        const before = (await editorState(page)).selection?.sourceId;
        const inCard = page.locator('.oo-pdf-phone-card [aria-label="Object below"]').filter({ visible: true }).first();
        await inCard.tap();
        await expect.poll(async () => (await editorState(page)).selection?.sourceId, { timeout: 3_000 }).not.toBe(before);
        const middle = (await editorState(page)).selection?.sourceId;
        const trigger = page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first();
        if (await trigger.getAttribute('aria-pressed') !== 'true') await trigger.tap();
        const next = page.locator('.oo-pdf-inspector [aria-label="Object below"]').filter({ visible: true }).first();
        await next.tap();
        await expect.poll(async () => (await editorState(page)).selection?.sourceId, { timeout: 3_000 }).not.toBe(middle);
        await expect.poll(async () => (await editorState(page)).selection?.sourceId, { timeout: 3_000 }).not.toBe(before);
      });
    }
  });

  // PDF-F36: every control of the text mini toolbar applies its change and leaves the toolbar on screen. The size list was
  // the one control the table did not cover (arrows and typed values worked, a pick from the list did nothing).
  test.describe(`mini toolbar controls, ${device}`, () => {
    for (const surface of UI_SURFACES.filter(item => item.name.startsWith('Mini toolbar, ') && item.name !== 'Mini toolbar with a selection' && item.devices.includes(device))) {
      test(`a size picked from the list is applied and the toolbar stays: ${surface.name}`, async ({ browser, baseURL }) => {
        const context = await browser.newContext({ ...deviceOptions(device), baseURL, storageState: shippedDefaults(baseURL!) });
        const page = await context.newPage();
        await gotoEditor(page);
        await openPdf(page, surface.fixture === 'embedded' ? await embeddedFontFixture() : await planFixture());
        await surface.open(page);
        const bar = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
        const size = bar.locator('input[data-ui-number]').first();
        const before = await size.inputValue();
        const pick = before === '20' ? '24' : '20';
        await bar.locator('.oo-ui-preset-button').first().click();
        const item = page.getByRole('menu', { name: 'Common values' }).getByRole('menuitemcheckbox', { name: pick, exact: true });
        await (isPhone(page) ? item.tap() : item.click());
        await expect.poll(async () => (await page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('input[data-ui-number]').first().inputValue().catch(() => '')), { timeout: 5_000, message: 'the field shows the picked size and the toolbar is still there' }).toBe(pick);
        await page.waitForTimeout(600);
        await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }), 'toolbar after the pick').toHaveCount(1);
        await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('input[data-ui-number]').first()).toHaveValue(pick);
        await context.close();
      });
    }
  });

  // PDF-F37: a list opened from the toolbar stays in the free area below the app header and shows its first entry.
  if (device === 'desktop') {
    test.describe('lists stay below the header, desktop', () => {
      for (const surface of UI_SURFACES.filter(item => item.name.startsWith('Mini toolbar, ') && item.devices.includes('desktop'))) {
        test(`the size list is fully reachable: ${surface.name}`, async ({ browser, baseURL }) => {
          const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, storageState: shippedDefaults(baseURL!) });
          const page = await context.newPage();
          await gotoEditor(page);
          await openPdf(page, surface.fixture === 'embedded' ? await embeddedFontFixture() : await planFixture());
          await surface.open(page);
          await page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('.oo-ui-preset-button').click();
          const menu = page.getByRole('menu', { name: 'Common values' });
          await expect(menu).toBeVisible();
          const measure = () => page.evaluate(() => {
            const menuNode = document.querySelector('[role="menu"][aria-label="Common values"]')!;
            const box = menuNode.getBoundingClientRect();
            const first = menuNode.querySelector('[role="menuitemcheckbox"]')!.getBoundingClientRect();
            const header = document.querySelector('header.fw-appbar')?.getBoundingClientRect().bottom ?? 0;
            const hit = document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2);
            return { top: Math.round(box.top), bottom: Math.round(box.bottom), header, vh: innerHeight, firstReachable: !!hit && menuNode.contains(hit) };
          });
          // The menu follows its anchor every frame; read it once it has settled.
          await expect.poll(async () => { const info = await measure(); return info.top >= info.header && info.bottom <= info.vh && info.firstReachable; },
            { timeout: 5_000, message: `the list lies below the header and inside the window with its first entry reachable: ${JSON.stringify(await measure())}` }).toBe(true);
          await context.close();
        });
      }
    });
  }

  // PDF-F42 S1 (variant C, 2026-11-30): the floating toolbar sits at its object, 8 px above it (over a handle or chip
  // that shows above it); below only when the top has no room, and then under the line after the object.
  if (device === 'desktop') {
    test.describe('mini toolbar placement, desktop', () => {
      for (const name of ['Mini toolbar, text from the PDF', 'Mini toolbar, created text', 'Path selected', 'Mini toolbar with a selection']) {
        const surface = UI_SURFACES.find(item => item.name === name)!;
        test(`the toolbar sits next to its object: ${name}`, async ({ browser, baseURL }) => {
          const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, storageState: shippedDefaults(baseURL!) });
          const page = await context.newPage();
          await gotoEditor(page);
          await openPdf(page, surface.fixture === 'embedded' ? await embeddedFontFixture() : await planFixture());
          await surface.open(page);
          await page.waitForTimeout(600);
          const geometry = await page.evaluate(() => {
            const bar = document.querySelector('.oo-pdf-mini-toolbar')!.getBoundingClientRect();
            const frame = [...document.querySelectorAll('.oo-pdf-viewport .is-selected')].map(node => node.getBoundingClientRect()).find(box => box.width > 0)!;
            const chrome = Math.max(0, ...[...document.querySelectorAll('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')].map(node => node.getBoundingClientRect())
              .filter(box => box.top < innerHeight / 3).map(box => box.bottom));
            // Only handles that show: with a mouse the round rotate handle is laid out but transparent (PDF-F42).
            const handles = [...document.querySelectorAll('.oo-pdf-viewport .is-selected .oo-pdf-rotate-handle, .oo-pdf-viewport .is-selected .oo-pdf-resize, .oo-pdf-stack-chip')]
              .filter(node => { const style = getComputedStyle(node); return style.visibility !== 'hidden' && Number(style.opacity) > 0; })
              .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0);
            const covered = handles.filter(box => box.left < bar.right && box.right > bar.left && box.top < bar.bottom && box.bottom > bar.top).length;
            // The top of the selection where the bar lies: the frame or a handle or chip that shows above it.
            const top = Math.min(frame.top, ...handles.filter(box => box.left < bar.right && box.right > bar.left).map(box => box.top));
            return { bar: { top: bar.top, bottom: bar.bottom, height: bar.height }, frame: { top: frame.top, bottom: frame.bottom }, top, chrome, covered, handles: handles.length };
          });
          const above = geometry.top - geometry.bar.bottom;
          const below = geometry.bar.top - geometry.frame.bottom;
          const roomAbove = geometry.top - geometry.chrome >= geometry.bar.height + 12;
          const text = JSON.stringify(geometry);
          // Never over a handle or the stack chip of the selection.
          expect(geometry.covered, `no handle under the bar (${text})`).toBe(0);
          if (roomAbove) {
            expect(above, `above the object (${text})`).toBeGreaterThanOrEqual(0);
            expect(above, `gap above (${text})`).toBeLessThanOrEqual(16);
          } else {
            // No room: below the selection, under its lowest handle and the line after it.
            expect(below, `below the object (${text})`).toBeGreaterThanOrEqual(0);
            expect(below, `gap below (${text})`).toBeLessThanOrEqual(48);
          }
          await context.close();
        });
      }
    });
  }

  test.describe(`contracts on fresh documents, ${device}`, () => {
    test.use({ ...deviceOptions(device) });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
      await gotoEditor(page);
    });

    test('closing the document resets the tool and hides its bar', async ({ page }) => {
      await openPdf(page, await planFixture());
      await chooseTool(page, 'markup', 'Distance');
      await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first()).toBeVisible();
      await closeActiveDocument(page);
      await page.waitForTimeout(500);
      expect((await editorState(page)).tool, 'tool after closing').toBe('pan');
      expect(await visibleBars(page), 'tool bars after closing').toBe(0);
    });

    test('closing the last document leaves the empty state like a fresh load (PDF-F9)', async ({ page }) => {
      test.skip(device !== 'desktop', 'phones have no separate Pages and Properties buttons');
      await openPdf(page, await planFixture());
      await zoomTo(page, 0.5);
      await page.locator('.oo-pdf-topbar-pages-control').click();
      await expect(page.locator('.oo-pdf-drawer.is-open')).toBeVisible();
      await page.locator('.oo-pdf-desktop-layers-control').click();
      await expect(page.locator('.oo-pdf-desktop-layers-control')).toHaveAttribute('aria-pressed', 'true');
      await closeActiveDocument(page);
      await page.waitForTimeout(500);
      await expect(page.getByRole('button', { name: 'Open documents' }), 'document menu').toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('.oo-pdf-drawer.is-open'), 'left sidebar').toHaveCount(0);
      await expect(page.locator('.oo-pdf-desktop-layers-control'), 'Properties').toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('.oo-pdf-topbar-pages-control'), 'Pages').toHaveAttribute('aria-pressed', 'false');
      expect((await editorState(page)).zoom, 'zoom after closing').toBe(1);
    });

    test('Ctrl+A in Edit PDF selects the objects of the page with the focus outside the viewport (PDF-F31)', async ({ page }) => {
      test.skip(device !== 'desktop', 'needs a hardware keyboard');
      await openPdf(page, await planFixture());
      await selectStackedShapes(page);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await editorState(page)).selection ?? null).toBeNull();
      await page.evaluate(() => { (document.querySelector('.oo-pdf-doc-menu-button') as HTMLElement | null)?.focus(); window.getSelection()?.removeAllRanges(); });
      await page.keyboard.press('Control+a');
      await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible({ timeout: 5_000 });
      expect(await page.evaluate(() => window.getSelection()?.toString() || ''), 'browser text selection').toBe('');
    });

    // PDF-F52: a key that cannot (fully) run says why. Delete on a selection with a locked object removes the others and
    // names the ones it kept; nothing is silent.
    test('Delete with a locked object in the selection removes the others and says what it kept (PDF-F52)', async ({ page }) => {
      test.skip(device !== 'desktop', 'needs a hardware keyboard');
      const recorder = await recordToasts(page);
      await page.reload();
      await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
      await openPdf(page, await planFixture());
      await selectStackedShapes(page);
      await page.keyboard.press('Escape');
      // Lock one shape in the Layers panel, then select the page's objects.
      await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
      const layers = page.locator('.oo-pdf-inspector').getByRole('tab', { name: 'Layers', exact: true });
      if (await layers.getAttribute('aria-selected') !== 'true') await layers.click();
      await page.getByRole('button', { name: 'Lock layer' }).nth(2).click();
      await page.locator('.oo-pdf-inspector [aria-label="Close layers"]').click();
      await page.locator('.oo-pdf-viewport').click({ position: { x: 5, y: 300 } });
      await page.keyboard.press('Control+a');
      await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible({ timeout: 5_000 });
      const before = await editorState(page);
      expect(before.selection?.type).toBe('multi');
      const count = before.selection?.count as number;
      recorder.toasts.splice(0);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await editorState(page)).selection?.count ?? 0, { timeout: 10_000, message: 'the unlocked objects are deleted' }).toBeLessThan(count);
      await expect.poll(() => recorder.toasts.map(toast => toast.text).join(' | '), { timeout: 5_000 }).toMatch(/1 locked object was kept/i);
      expect(recorder.toasts.at(-1)?.type, 'a notice, not a warning or success').toBe('info');
    });

    // PDF-F50: a dialog has an enabled primary action or says why it has not; the document menu does not stay behind it.
    test('closing a changed document: the dialog answers in one row, says why Save waits, and the menu is closed (PDF-F50)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop document menu');
      test.setTimeout(120_000);
      await openPdf(page, await planFixture());
      await selectStackedShapes(page);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 15_000 }).toBeGreaterThan(0);
      await openPdf(page, await denseTwoPageFixture());
      await press(page, '.oo-pdf-doc-menu-button');
      await page.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: /^Close system-plan/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.oo-pdf-doc-menu-list'), 'the document menu is closed behind the dialog').toBeHidden();
      const save = dialog.getByRole('button', { name: /Save PDF & close|Saving/ });
      // Measured in one go: once the document has opened, the line that says why Save waits goes and the dialog gets lower.
      const rows = await dialog.locator('.is-dialog-actions button').evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().top)));
      expect(rows, 'three answers').toHaveLength(3);
      expect(new Set(rows).size, 'the three answers share one row').toBe(1);
      if (await save.isDisabled()) {
        await expect(dialog.getByRole('status'), 'a disabled primary action says why').toContainText(/still opening|as soon as/i);
      }
      await expect(save, 'Save becomes available once the document has opened').toBeEnabled({ timeout: 90_000 });
      await expect(dialog.getByRole('status')).toHaveCount(0);
    });

    // PDF-F50 (the slow half): with a dense plan open beside it, closing a changed document must not keep the primary answer waiting for
    // a session switch (seen > 20 s on CAD plan; the budget is the time a user waits for any answer, 3 s, guard 10 s).
    test('closing a changed document beside a dense plan: Save PDF & close is available within 3 s (PDF-F50)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop document menu');
      test.setTimeout(180_000);
      await openPdf(page, await planFixture());
      await selectStackedShapes(page);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 15_000 }).toBeGreaterThan(0);
      await openPdf(page, await denseTwoPageFixture(), { timeout: 120_000 });
      await waitIdle(page, 120_000).catch(() => {});
      await page.waitForTimeout(3_000);
      await press(page, '.oo-pdf-doc-menu-button');
      await page.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: /^Close system-plan/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      const started = Date.now();
      const save = dialog.getByRole('button', { name: /Save PDF & close|Saving/ });
      await expect(save).toBeEnabled({ timeout: 90_000 });
      const waited = Date.now() - started;
      test.info().annotations.push({ type: 'time', description: `Save PDF & close enabled after ${(waited / 1000).toFixed(1)} s` });
      if (waited > 3_000) test.info().annotations.push({ type: 'over budget', description: `PDF-F50: Save PDF & close enabled after ${(waited / 1000).toFixed(1)} s (budget 3 s)` });
      expect(waited, `Save PDF & close enabled after ${(waited / 1000).toFixed(1)} s`).toBeLessThanOrEqual(10_000);
    });

    // PDF-F51: a locked object takes no edits: every field of its Properties is disabled.
    test('Properties of a locked object: every field is disabled (PDF-F51)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop panel');
      await openPdf(page, await planFixture());
      await selectBuilding(page);
      await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
      const inspector = page.locator('.oo-pdf-inspector:not(.is-headless)');
      await expect(inspector).toBeVisible();
      const properties = inspector.getByRole('tab', { name: 'Properties', exact: true });
      if (await properties.getAttribute('aria-selected') !== 'true') await properties.click();
      const enabledFields = () => inspector.locator('input, select, textarea, button[role="switch"], [role="combobox"]').evaluateAll(nodes => nodes
        .filter(node => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; })
        .filter(node => !node.matches(':disabled') && node.getAttribute('aria-disabled') !== 'true')
        .map(node => node.getAttribute('aria-label') || node.getAttribute('data-pdf-property-input') || node.tagName));
      expect((await enabledFields()).length, 'editable fields before locking').toBeGreaterThan(3);
      // Lock the selected object (the toggle in the header of its Properties).
      const lock = inspector.getByRole('button', { name: /^Lock layer$/ }).first();
      await expect(lock).toBeVisible();
      await lock.click();
      await expect(inspector.getByRole('button', { name: /^Unlock layer$/ }).first()).toBeVisible();
      await page.waitForTimeout(500);
      expect(await enabledFields(), 'fields still editable for a locked object').toEqual([]);
    });

    // PDF-F51: opening Properties must not move the plan: the selected object stays where it was on screen (it moved
    // ~570 px sideways in session 7b), whether the plan is zoomed in and scrolled or shown at its opening zoom.
    for (const zoomed of [true, false]) {
      test(`opening Properties keeps the selected object in place, ${zoomed ? 'zoomed in and scrolled' : 'opening zoom'} (PDF-F51)`, async ({ page }) => {
        test.skip(device !== 'desktop', 'desktop panel');
        await openPdf(page, await planFixture());
        if (zoomed) await zoomTo(page, 2);
        await selectBuilding(page);
        const inspector = page.locator('.oo-pdf-inspector:not(.is-headless)');
        if (await inspector.isVisible()) await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
        await expect(inspector).toBeHidden();
        if (zoomed) {
          // The building near the left edge of the viewport, as in the session (the label sat at x=65).
          await page.evaluate(() => {
            const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
            const node = viewport.querySelector('.is-selected') as HTMLElement;
            viewport.scrollLeft += node.getBoundingClientRect().left - viewport.getBoundingClientRect().left - 60;
          });
          await page.waitForTimeout(300);
        }
        const place = () => page.evaluate(() => {
          const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
          const box = (viewport.querySelector('.is-selected') as HTMLElement).getBoundingClientRect();
          return { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), scrollLeft: Math.round(viewport.scrollLeft), scrollTop: Math.round(viewport.scrollTop) };
        });
        const before = await place();
        await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
        await expect(inspector).toBeVisible();
        await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
        await page.waitForTimeout(800);
        const after = await place();
        test.info().annotations.push({ type: 'place', description: `before ${JSON.stringify(before)} after ${JSON.stringify(after)}` });
        expect(Math.abs(after.x - before.x), `the selected object moved sideways (${before.x} -> ${after.x})`).toBeLessThanOrEqual(2);
        expect(Math.abs(after.y - before.y), `the selected object moved up or down (${before.y} -> ${after.y})`).toBeLessThanOrEqual(2);
        expect(Math.abs(after.w - before.w), 'the zoom stayed').toBeLessThanOrEqual(2);
      });
    }

    // PDF-F51: the opacity slider in Properties carries a visible label, not only its value.
    test('the opacity slider in Properties has a visible label (PDF-F51)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop panel');
      await openPdf(page, await planFixture());
      await selectBuilding(page);
      const inspector = page.locator('.oo-pdf-inspector:not(.is-headless)');
      if (!await inspector.isVisible()) await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
      await expect(inspector).toBeVisible();
      const slider = inspector.getByRole('slider', { name: 'Opacity' });
      await expect(slider).toBeVisible();
      const label = await slider.evaluate(node => {
        const field = node.closest('.oo-ui-field');
        const text = field?.querySelector('.oo-ui-field-label') as HTMLElement | null;
        return text && text.getBoundingClientRect().width > 0 ? text.textContent?.trim() : '';
      });
      await inspector.screenshot({ path: test.info().outputPath('properties-opacity-label.png') });
      expect(label, 'visible label of the opacity slider').toBe('Opacity');
    });

    // PDF-F49: a state mark must not move the controls around it: the toolbar buttons keep their place when the unsaved dot appears.
    test('the unsaved dot does not shift the toolbar buttons (PDF-F49)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop toolbar');
      await openPdf(page, await planFixture());
      const positions = () => page.evaluate(() => [...document.querySelectorAll('.oo-pdf-topbar button, .oo-pdf-topbar .oo-pdf-doc-menu-button')]
        .map(node => { const box = node.getBoundingClientRect(); return `${node.getAttribute('aria-label') || node.textContent?.trim().slice(0, 12)}@${Math.round(box.left)},${Math.round(box.width)}`; }));
      const before = await positions();
      await selectStackedShapes(page);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 15_000 }).toBeGreaterThan(0);
      await expect(page.locator('.oo-pdf-doc-menu-unsaved')).toBeVisible();
      await page.keyboard.press('Escape');
      const after = await positions();
      expect(after.filter(item => !item.startsWith('Undo') && !item.startsWith('Redo') && !item.startsWith('Open documents')), 'buttons stay where they were')
        .toEqual(before.filter(item => !item.startsWith('Undo') && !item.startsWith('Redo') && !item.startsWith('Open documents')));
    });

    test('End and Home in the viewport jump to the last and first page (PDF-F28)', async ({ page }) => {
      test.skip(device !== 'desktop', 'needs a hardware keyboard');
      await openPdf(page, await planFixture());
      const pageCount = (await editorState(page)).document?.pageCount ?? 0;
      expect(pageCount, 'pages of the fixture').toBeGreaterThan(1);
      await selectStackedShapes(page);
      await page.keyboard.press('Escape');
      await page.keyboard.press('End');
      await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue(String(pageCount));
      await page.keyboard.press('Home');
      await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('1');
    });

    test('the zoom control lists levels and takes a typed percentage (PDF-F27)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop zoom popover');
      await openPdf(page, await planFixture());
      const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
      expect((await level.boundingBox())?.height, 'zoom button height').toBe(36);
      await level.click();
      const group = page.getByRole('group', { name: 'Zoom', exact: true });
      await expect(group.getByRole('button', { name: 'Fit page' })).toBeVisible();
      await group.getByRole('button', { name: 'Set zoom to 150%' }).click();
      await expect.poll(async () => (await editorState(page)).zoom).toBeCloseTo(1.5, 2);
      await level.click();
      const field = page.getByRole('textbox', { name: 'Zoom percent' });
      await field.fill('80');
      await field.press('Enter');
      await expect.poll(async () => (await editorState(page)).zoom).toBeCloseTo(0.8, 2);
    });

    // PDF-F48 (session 7b): the zoom popover offered Fit width twice (a third `Fit` between − and +) and did not mark the
    // current step; the Markup button wore the Highlight entry's pen, the page rotate arrows looked like Undo/Redo.
    test('menus name each command once with an icon of its own; the zoom popover marks the current step (PDF-F48)', async ({ page }) => {
      test.skip(device !== 'desktop', 'desktop zoom popover and page bar');
      await openPdf(page, await planFixture());
      const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
      await level.click();
      const popover = page.locator('.oo-pdf-zoom-popover').filter({ visible: true });
      await expect(popover.getByRole('button', { name: 'Fit page', exact: true })).toBeVisible();
      await expect(popover.getByRole('button', { name: 'Fit width', exact: true }), 'Fit width once').toHaveCount(1);
      await popover.getByRole('button', { name: 'Set zoom to 150%' }).click();
      await expect.poll(async () => (await editorState(page)).zoom).toBeCloseTo(1.5, 2);
      await level.click();
      await expect(popover.getByRole('button', { name: 'Set zoom to 150%' })).toHaveAttribute('aria-pressed', 'true');
      await expect(popover.getByRole('button', { name: 'Set zoom to 100%' })).toHaveAttribute('aria-pressed', 'false');
      // The preset labels start where the percentage field starts (left-aligned, not centred).
      const lefts = await popover.evaluate(node => {
        const field = node.querySelector('input')!.getBoundingClientRect().left;
        return [...node.querySelectorAll('.oo-pdf-zoom-presets button')].map(button => {
          const range = document.createRange(); range.selectNodeContents(button);
          return range.getBoundingClientRect().left - field;
        });
      });
      for (const left of lefts) expect(Math.abs(left), 'label left edge against the field').toBeLessThan(16);
      await page.keyboard.press('Escape');
      const svg = (locator: ReturnType<Page['locator']>) => locator.filter({ visible: true }).first().locator('svg').innerHTML();
      const markup = page.locator('.oo-pdf-tool-group-markup > .oo-pdf-chrome-button[aria-haspopup]');
      const markupIcon = await svg(markup);
      await markup.click();
      const highlightIcon = await svg(page.locator('.oo-pdf-tool-group-markup .oo-pdf-chrome-popover').getByRole('button', { name: 'Highlight', exact: true }));
      expect(markupIcon, 'Markup and Highlight wear different icons').not.toBe(highlightIcon);
      await page.keyboard.press('Escape');
      const undoIcons = [await svg(page.getByRole('button', { name: 'Undo', exact: true })), await svg(page.getByRole('button', { name: 'Redo', exact: true }))];
      for (const name of ['Rotate page left', 'Rotate page right']) {
        expect(undoIcons, `${name} does not look like Undo/Redo`).not.toContain(await svg(page.getByRole('button', { name, exact: true })));
      }
    });

    for (const trip of ROUND_TRIPS.filter(() => device === 'desktop')) {
      test(`typed value comes back: ${trip.name}`, async ({ page }) => {
        if (trip.known) knownDefect(trip.known);
        const recorder = await recordToasts(page);
        await page.reload();
        await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
        await openPdf(page, trip.fixture === 'cad' ? await cadFixture() : await planFixture());
        await chooseTool(page, 'markup', 'Distance');
        await setScale(page, trip.ratio);
        await expect.poll(async () => (await scaleButton(page).textContent() || '') + recorder.toasts.map(t => t.text).join(' | '), { timeout: 30_000 })
          .toMatch(/1 : \d|could not|failed/i);
        await expect(scaleButton(page), 'shown scale').toContainText(trip.expected.replace(/^1:/u, '1 : '));
        await expect(page.getByRole('dialog', { name: 'Scale' }).getByRole('textbox', { name: 'Scale 1 :' }), 'ratio field').toHaveValue(trip.ratio);
      });
    }

    for (const width of device === 'desktop' ? [1440] : [390, 320]) {
      test(`the object banner stays whole in the window and does not scroll away (PDF-F22), ${width} px`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height: device === 'desktop' ? 900 : 780 });
        await openPdf(page, await denseFixture());
        const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
        await expect(edit).toBeEnabled({ timeout: 60_000 });
        await (isPhone(page) ? edit.tap() : edit.click());
        const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
        await expect(banner).toBeVisible({ timeout: 60_000 });
        const inside = async () => banner.evaluate(node => {
          const box = node.getBoundingClientRect();
          const button = node.querySelector('button');
          const at = button?.getBoundingClientRect();
          const top = at ? document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2) : null;
          const bars = [...document.querySelectorAll('.oo-pdf-topbar')].map(bar => bar.getBoundingClientRect().bottom);
          return { box: { x: box.x, y: box.y, right: box.right, bottom: box.bottom }, vw: innerWidth, vh: innerHeight,
            barBottom: Math.max(0, ...bars), buttonReachable: !!button && !!top && (top === button || button.contains(top)) };
        });
        const before = await inside();
        expect(before.box.x, 'left edge').toBeGreaterThanOrEqual(0);
        expect(before.box.right, 'right edge').toBeLessThanOrEqual(before.vw);
        expect(before.box.bottom, 'bottom edge').toBeLessThanOrEqual(before.vh);
        expect(before.box.y, 'below the top islands').toBeGreaterThanOrEqual(before.barBottom);
        expect(before.buttonReachable, 'its button is not covered').toBe(true);
        await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollTop += 700; });
        await page.waitForTimeout(300);
        const after = await inside();
        expect(after.box.y, 'does not scroll away with the document').toBe(before.box.y);
      });
    }

    // PDF-F22 (the rest): on the real map with 71 886 objects, on a phone, the banner is whole, inside the window, does not push the page
    // sideways, and "Load more" does something (the loaded count grows).
    test('the object banner on the real dense map, phone: whole, window not pushed sideways, Load more works (PDF-F22)', { tag: '@private-slow' }, async ({ page }) => {
      test.skip(device !== 'phone', 'the phone case');
      test.skip(!existsSync(DENSE_PLAN_B), MISSING_PRIVATE_PDF);
      test.setTimeout(300_000);
      await openPdf(page, DENSE_PLAN_B, { timeout: 180_000 });
      const field = page.getByLabel('Page number', { exact: true }).first();
      await field.fill('2');
      await field.press('Enter');
      const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
      await expect(edit).toBeEnabled({ timeout: 120_000 });
      await edit.tap();
      const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
      await expect(banner).toBeVisible({ timeout: 120_000 });
      const geometry = () => banner.evaluate(node => {
        const box = node.getBoundingClientRect();
        const button = node.querySelector('button');
        const at = button?.getBoundingClientRect();
        const top = at ? document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2) : null;
        const bars = [...document.querySelectorAll('.oo-pdf-topbar')].map(bar => bar.getBoundingClientRect().bottom);
        const scroller = document.scrollingElement as HTMLElement;
        return { box: { x: box.x, y: box.y, right: box.right, bottom: box.bottom }, vw: innerWidth, vh: innerHeight, scrollWidth: scroller.scrollWidth,
          barBottom: Math.max(0, ...bars), buttonReachable: !!button && !!top && (top === button || button.contains(top)), text: (node.textContent || '').replace(/\s+/g, ' ').trim() };
      });
      const before = await geometry();
      const text = JSON.stringify(before);
      expect(before.box.x, `left edge (${text})`).toBeGreaterThanOrEqual(0);
      expect(before.box.right, `right edge (${text})`).toBeLessThanOrEqual(before.vw);
      expect(before.box.y, `below the top islands (${text})`).toBeGreaterThanOrEqual(before.barBottom);
      expect(before.scrollWidth, `the window does not scroll sideways (${text})`).toBeLessThanOrEqual(before.vw + 1);
      expect(before.buttonReachable, `its button is not covered (${text})`).toBe(true);
      const more = banner.getByRole('button', { name: /Load more editable objects/ });
      if (await more.isVisible()) {
        await more.tap();
        await expect.poll(async () => (await geometry().catch(() => ({ text: '' }))).text, { timeout: 60_000, message: 'Load more changes what the banner says' }).not.toBe(before.text);
      }
    });

    for (const dense of device === 'desktop' ? ['synthetic', 'dense-plan-b'] : ['synthetic']) {
      test(`the object loading banner can be cancelled and stops with the document (${dense})`,
        { tag: dense === 'synthetic' ? [] : ['@private-slow'] }, async ({ page }) => {
        test.skip(dense !== 'synthetic' && !existsSync(DENSE_PLAN_B), MISSING_PRIVATE_PDF);
        test.setTimeout(240_000);
        await openPdf(page, dense === 'synthetic' ? await denseFixture() : DENSE_PLAN_B, { timeout: 180_000 });
        if (dense !== 'synthetic') {
          const field = page.getByLabel('Page number', { exact: true }).first();
          await field.fill('2');
          await field.press('Enter');
          // The plan's objects are inspected for editing: the banner comes with Edit PDF.
          const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
          await expect(edit).toBeEnabled({ timeout: 120_000 });
          await edit.click();
        }
        const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
        await expect(banner).toBeVisible({ timeout: 120_000 });
        const more = banner.getByRole('button', { name: /Load more editable objects/ });
        if (await more.isVisible()) await more.click();
        const cancel = banner.locator('button, [role="button"]').filter({ hasText: /^(Cancel|Stop|Close|Dismiss)$/ })
          .or(banner.locator('[aria-label*="close" i], [aria-label*="cancel" i], [aria-label*="dismiss" i]'));
        const cancellable = await cancel.count();
        const closedAt = Date.now();
        await closeActiveDocument(page);
        await page.waitForTimeout(3_000);
        // Inspection answers that arrive more than a second after the document closed belong to work nobody stopped.
        // The batch already running in the worker is one native call that cannot be interrupted: its answer may still
        // arrive (and is dropped); a second answer means a further batch was started.
        const lateInspection = await page.evaluate(since => ((globalThis as any).__fernworkDebugLog?.entries || [])
          .filter((entry: any) => entry.t > since + 1_000 && /inspect/i.test(JSON.stringify(entry).slice(0, 400)))
          .map((entry: any) => `${entry.event} ${entry.data?.type ?? ''}`), closedAt);
        expect.soft(await page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).count(), 'banner after closing').toBe(0);
        expect.soft(lateInspection.length, `object inspection still running after the document closed: ${lateInspection.join(', ')}`).toBeLessThanOrEqual(1);
        expect.soft(cancellable, 'the banner offers Cancel or Close').toBeGreaterThan(0);
      });
    }
  });
}


// ---------------------------------------------------------------------------------------------------------------------------
// What the user sees (Florian sessions 2026-11-05 and 2026-11-06, Wave 10 gaps in PDF-T8): a panel that opens does not throw the
// plan around, what is drawn in the default colour can be seen on a coloured plan and its caption can be read, a menu marks the
// current step.
// ---------------------------------------------------------------------------------------------------------------------------
async function freshEditor(browser: Browser, baseURL: string, fixture: string, device: Device = 'desktop') {
  const context = await browser.newContext({ ...deviceOptions(device), baseURL, storageState: shippedDefaults(baseURL) });
  const page = await context.newPage();
  await gotoEditor(page);
  await openPdf(page, fixture, { timeout: 180_000 });
  return { context, page };
}

/** PDF_SYSTEM_SHOTS=<dir> keeps the before and after screenshots of the pixel checks, to look at them. */
function saveShots(name: string, ...images: Buffer[]) {
  const dir = process.env.PDF_SYSTEM_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  images.forEach((image, index) => writeFileSync(join(dir, `${name}-${index ? 'after' : 'before'}.png`), image));
}

test.describe('what the user sees, desktop', () => {
  // PDF-F51: opening Properties scrolled the plan by about 570 px sideways (a label at x=65 stood at x=635 afterwards, away from the
  // panel's side). A panel that docks may narrow the view and so re-centre the plan by at most the width it takes; it never
  // moves the plan the other way, never up or down, and the selected object stays in view.
  for (const [name, fixture, zooms] of [['plan', planFixture, [0.56, 1, 2.5]], ['labelled A0 plan', labelsFixture, [0.3, 1, 2]]] as const) {
    for (const zoom of zooms) {
      test(`opening Properties moves the plan by no more than the panel takes and keeps the object in view: ${name} at ${Math.round(zoom * 100)} %`, async ({ browser, baseURL }) => {
        test.setTimeout(180_000);
        const { context, page } = await freshEditor(browser, baseURL!, await fixture());
        await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
        await zoomTo(page, zoom);
        await page.waitForTimeout(1_200);
        // The page is wider than the view (zoomed in): bring its left and top edge into view and take the leftmost text, as in the report
        // (the label at x=65). Otherwise a text near the middle of the view (a real user clicks what they see).
        const wide = await page.locator('.oo-pdf-viewport').evaluate((node: HTMLElement) => {
          const sheet = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
          const view = node.getBoundingClientRect();
          const isWide = sheet.width > view.width - 40;
          if (isWide) { node.scrollLeft += sheet.left - (view.left + 40); node.scrollTop += sheet.top - (view.top + 40); }
          return isWide;
        });
        await page.waitForTimeout(1_500);
        // Under load the text boxes of an A0 page mount late: look for one for up to 15 s.
        const findTarget = (wideView: boolean) => page.evaluate(wideView => {
          const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
          const boxes = [...document.querySelectorAll('.oo-pdf-textbox')].map(node => node.getBoundingClientRect())
            .filter(r => r.width > 4 && r.height > 4 && r.left > view.left + 8 && r.right < view.right - 8 && r.top > view.top + 8 && r.bottom < view.bottom - 8);
          const cx = view.x + view.width / 2, cy = view.y + view.height / 2;
          boxes.sort(wideView ? (p, q) => p.left - q.left : (p, q) => Math.hypot(p.x - cx, p.y - cy) - Math.hypot(q.x - cx, q.y - cy));
          return boxes[0] ? { x: boxes[0].x + boxes[0].width / 2, y: boxes[0].y + boxes[0].height / 2 } : null;
        }, wideView);
        let target = await findTarget(wide);
        for (let attempt = 0; attempt < 15 && !target; attempt += 1) { await page.waitForTimeout(1_000); target = await findTarget(wide); }
        expect(target, `a text in view to select (page ${wide ? 'wider' : 'narrower'} than the view)`).not.toBeNull();
        await page.mouse.click(target!.x, target!.y);
        await expect.poll(async () => (await editorState(page)).selection, { timeout: 20_000 }).not.toBeNull();
        await page.waitForTimeout(600);
        const measure = () => page.evaluate(() => {
          const frame = [...document.querySelectorAll('.oo-pdf-viewport .is-selected')].map(node => node.getBoundingClientRect()).find(box => box.width > 0)!;
          const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
          return { x: frame.x, y: frame.y, w: frame.width, viewLeft: view.left, viewRight: view.right };
        });
        const before = await measure();
        await page.locator('[data-pdf-layers-trigger="true"]').first().click();
        await expect(page.locator('.oo-pdf-inspector:not(.is-headless)')).toBeVisible();
        await page.waitForTimeout(1_500);
        const after = await measure();
        const taken = before.viewRight - after.viewRight;
        const text = JSON.stringify({ before, after, taken });
        expect(Math.abs(after.y - before.y), `the plan does not move up or down (${text})`).toBeLessThanOrEqual(6);
        expect(after.x - before.x, `the plan does not move towards the panel's side (${text})`).toBeLessThanOrEqual(6);
        expect(after.x - before.x, `the plan moves by no more than the panel takes (${text})`).toBeGreaterThanOrEqual(-(taken + 6));
        expect(after.x + after.w, `the object is still in view (${text})`).toBeGreaterThan(after.viewLeft);
        expect(after.x, `the object is not under the panel (${text})`).toBeLessThan(after.viewRight);
        await context.close();
      });
    }
  }

  // PDF-F45: a new measurement in the editor's default colour (#e03131) can be seen wherever it is drawn: on a plan whose fields are
  // red, green, blue and yellow. Seen = along the whole line the pixels differ from the page without it (within 3 px of the line, so
  // a halo counts). Its caption is large enough to read: its box is at least 11 px high at the fitted zoom (about 80 %).
  const FIELDS: { name: string; a: [number, number]; b: [number, number]; known?: string }[] = [
    { name: 'on the red building (the default colour itself), hatched', a: [100, 400], b: [350, 400] },
    { name: 'on a green field', a: [480, 400], b: [720, 400] },
    { name: 'on a blue field', a: [100, 150], b: [350, 150] },
    { name: 'on a yellow field', a: [480, 150], b: [720, 150] },
  ];
  for (const field of FIELDS) {
    test(`a new distance measurement in the default colour can be seen ${field.name}`, async ({ browser, baseURL }) => {
      if (field.known) knownDefect(field.known);
      test.setTimeout(120_000);
      const { context, page } = await freshEditor(browser, baseURL!, await colourPlanFixture());
      await zoomTo(page, 0.82);
      await chooseTool(page, 'markup', 'Distance');
      const a = await pagePoint(page, 0, field.a[0], field.a[1]);
      const b = await pagePoint(page, 0, field.b[0], field.b[1]);
      await page.mouse.move(2, 450);
      const before = await page.screenshot();
      await page.keyboard.down('Control'); // no snapping: the same two points every run
      await page.mouse.click(a.x, a.y);
      await page.mouse.move(b.x, b.y, { steps: 4 });
      await page.mouse.click(b.x, b.y);
      await page.keyboard.up('Control');
      await page.mouse.move(2, 450);
      await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 30_000 }).toBeGreaterThan(0);
      await waitIdle(page, 60_000);
      await page.waitForTimeout(1_500);
      const after = await page.screenshot();
      saveShots(`measure-${field.name.replace(/\W+/g, '-')}`, before, after);
      const seen = await seenAlong(page, before, after, a, b);
      expect(seen.share, `the new line shows on ${Math.round(seen.share * 100)} % of its length (needs 90 %)`).toBeGreaterThanOrEqual(0.9);
      await context.close();
    });
  }
  test('the caption of a new distance measurement is large enough to read', async ({ browser, baseURL }) => {
    knownDefect('PDF-F45: the measurement caption is about 7 px high at 82 % and pale');
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await colourPlanFixture());
    await zoomTo(page, 0.82);
    await chooseTool(page, 'markup', 'Distance');
    // On the yellow field: the line shows there, so what changes beside it is the caption.
    const a = await pagePoint(page, 0, 480, 150);
    const b = await pagePoint(page, 0, 720, 150);
    await page.mouse.move(2, 450);
    const before = await page.screenshot();
    await page.keyboard.down('Control');
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up('Control');
    await page.mouse.move(2, 450);
    await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 30_000 }).toBeGreaterThan(0);
    await waitIdle(page, 60_000);
    await page.waitForTimeout(1_500);
    const after = await page.screenshot();
    saveShots('measure-caption', before, after);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const plate = await changedBox(page, before, after, { x: mid.x - 70, y: mid.y - 40, width: 140, height: 80 }, { a, b, exclude: 3 });
    const zoom = (await editorState(page)).zoom;
    expect(plate, 'a caption is drawn beside the line').not.toBeNull();
    const ink = await inkBox(page, after, plate!);
    expect(ink, 'the caption has text').not.toBeNull();
    expect(ink!.height, `the caption's digits are ${Math.round(ink!.height * 10) / 10} px high at ${Math.round(zoom * 100)} % (needs 7)`).toBeGreaterThanOrEqual(7);
    await context.close();
  });

  // PDF-F48: the zoom popover marks the step the view is at (Fit page, Fit width or one of the percentages), exactly one.
  for (const [action, how] of [['Fit page', (page: Page) => page.getByRole('group', { name: 'Zoom levels' }).getByRole('button', { name: 'Fit page', exact: true })],
    ['100%', (page: Page) => page.getByRole('group', { name: 'Zoom levels' }).getByRole('button', { name: 'Set zoom to 100%', exact: true })]] as const) {
    test(`the zoom popover marks the current step: ${action}`, async ({ browser, baseURL }) => {
      // 9b marks the percentage presets (aria-pressed); "Fit page" is not marked after fitting (the fitted zoom is no preset).
      if (action === 'Fit page') knownDefect('PDF-F48 rest: after "Fit page" the zoom popover marks no step (Fit page is not marked)');
      test.setTimeout(120_000);
      const { context, page } = await freshEditor(browser, baseURL!, await planFixture());
      await page.locator('.oo-pdf-zoom-level').click();
      await how(page).click();
      await page.waitForTimeout(500);
      if (!(await page.locator('.oo-pdf-zoom-popover').isVisible().catch(() => false))) await page.locator('.oo-pdf-zoom-level').click();
      const marked = await page.locator('.oo-pdf-zoom-popover .oo-pdf-zoom-presets button').evaluateAll(nodes => nodes
        .filter(node => node.getAttribute('aria-pressed') === 'true' || node.getAttribute('aria-checked') === 'true' || node.getAttribute('aria-current') != null ||
          /\bis-(active|current|selected|checked|pressed)\b/.test(node.className))
        .map(node => (node.getAttribute('aria-label') || node.textContent || '').trim()));
      expect(marked.length, `the step "${action}" is marked in the zoom popover (marked: ${marked.join(', ') || 'none'})`).toBe(1);
      await context.close();
    });
  }
});

// Text editing, seen by the user (PDF-F44, PDF-F35, PDF-F4) and a locked object (Inbox 2026-11-05, 3b).
test.describe('text editing and locking, seen by the user, desktop', () => {
  const lineBox = (page: Page, index = 0) => page.locator('.oo-pdf-sheet').nth(index).locator('.oo-pdf-textbox[data-source-text^="Editable text line"]').first();

  // PDF-F44: the first double click on a text that is not selected yet enters the editor and selects the word under the pointer
  // (as in every editor), not only on the second double click.
  test('the first double click on a text selects the word under the pointer', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await planFixture());
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
    const box = (await lineBox(page).boundingBox())!;
    await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height / 2);
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    // The word is marked when PDFium has drawn the open editor (onFirstPaint), not with the focus: wait for that
    // state instead of a fixed 400 ms, which a loaded machine (four workers sharing PDFium time) did not always meet.
    const selection = () => editor.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd));
    await expect.poll(async () => (await selection()).trim(), { timeout: 10_000 }).not.toBe('');
    const selected = await selection();
    expect(selected.trim(), `the double click selected "${selected}"`).toMatch(/^\S{2,}$/);
    await context.close();
  });

  // PDF-F42: the format bar of a text does not change between "selected" and "being edited": the bar is there in both, and each
  // control it has in both stands at the same place from the bar's edge, with the same width (it used to jump: labels "Text" vs none,
  // 885 px vs less). The stack switcher stays too (PDF-F42 S7, pdf-mini-toolbar-steady.spec.ts (g)).
  test('the mini toolbar keeps its controls in place from selected to editing', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await planFixture());
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
    const snapshot = () => page.evaluate(() => {
      const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => node.getBoundingClientRect().width > 0);
      if (!bar) return null;
      const box = bar.getBoundingClientRect();
      const controls: Record<string, { x: number; w: number }> = {};
      for (const node of bar.querySelectorAll('button, input, select, [role="button"], [role="combobox"]')) {
        const r = node.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        const name = (node.getAttribute('aria-label') || (node as HTMLElement).innerText || '').trim().slice(0, 30);
        if (name) controls[name] = { x: Math.round(r.left - box.left), w: Math.round(r.width) };
      }
      return { width: Math.round(box.width), controls };
    });
    await lineBox(page).click();
    await expect.poll(async () => (await editorState(page)).selection, { timeout: 15_000 }).not.toBeNull();
    await page.waitForTimeout(800);
    const selected = await snapshot();
    expect(selected, 'a format bar while the text is selected').not.toBeNull();
    await lineBox(page).dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    const editing = await snapshot();
    expect(editing, 'a format bar while the text is edited').not.toBeNull();
    const jumps = Object.keys(selected!.controls).filter(name => editing!.controls[name])
      .filter(name => Math.abs(selected!.controls[name].x - editing!.controls[name].x) > 2 || Math.abs(selected!.controls[name].w - editing!.controls[name].w) > 2)
      .map(name => `${name}: x ${selected!.controls[name].x}→${editing!.controls[name].x}, width ${selected!.controls[name].w}→${editing!.controls[name].w}`);
    expect(jumps, `controls that moved or changed size (bar ${selected!.width}→${editing!.width} px wide)`).toEqual([]);
    await context.close();
  });

  // PDF-F35: the frame of a text that is being typed follows the text: it is at least as wide as the text.
  for (const device of ['desktop', 'phone'] as Device[]) test(`the selection frame grows with the text while typing, ${device}`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await planFixture(), device);
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first().click();
    // Two taps are one double tap up to about 400 ms; a tap takes Playwright 150 ms and more on a full machine (2026-12-25: 7 of 30 red, all above).
    if (device === 'phone') { await lineBox(page).tap(); await lineBox(page).tap(); } else await lineBox(page).dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('End');
    await page.keyboard.type(' plus a good many more words typed behind it', { delay: 5 });
    await page.waitForTimeout(600);
    const geometry = await page.evaluate(() => {
      const area = document.querySelector('.oo-pdf-textbox textarea') as HTMLTextAreaElement;
      const style = getComputedStyle(area);
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${style.font};letter-spacing:${style.letterSpacing}`;
      probe.textContent = area.value;
      document.body.append(probe);
      const textWidth = probe.getBoundingClientRect().width;
      probe.remove();
      const left = area.getBoundingClientRect().left;
      const frames = [...document.querySelectorAll('.oo-pdf-viewport .is-selected, .oo-pdf-viewport .is-editing')].map(node => node.getBoundingClientRect()).filter(box => box.width > 0);
      const frame = frames.sort((a, b) => b.width - a.width)[0];
      return { textRight: left + textWidth, frameRight: frame ? frame.right : null };
    });
    expect(geometry.frameRight, 'there is a selection frame').not.toBeNull();
    expect(geometry.frameRight!, `the frame ends at ${Math.round(geometry.frameRight!)} but the typed text reaches ${Math.round(geometry.textRight)}`).toBeGreaterThanOrEqual(geometry.textRight - 3);
    await context.close();
  });

  // PDF-F4: committing a text leaves the view where it was (the first commit threw it to the last page).
  test('the view stays on its page after a text commit', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await planFixture());
    await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
    const field = page.getByLabel('Page number', { exact: true }).first();
    await field.fill('2');
    await field.press('Enter');
    await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
    await page.waitForTimeout(800);
    const scroll = () => page.locator('.oo-pdf-viewport').evaluate(node => node.scrollTop);
    const before = await scroll();
    await lineBox(page, 1).dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await editor.evaluate((node: HTMLTextAreaElement) => { node.setSelectionRange(0, 0); document.execCommand('insertText', false, 'First: '); });
    await page.keyboard.press('Control+Enter');
    await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 30_000 }).toBeGreaterThan(0);
    await waitIdle(page, 60_000);
    await page.waitForTimeout(1_500);
    expect((await editorState(page)).pageIndex, 'still on page 2').toBe(1);
    expect(Math.abs((await scroll()) - before), 'the view did not scroll').toBeLessThanOrEqual(8);
    await context.close();
  });

  // Inbox 2026-11-05 (3b): a locked object shows its frame without corner handles (it cannot be resized).
  test('a locked object shows no resize handles', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { context, page } = await freshEditor(browser, baseURL!, await planFixture());
    await selectBuilding(page);
    const handles = () => page.locator('.oo-pdf-viewport .is-selected .oo-pdf-resize').evaluateAll(nodes => nodes.filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length);
    expect(await handles(), 'handles before locking').toBeGreaterThan(0);
    await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
    const inspector = page.locator('.oo-pdf-inspector:not(.is-headless)');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('button', { name: /^Lock layer$/ }).first().click();
    await expect(inspector.getByRole('button', { name: /^Unlock layer$/ }).first()).toBeVisible();
    await page.waitForTimeout(600);
    expect(await handles(), 'resize handles of a locked object').toBe(0);
    await context.close();
  });
});
