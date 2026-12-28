import { expect, Locator, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, clickDocTab } from './util';

type ObjectKey = 'alpha' | 'beta';
// x is the persisted PDF text-matrix baseline. Inspector X targets the ink
// frame, whose side bearing can change when the same baseline uses a new size.
type ObjectState = { text: string; x: number; fontSize: number };
type ModelState = Record<ObjectKey, ObjectState>;
type RenderedState = Record<ObjectKey, ObjectState>;
type Action =
  | { type: 'select'; key: ObjectKey }
  | { type: 'x' | 'fontSize'; key: ObjectKey; value: number }
  | { type: 'text'; key: ObjectKey; value: string }
  | { type: 'undo' }
  | { type: 'redo' };

const SOURCE_TEXT: Record<ObjectKey, string> = {
  alpha: 'MODEL_ALPHA',
  beta: 'MODEL_BETA',
};
const MAX_COORDINATE_DRIFT_PT = 0.25;

function cloneState(state: ModelState): ModelState {
  return {
    alpha: { ...state.alpha },
    beta: { ...state.beta },
  };
}

function seededIntegerGenerator(seed: number) {
  let state = seed >>> 0;
  return (minimum: number, maximum: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return minimum + state % (maximum - minimum + 1);
  };
}

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Courier);
  page.drawText(SOURCE_TEXT.alpha, {
    x: 72,
    y: 650,
    size: 20,
    font,
    color: rgb(0.08, 0.15, 0.3),
  });
  page.drawText(SOURCE_TEXT.beta, {
    x: 360,
    y: 520,
    size: 16,
    font,
    color: rgb(0.45, 0.08, 0.12),
  });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

function sourceObject(page: Page, key: ObjectKey) {
  return page.locator(`.oo-pdf-textbox[data-source-text="${SOURCE_TEXT[key]}"]`);
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForOneCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''))).toBe('');
}

async function selectedDetails(page: Page, target: Locator) {
  await target.click();
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  await expect(inspector).toBeVisible();
  const item = inspector.locator('.oo-pdf-layer-item.is-active');
  const row = item.locator('.oo-pdf-layer-row');
  await expect(row).toBeVisible();
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  const details = item.locator('.oo-pdf-layer-details');
  await expect(details).toBeVisible();
  return details;
}

async function setNumeric(page: Page, target: Locator, label: 'X' | 'Size', value: number) {
  const details = await selectedDetails(page, target);
  if (label === 'X') {
    const geometry = details.locator('.oo-pdf-geometry-section');
    await openPropertySection(details, 'Position & size');
  } else {
    await openPropertySection(details, 'Font');
  }
  const legacyInput = details.getByLabel(label, { exact: true });
  const richSize = label === 'Size' && await legacyInput.count() === 0;
  const input = richSize ? details.getByLabel('Rich text size', { exact: true }) : legacyInput;
  if (richSize) {
    const editor = details.getByRole('textbox', { name: 'Rich text', exact: true });
    await editor.focus();
    await editor.press('Control+Home');
    await editor.press('Control+Shift+End');
    expect(await editor.evaluate((node: HTMLTextAreaElement) => node.selectionEnd - node.selectionStart))
      .toBe((await editor.inputValue()).length);
  }
  const previousValue = Number(await input.inputValue());
  await input.focus();
  await input.press('Control+A');
  await input.pressSequentially(String(value));
  await input.press('Enter');
  if (richSize) await details.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Enter');
  return previousValue;
}

async function replaceText(target: Locator, value: string) {
  await target.dblclick();
  const editor = target.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.fill(value);
  await editor.press('Control+Enter');
}

async function domState(page: Page, target: Locator) {
  const zoomText = await page.getByRole('button', { name: /^\d+%$/ }).textContent();
  const zoom = Math.max(0.01, Number.parseFloat(zoomText || '100') / 100);
  return target.evaluate((node: HTMLElement, scale) => ({
    text: node.dataset.currentText || '',
    x: Number.parseFloat(node.style.left || '0') / scale,
    fontSize: Number.parseFloat(node.style.fontSize || '0') / scale,
  }), zoom);
}

async function renderedState(
  page: Page,
  sourceText: Record<ObjectKey, string> = SOURCE_TEXT,
  textAttribute: 'source' | 'current' = 'source',
): Promise<RenderedState> {
  const alpha = page.locator(`.oo-pdf-textbox[data-${textAttribute}-text="${sourceText.alpha}"]`);
  const beta = page.locator(`.oo-pdf-textbox[data-${textAttribute}-text="${sourceText.beta}"]`);
  await expect(alpha).toHaveCount(1, { timeout: 30_000 });
  await expect(beta).toHaveCount(1, { timeout: 30_000 });
  return {
    alpha: await domState(page, alpha),
    beta: await domState(page, beta),
  };
}

async function expectDomMatches(
  page: Page,
  model: ModelState,
) {
  const rendered = await renderedState(page);
  for (const key of ['alpha', 'beta'] as const) {
    const actual = rendered[key];
    expect(actual.text, `${key} text`).toBe(model[key].text);
    expect(actual.fontSize, `${key} font size`).toBeCloseTo(model[key].fontSize, 1);
  }
  return rendered;
}

function expectRenderedMatches(actual: RenderedState, expected: RenderedState, context: string) {
  for (const key of ['alpha', 'beta'] as const) {
    expect(actual[key].text, `${key} ${context} text`).toBe(expected[key].text);
    expect(Math.abs(actual[key].x - expected[key].x), `${key} ${context} frame x`)
      .toBeLessThan(MAX_COORDINATE_DRIFT_PT);
    expect(actual[key].fontSize, `${key} ${context} font size`).toBeCloseTo(expected[key].fontSize, 1);
  }
}

async function downloadPdf(page: Page, destination: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await pending;
  await download.saveAs(destination);
  return readFileSync(destination);
}

async function expectPdfMatches(bytes: Buffer, model: ModelState) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: `${resolve('node_modules/pdfjs-dist/standard_fonts')}/`,
  }).promise;
  try {
    const content = await (await document.getPage(1)).getTextContent();
    const exported = {} as Record<ObjectKey, ObjectState & { y: number }>;
    for (const key of ['alpha', 'beta'] as const) {
      const matches = content.items.filter((item: any) => item.str === model[key].text);
      expect(matches, `${key} exported exactly once`).toHaveLength(1);
      const item = matches[0];
      expect(Math.abs(item.transform[4] - model[key].x), `${key} exported x drift`)
        .toBeLessThan(MAX_COORDINATE_DRIFT_PT);
      expect(Math.hypot(item.transform[0], item.transform[1]), `${key} exported font size`)
        .toBeCloseTo(model[key].fontSize, 1);
      exported[key] = {
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        fontSize: Math.hypot(item.transform[0], item.transform[1]),
      };
    }
    const modelTexts = content.items.map((item: any) => item.str).filter(Boolean);
    for (const key of ['alpha', 'beta'] as const) {
      if (model[key].text !== SOURCE_TEXT[key]) expect(modelTexts).not.toContain(SOURCE_TEXT[key]);
    }
    return exported;
  } finally {
    await document.destroy();
  }
}

test('seeded two-object edits match an independent undo/redo model through recovery and reopen', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const seed = 0x5eed2026;
  const nextInteger = seededIntegerGenerator(seed);
  const fixture = testInfo.outputPath('model-sequence-source.pdf');
  await createFixture(fixture);
  await resetAndOpen(page, fixture);

  let model: ModelState = {
    alpha: { text: SOURCE_TEXT.alpha, x: 72, fontSize: 20 },
    beta: { text: SOURCE_TEXT.beta, x: 360, fontSize: 16 },
  };
  const undoStack: ModelState[] = [];
  const redoStack: ModelState[] = [];
  const alphaX1 = nextInteger(90, 120);
  const betaX1 = nextInteger(320, 345);
  const alphaX2 = nextInteger(130, 155);
  const betaX2 = nextInteger(270, 310);
  const alphaSize1 = nextInteger(22, 25);
  const betaSize1 = nextInteger(18, 20);
  const betaSize2 = nextInteger(21, 24);
  const alphaSize2 = nextInteger(27, 30);
  const sequence: Action[] = [
    { type: 'select', key: 'alpha' },
    { type: 'x', key: 'alpha', value: alphaX1 },
    { type: 'text', key: 'alpha', value: 'ALPHA_MODEL' },
    { type: 'fontSize', key: 'alpha', value: alphaSize1 },
    { type: 'select', key: 'beta' },
    { type: 'x', key: 'beta', value: betaX1 },
    { type: 'text', key: 'beta', value: 'BETA_MODEL' },
    { type: 'fontSize', key: 'beta', value: betaSize1 },
    { type: 'undo' },
    { type: 'undo' },
    { type: 'redo' },
    { type: 'select', key: 'alpha' },
    { type: 'text', key: 'alpha', value: 'ALPHA_MODEL_ALPHA' },
    { type: 'x', key: 'alpha', value: alphaX2 },
    { type: 'undo' },
    { type: 'redo' },
    { type: 'select', key: 'beta' },
    { type: 'fontSize', key: 'beta', value: betaSize2 },
    { type: 'x', key: 'beta', value: betaX2 },
    { type: 'undo' },
    { type: 'redo' },
    { type: 'select', key: 'alpha' },
    { type: 'fontSize', key: 'alpha', value: alphaSize2 },
  ];
  let betaBaselineBeforeSize: { x: number; y: number } | null = null;

  for (const [index, action] of sequence.entries()) {
    await test.step(`${index + 1}/${sequence.length} ${JSON.stringify(action)}`, async () => {
      const before = await revision(page);
      const previousRendered = await renderedState(page);
      if (action.type === 'select') {
        await sourceObject(page, action.key).click();
        expect(await revision(page)).toBe(before);
        expectRenderedMatches(await renderedState(page), previousRendered, 'after selection');
        return;
      }
      if (action.type === 'undo') {
        expect(undoStack.length).toBeGreaterThan(0);
        const previous = undoStack.pop()!;
        redoStack.push(cloneState(model));
        model = previous;
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
      } else if (action.type === 'redo') {
        expect(redoStack.length).toBeGreaterThan(0);
        const next = redoStack.pop()!;
        undoStack.push(cloneState(model));
        model = next;
        await page.getByRole('button', { name: 'Redo', exact: true }).click();
      } else {
        undoStack.push(cloneState(model));
        redoStack.length = 0;
        if (action.type === 'text') {
          await replaceText(sourceObject(page, action.key), action.value);
          model = cloneState(model);
          model[action.key].text = action.value;
        } else {
          const previousInspectorValue = await setNumeric(
            page, sourceObject(page, action.key), action.type === 'x' ? 'X' : 'Size', action.value,
          );
          model = cloneState(model);
          if (action.type === 'x') {
            // Inspector X is the native ink/frame bound. The PDF text matrix
            // stores the baseline and can differ by the font's side bearing.
            // Moving the frame changes both by the same delta; DOM style.left
            // is only a projection and is not an independent native baseline.
            model[action.key].x += action.value - previousInspectorValue;
          } else {
            model[action.key].fontSize = action.value;
          }
        }
      }
      await waitForOneCommit(page, before);
      if (index === 9) {
        await expectPdfMatches(
          await downloadPdf(page, testInfo.outputPath('after-second-undo.pdf')),
          model,
        );
      }
      const rendered = await expectDomMatches(page, model);
      if (action.type === 'x') {
        // The live frame receives the requested Inspector X, whereas the
        // native baseline moves by requested X minus the old ink/frame X.
        expect(Math.abs(rendered[action.key].x - action.value), `${action.key} requested frame X`)
          .toBeLessThan(MAX_COORDINATE_DRIFT_PT);
      }
      if (action.type === 'x' || action.type === 'undo' || action.type === 'redo') {
        // Compare the independent native model after every position/history
        // step, not a DOM delta that mixes baseline and ink-bound projections.
        await expectPdfMatches(
          await downloadPdf(page, testInfo.outputPath(`native-step-${index + 1}-${action.type}.pdf`)),
          model,
        );
      }
      if (index === 6) {
        const exported = await expectPdfMatches(
          await downloadPdf(page, testInfo.outputPath('before-beta-font-size.pdf')),
          model,
        );
        betaBaselineBeforeSize = { x: exported.beta.x, y: exported.beta.y };
      }
      if (index === 7) {
        expect(betaBaselineBeforeSize).not.toBeNull();
        const exported = await expectPdfMatches(
          await downloadPdf(page, testInfo.outputPath('after-beta-font-size.pdf')),
          model,
        );
        expect(exported.beta.x).toBeCloseTo(betaBaselineBeforeSize!.x, 4);
        expect(exported.beta.y).toBeCloseTo(betaBaselineBeforeSize!.y, 4);
      }
    });
  }

  const checkpointRendered = await renderedState(page);
  const checkpointPath = testInfo.outputPath(`model-sequence-${seed.toString(16)}.pdf`);
  const checkpointBytes = await downloadPdf(page, checkpointPath);
  await expectPdfMatches(checkpointBytes, model);

  await page.reload();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expectPdfMatches(
    await downloadPdf(page, testInfo.outputPath('model-sequence-recovered.pdf')),
    model,
  );
  const recoveredCurrentText = { alpha: model.alpha.text, beta: model.beta.text };
  const recoveredRendered = await renderedState(page, recoveredCurrentText, 'current');
  expectRenderedMatches(recoveredRendered, checkpointRendered, 'after recovery');

  // Recovery must restore semantic history as well as the current bytes. A
  // post-recovery Undo and Redo each remain one native revision and return to
  // the independently modeled states.
  expect(undoStack.length).toBeGreaterThan(0);
  let before = await revision(page);
  const recoveredPreviousModel = undoStack.pop()!;
  redoStack.push(cloneState(model));
  model = recoveredPreviousModel;
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForOneCommit(page, before);
  await expectPdfMatches(
    await downloadPdf(page, testInfo.outputPath('model-sequence-recovered-undone.pdf')),
    model,
  );

  expect(redoStack.length).toBeGreaterThan(0);
  before = await revision(page);
  const recoveredRedoneModel = redoStack.pop()!;
  undoStack.push(cloneState(model));
  model = recoveredRedoneModel;
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForOneCommit(page, before);
  await expectPdfMatches(
    await downloadPdf(page, testInfo.outputPath('model-sequence-recovered-redone.pdf')),
    model,
  );
  const recoveredRedoneText = { alpha: model.alpha.text, beta: model.beta.text };
  expectRenderedMatches(
    await renderedState(page, recoveredRedoneText, 'current'),
    checkpointRendered,
    'after recovered redo',
  );

  await uploadPdf(page, checkpointPath);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  await expectPdfMatches(
    await downloadPdf(page, testInfo.outputPath('model-sequence-reopened.pdf')),
    model,
  );
  const reopenedRendered = await renderedState(page, recoveredCurrentText, 'current');
  // The exported matrix assertion above is the persisted position oracle.
  // A fresh PDF.js extraction reconstructs the visible ink frame from that
  // baseline and the final font size, so its X can legitimately differ from
  // the requested live frame by the glyph side bearing.
  for (const key of ['alpha', 'beta'] as const) {
    expect(reopenedRendered[key].text, `${key} after checkpoint reopen text`).toBe(model[key].text);
    expect(reopenedRendered[key].fontSize, `${key} after checkpoint reopen font size`)
      .toBeCloseTo(model[key].fontSize, 1);
  }
});
