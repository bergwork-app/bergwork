import { test, expect, Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { openRealPdf } from './real-pdf-util';
import { openLayers, privateText } from './util';
import { tempo } from '../support/tempo';

const PLAN = process.env.FERNWORK_PLAN_PDF || '';
const TITLE = privateText('cad-plan', 'company');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

// Measure in the browser, from the real input event, not Playwright's polling
// interval. A successful transaction alone must not hide an unresponsive UI.
async function armMeasurement(page: Page, eventType: 'keydown' | 'change' | 'click', key = '') {
  await page.evaluate(({ eventType, key }) => {
    const state = (window as any).__fernworkPdfSession;
    const measurement = { start: 0, feedback: 0, commit: 0, settled: 0, before: Number(state?.revision || 0) };
    (window as any).__planTextLatency = measurement;
    const onInput = (event: Event) => {
      if (key && (event as KeyboardEvent).key !== key) return;
      window.removeEventListener(eventType, onInput, true);
      measurement.start = performance.now();
      const sample = () => {
        const now = performance.now();
        const busy = document.querySelector('.oo-pdf-shell')?.classList.contains('is-live-committing');
        const committed = Number((window as any).__fernworkPdfSession?.revision || 0) > measurement.before;
        if (!measurement.feedback && (busy || committed)) measurement.feedback = now;
        if (!measurement.commit && committed) measurement.commit = now;
        const covered = document.querySelector('.oo-pdf-page-canvas')?.getAttribute('data-tile-covered') === 'true';
        if (committed && !busy && covered) { measurement.settled = now; return; }
        if (now - measurement.start < 30_000) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    };
    window.addEventListener(eventType, onInput, true);
  }, { eventType, key });
}

async function measurement(page: Page, action: string) {
  await expect.poll(() => page.evaluate(() => (window as any).__planTextLatency?.settled || 0), { timeout: 35_000 }).toBeGreaterThan(0);
  return page.evaluate(action => {
    const m = (window as any).__planTextLatency;
    return { action, feedbackMs: m.feedback - m.start, commitMs: m.commit - m.start, settledMs: m.settled - m.start,
      worker: (window as any).__fernworkLastLivePdfTiming?.workerTiming || null,
      timing: (window as any).__fernworkLastLivePdfTiming || null };
  }, action);
}

test('original plan text edits have bounded feedback, commit and visible completion latency', async ({ page }, info) => {
  test.setTimeout(180_000);
  test.skip(!existsSync(PLAN), 'The original user-supplied plan is required.');
  await openRealPdf(page, PLAN);
  const text = page.locator(`.oo-pdf-textbox[data-source-text="${TITLE}"]`).first();
  await expect(text).toBeAttached({ timeout: 30_000 });
  const id = await text.getAttribute('data-source-id');
  const current = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`).first();
  await current.focus();
  await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-tile-covered', 'true');
  const results: Awaited<ReturnType<typeof measurement>>[] = [];
  const messung = tempo.start();
  await armMeasurement(page, 'keydown', 'ArrowRight');
  await current.press('ArrowRight');
  results.push(await measurement(page, 'move-original-text'));

  await current.dblclick();
  const editor = current.locator('textarea');
  await editor.fill(`${TITLE} NEU`);
  await armMeasurement(page, 'keydown', 'Enter');
  await editor.press('Control+Enter');
  results.push(await measurement(page, 'inline-original-font'));
  await expect(current).toHaveAttribute('data-current-text', `${TITLE} NEU`);

  await openLayers(page);
  await current.click();
  const font = page.locator('.oo-pdf-layer-item.is-active').first().getByRole('combobox', { name: 'Font', exact: true }).first();
  await font.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('Helvetica Bold');
  await armMeasurement(page, 'click');
  await picker.getByRole('option', { name: 'Helvetica Bold', exact: true }).click();
  results.push(await measurement(page, 'explicit-font-change'));
  writeFileSync(info.outputPath('input-to-visible-completion.json'), JSON.stringify(results, null, 2));
  await info.attach('input-to-visible-completion', { body: Buffer.from(JSON.stringify(results, null, 2)), contentType: 'application/json' });
  for (const result of results) {
    messung.unter(`${result.action}: visible feedback`, result.feedbackMs, 250);
    messung.unter(`${result.action}: native commit`, result.commitMs, 4_000);
    messung.unter(`${result.action}: current visible tiles and no pending commit`, result.settledMs, 5_000);
  }
});
