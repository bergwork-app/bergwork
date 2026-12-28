// Drivers for the measure bar (design variant B "compact", PDF-F12/F18): the scale button shows the state, a popover
// docked to it holds scale, unit and Calibrate; Calibrate runs in two steps (draw a line, enter its length) in that popover.
import { expect, Page } from '@playwright/test';

export const measureBar = (page: Page) => page.locator('.oo-pdf-measure-options');
/** The popover's tests find by its title: "Scale", "Calibrate · step 1 of 2", "Calibrate · step 2 of 2". */
export const scalePopover = (page: Page) => page.getByRole('dialog', { name: /^(Scale|Calibrate scale)$/u });
export const scaleButton = (page: Page) => measureBar(page).locator('.oo-pdf-measure-scale, .oo-ui-status-main').first();
/** The measurements button of the bar: its text is the count ("3 measurements", or "3" on a phone). */
export const measureCount = (page: Page) => measureBar(page).getByRole('button', { name: /^Measurements:/u });

/** The scale as the bar shows it: "1 : 500", "1 : 500 · ×1.002" or "Scale not set". */
export async function shownScale(page: Page) {
  return ((await scaleButton(page).textContent()) || '').replace(/\s+/gu, ' ').trim();
}

export async function openScalePopover(page: Page) {
  const popover = scalePopover(page);
  if (!(await popover.isVisible().catch(() => false))) await scaleButton(page).click();
  await expect(popover).toBeVisible();
  return popover;
}

/** Types a ratio into the popover's scale field (Enter writes it, as the old Set button did). */
export async function setScale(page: Page, ratio: string, scope?: 'existing' | 'new') {
  const popover = await openScalePopover(page);
  const field = popover.getByRole('textbox', { name: 'Scale 1 :' });
  await field.fill(ratio);
  await field.press('Enter');
  if (scope) await popover.getByRole('button', { name: scope === 'existing' ? /^Also update/u : 'New measurements only' }).click();
}

/** Calibrate step 1 and 2 on a line of known length; returns once the popover has closed. */
export async function calibrateLine(page: Page, line: { a: { x: number; y: number }; b: { x: number; y: number } }, realLength: string, unit = 'm', scope?: 'existing' | 'new') {
  await page.mouse.click(line.a.x, line.a.y);
  await page.mouse.move(line.b.x, line.b.y, { steps: 4 });
  await page.mouse.click(line.b.x, line.b.y);
  const step2 = page.getByRole('dialog', { name: 'Calibrate scale' });
  await expect(step2.getByText('Calibrate · step 2 of 2')).toBeVisible();
  await step2.getByRole('textbox', { name: 'Real length' }).fill(realLength);
  await step2.getByRole('combobox', { name: 'Unit' }).selectOption(unit);
  await step2.getByRole('button', { name: 'Apply', exact: true }).click();
  if (scope) await scalePopover(page).getByRole('button', { name: scope === 'existing' ? /^Also update/u : 'New measurements only' }).click();
  await expect(step2).toHaveCount(0);
}

/** Records from now on what the number fields get, what the bar shows and every message, for `scaleShown`. */
export async function recordScaleInput(page: Page) {
  await page.evaluate(() => {
    const w = window as any, log: string[] = w.__scaleInput = [];
    const say = (what: string) => { log.push(`${Math.round(performance.now())} ${what}`); if (log.length > 60) log.shift(); };
    for (const type of ['focusin', 'focusout', 'input', 'keydown']) document.addEventListener(type, event => {
      const field = event.target as HTMLInputElement;
      if (field?.dataset?.uiNumber) say(`${type} ${(event as KeyboardEvent).key || ''} "${field.value}"${field.dataset.uiDraft ? ' draft' : ''}`);
    }, true);
    let last = '';
    new MutationObserver(() => {
      const bar = document.querySelector('.oo-pdf-measure-options .oo-pdf-measure-scale, .oo-pdf-measure-options .oo-ui-status-main')?.textContent;
      const text = `bar "${bar}", messages "${[...document.querySelectorAll('.toast')].map(node => node.textContent).join(' / ')}"`;
      if (text !== last) { last = text; say(text); }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

/** The bar shows this scale. If not, the error says what the fields got and what went wrong: the critical set keeps no pictures. */
export async function scaleShown(page: Page, shown: string) {
  try {
    await expect(scaleButton(page)).toContainText(shown, { timeout: 60_000 });
  } catch (error) {
    const seen = await page.evaluate(() => ({ now: Math.round(performance.now()), failure: (window as any).__fernworkLastLivePdfError || null,
      last: (window as any).__fernworkLastLivePdfTransaction || null, session: (window as any).__fernworkPdfSession?.status, input: (window as any).__scaleInput }));
    throw new Error(`${(error as Error).message}\nWhat happened: ${JSON.stringify(seen)}`);
  }
}

/**
 * Red pixels in the 16 px around a point of the window: is a measurement's line drawn there? Taken from a picture of the whole
 * window: a clipped one resizes a phone's window for a moment, and the page fits itself again.
 */
export async function redAround(page: Page, at: { x: number; y: number }) {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(async ([data, x, y]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const dpr = devicePixelRatio;
    const { data: rgba } = context.getImageData((x as number) * dpr, (y as number) * dpr, 16 * dpr, 16 * dpr);
    let count = 0;
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 180 && rgba[i + 1] < 160 && rgba[i + 2] < 160) count += 1;
    return count;
  }, [shot, at.x - 8, at.y - 8] as const);
}
