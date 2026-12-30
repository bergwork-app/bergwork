import { pdfVariants } from './support/regression-fixtures';
import { test, expect, Page, Locator } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { privatePdf, ARTIFACTS, chooseInspectorOption, clickAndDownload, extractPdfText, openPdfTools, uploadPdf, openLayers, selectAllObjects, selectableTypeState, setSelectableType, clickDocTab, saveWorkspaceFromSettings, MISSING_PRIVATE_PDF, privateText } from './util';

// Local copy of real-pdf-util's openRealPdf: the shared helper still clicks
// the former single Select button, which now only opens the Select popover.
async function openRealPdf(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
    try { sessionStorage.clear(); } catch {}
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 },
  ).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => {
    document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove());
  });
}

const PLAN_PDF = privatePdf('cad-plan');
const LETTER_PDF = privatePdf('office-letter');
const AH77_PDF = process.env.FERNWORK_AH77_PDF || '';
const STATEFUL_PDF = join(process.cwd(), 'test', 'fixtures', 'true-edit-colored-background.pdf');
const OUT_DIR = join(ARTIFACTS, 'live-edit-real-regressions');

async function planFreeTextAppearance(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const annotations = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  for (let index = 0; index < annotations.size(); index += 1) {
    const annotation = annotations.lookup(index, PDFDict);
    const contents = annotation.lookup(PDFName.of('Contents')) as any;
    if (!String(contents?.decodeText?.() || '').includes('VZ 274')) continue;
    const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    if (!(appearance instanceof PDFRawStream)) throw new Error('The annotation normal appearance is not a stream.');
    return {
      contents: contents.decodeText(),
      defaultAppearance: (annotation.lookup(PDFName.of('DA')) as any)?.decodeText?.() || '',
      rect: annotation.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => value.toString()),
      appearanceHash: createHash('sha256').update(appearance.contents).update(appearance.dict.toString()).digest('hex'),
    };
  }
  throw new Error('The exported original VZ FreeText annotation is missing.');
}

async function unresolvedPageExtGStates(path: string, pageIndex = 0) {
  const decoded = spawnSync('mutool', ['show', path, `pages/${pageIndex + 1}/Contents`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (decoded.status !== 0) throw new Error(decoded.stderr || decoded.stdout);
  const names = [...decoded.stdout.matchAll(/\/([^\s/]+)\s+gs\b/g)].map(match => match[1]);
  const document = await PDFDocument.load(readFileSync(path));
  const resources = document.getPage(pageIndex).node.Resources();
  const states = resources instanceof PDFDict
    ? resources.lookupMaybe(PDFName.of('ExtGState'), PDFDict)
    : undefined;
  return [...new Set(names)].filter(name => !(states instanceof PDFDict) || !states.has(PDFName.of(name)));
}

async function exportPdf(page: Page) {
  // Desktop: Export in the top bar. Phones: inside "More document actions".
  const directButton = page.locator('header.oo-pdf-topbar').getByRole('button', { name: 'Save PDF', exact: true });
  if (await directButton.isVisible().catch(() => false)) {
    await directButton.click();
    return;
  }
  await page.getByRole('button', { name: 'More document actions', exact: true }).click();
  await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
}
async function screenshotEditor(page: Page, name: string) {
  const path = join(OUT_DIR, name);
  // Large PDF sheets extend far outside the fixed editor viewport. Capturing
  // their offscreen bounds produces blank margins, not useful UI evidence.
  await page.screenshot({ path, fullPage: false });
  return path;
}

async function dragAndHold(page: Page, target: Locator, dx: number, dy: number) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 10 });
  return { box: box!, start };
}

async function visualStyle(target: Locator) {
  return target.evaluate((node: HTMLElement) => {
    const content = node.querySelector<HTMLElement>('.oo-pdf-object-content, .oo-pdf-text-inline, img') || node;
    const style = getComputedStyle(content);
    const outer = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const image = node.querySelector<HTMLImageElement>('img');
    return {
      color: style.color,
      opacity: Number(outer.opacity),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      transform: style.transform,
      width: rect.width,
      height: rect.height,
      imageSrcPrefix: image?.src.slice(0, 64) || '',
      imageDisplay: image ? getComputedStyle(image).display : 'missing',
      imageNaturalWidth: image?.naturalWidth || 0,
      imageNaturalHeight: image?.naturalHeight || 0,
    };
  });
}

async function sourceGeometry(target: Locator) {
  return target.evaluate((node: HTMLElement) => ({
    x: parseFloat(node.style.left || '0'),
    y: parseFloat(node.style.top || '0'),
    w: parseFloat(node.style.width || '0'),
    h: parseFloat(node.style.height || '0'),
  }));
}

async function exportedTextObservation(bytes: Buffer | Uint8Array, exactText: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const content = await pdfPage.getTextContent();
    const matches = content.items.filter((item: any) => String(item.str || '') === exactText);
    expect(matches, `unique exported PDF text object for ${JSON.stringify(exactText)}`).toHaveLength(1);
    const item = matches[0];
    return {
      matrix: item.transform.map((value: unknown) => Number(value)),
      width: Number(item.width),
      height: Number(item.height),
      pageHeight: Number(pdfPage.getViewport({ scale: 1 }).height),
    };
  } finally {
    await document.destroy();
  }
}

async function textGeometryInventory(page: Page) {
  return page.locator('.oo-pdf-textbox').evaluateAll(nodes => {
    const inventory: Record<string, Array<{ x: number; y: number; w: number; h: number }>> = {};
    for (const node of nodes) {
      const element = node as HTMLElement;
      const text = element.dataset.sourceText || '';
      if (!text) continue;
      (inventory[text] ||= []).push({
        x: parseFloat(element.style.left || '0'),
        y: parseFloat(element.style.top || '0'),
        w: parseFloat(element.style.width || '0'),
        h: parseFloat(element.style.height || '0'),
      });
    }
    for (const values of Object.values(inventory)) {
      values.sort((left, right) => left.y - right.y || left.x - right.x || left.w - right.w);
    }
    return inventory;
  });
}

async function sourceTextBox(page: Page, needle: string) {
  await expect.poll(() => page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    nodes.some(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text)))
  ), needle), { timeout: 30_000 }).toBe(true);
  const sourceId = await page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    (nodes.find(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text))) as HTMLElement | undefined)
      ?.dataset.sourceId || ''
  ), needle);
  return page.locator(`.oo-pdf-textbox[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
}

async function countCanvasPixelsInBox(page: Page, box: Locator, predicate: 'red' | 'dark') {
  return box.evaluate((node: HTMLElement, expected) => {
    const canvas = node.closest('.oo-pdf-sheet')?.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return 0;
    const canvasRect = canvas.getBoundingClientRect();
    const targetRect = node.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, canvasRect.width);
    const scaleY = canvas.height / Math.max(1, canvasRect.height);
    const x = Math.max(0, Math.floor((targetRect.left - canvasRect.left - 2) * scaleX));
    const y = Math.max(0, Math.floor((targetRect.top - canvasRect.top - 2) * scaleY));
    const width = Math.max(1, Math.min(canvas.width - x, Math.ceil((targetRect.width + 4) * scaleX)));
    const height = Math.max(1, Math.min(canvas.height - y, Math.ceil((targetRect.height + 4) * scaleY)));
    const pixels = canvas.getContext('2d')?.getImageData(x, y, width, height).data;
    if (!pixels) return 0;
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      if (expected === 'red') {
        if (red > 145 && red > green * 1.6 && red > blue * 1.6) count += 1;
      } else if (red < 90 && green < 90 && blue < 90) {
        count += 1;
      }
    }
    return count;
  }, predicate);
}

async function openPlanFreeTextTarget(
  page: Page,
  projectArtifact: string,
  writeImportDiagnostics = false,
) {
  await openRealPdf(page, PLAN_PDF);
  await page.waitForTimeout(3_000);
  const project = await clickAndDownload(
    page,
    () => saveWorkspaceFromSettings(page),
    projectArtifact,
  );
  const projectJson = JSON.parse(project.bytes.toString('utf8'));
  if (writeImportDiagnostics) {
    writeFileSync(
      join(OUT_DIR, 'plan-imported-annotations.json'),
      JSON.stringify(projectJson.docs?.[0]?.annotations || [], null, 2),
    );
    const domInventory = await page.locator('.oo-pdf-object, .oo-pdf-native-object, .oo-pdf-textbox, .oo-pdf-imagebox')
      .evaluateAll(nodes => nodes.map(node => {
        const element = node as HTMLElement;
        return {
          className: element.className,
          text: element.textContent || '',
          dataset: { ...element.dataset },
        };
      }));
    writeFileSync(join(OUT_DIR, 'plan-dom-inventory.json'), JSON.stringify(domInventory, null, 2));
  }

  const annotations = projectJson.docs?.[0]?.annotations || [];
  const textAnnotations = annotations.filter((annotation: any) => annotation.type === 'text');
  const targetIndex = textAnnotations.findIndex((annotation: any) =>
    String(annotation.text || '').includes('VZ 274'));
  expect(targetIndex).toBeGreaterThanOrEqual(0);
  const imported = textAnnotations[targetIndex];
  expect(imported).toMatchObject({
    color: '#000000',
    backgroundColor: '#ffffff',
    borderColor: '#ff0000',
    fontSize: 12,
  });
  await expect(page.locator('.oo-pdf-object.type-text')).toHaveCount(textAnnotations.length, {
    timeout: 30_000,
  });
  const target = page.locator('.oo-pdf-object.type-text').nth(targetIndex);
  await expect(target).toBeVisible({ timeout: 30_000 });
  await target.scrollIntoViewIfNeeded();
  return target;
}

// Each case opens and resets its own workbench. A failure must not suppress
// the remaining independent real-document checks.
async function explicitlyConvertPlanFreeText(page: Page, target: Locator) {
  await target.click();
  await openLayers(page, 'Properties');
  const layer = page.locator('.oo-pdf-layer-item.is-active').filter({ hasText: 'VZ 274' });
  await expect(layer).toHaveCount(1);
  const input = layer.getByRole('textbox', { name: 'Text', exact: true });
  await expect(input).toBeDisabled();
  await expect(layer.getByRole('note').filter({ hasText: 'custom appearance' })).toBeVisible();
  const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await layer.getByText('Make this text editable…', { exact: true }).click();
  const replacementFont = layer.getByRole('combobox', { name: 'Replacement font', exact: true });
  await expect(replacementFont).toBeVisible();
  await chooseInspectorOption(layer, 'Replacement font', 'Helvetica');
  // Opening the explanation or selecting a face cannot mutate the original.
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0)).toBe(revision);
  await layer.getByRole('button', { name: 'Replace appearance and make editable', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
    { timeout: 30_000 }).toBeGreaterThan(revision);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  return layer;
}

test.describe('real PDF live-edit regressions', () => {
  test.beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

  test('imported FreeText keeps its appearance throughout a move gesture', async ({ page }) => {
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    const target = await openPlanFreeTextTarget(
      page,
      'plan-import-inventory',
      true,
    );
    const beforeX = await target.evaluate(node => parseFloat((node as HTMLElement).style.left));
    const before = await visualStyle(target);
    await screenshotEditor(page, 'plan-freetext-before.png');

    await dragAndHold(page, target, 110, 55);
    const during = await visualStyle(target);
    await screenshotEditor(page, 'plan-freetext-during.png');
    expect(during.color).toBe(before.color);
    expect(during.opacity).toBeCloseTo(before.opacity, 5);
    expect(during.fontFamily).toBe(before.fontFamily);
    expect(during.fontSize).toBe(before.fontSize);
    expect(during.fontWeight).toBe(before.fontWeight);
    await page.mouse.up();

    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    const after = await visualStyle(target);
    writeFileSync(
      join(OUT_DIR, 'plan-freetext-transaction.json'),
      JSON.stringify(await page.evaluate(() => (window as any).__fernworkPdfSession?.transactionLog || []), null, 2),
    );
    await screenshotEditor(page, 'plan-freetext-after.png');
    expect(after.color).toBe(before.color);
    expect(after.fontSize).toBe(before.fontSize);
    const movedX = await target.evaluate(node => parseFloat((node as HTMLElement).style.left));
    expect(movedX).toBeGreaterThan(beforeX + 80);

    await page.keyboard.press('Control+z');
    await expect.poll(() => target.evaluate(node => parseFloat((node as HTMLElement).style.left)), { timeout: 30_000 })
      .toBeLessThan(movedX - 80);
    await page.keyboard.press('Control+y');
    await expect.poll(() => target.evaluate(node => parseFloat((node as HTMLElement).style.left)), { timeout: 30_000 })
      .toBeGreaterThan(beforeX + 80);
  });

  test('moved custom FreeText explicitly converts, edits, exports and reopens with its selected appearance', async ({ page }) => {
    test.setTimeout(180_000);
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    const target = await openPlanFreeTextTarget(page, 'plan-edit-reopen-inventory');
    const beforeX = await target.evaluate(node => parseFloat((node as HTMLElement).style.left));
    const beforeMoveRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await dragAndHold(page, target, 110, 55);
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeMoveRevision);
    const movedX = await target.evaluate(node => parseFloat((node as HTMLElement).style.left));
    expect(movedX).toBeGreaterThan(beforeX + 80);

    const originalAppearancePdf = await clickAndDownload(page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'plan-custom-before-conversion');
    const originalAppearance = await planFreeTextAppearance(originalAppearancePdf.bytes);
    const activeLayer = await explicitlyConvertPlanFreeText(page, target);
    const convertedRevision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 }).toBeGreaterThan(convertedRevision);
    await expect(activeLayer.getByRole('textbox', { name: 'Text', exact: true })).toBeDisabled();
    await expect(activeLayer.getByText('Make this text editable…', { exact: true })).toBeVisible();
    const undoneAppearancePdf = await clickAndDownload(page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'plan-custom-conversion-undone');
    expect(await planFreeTextAppearance(undoneAppearancePdf.bytes)).toEqual(originalAppearance);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(activeLayer.getByRole('textbox', { name: 'Text', exact: true })).toBeEnabled({ timeout: 30_000 });
    const beforeTextRevision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    const editedText = 'VZ 274 EDITED';
    await activeLayer.getByRole('textbox', { name: 'Text', exact: true }).fill(editedText);
    await page.keyboard.press('Tab');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeTextRevision);
    const textEditEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.flatMap((transaction: any) => transaction.effects || [])
        .findLast((effect: any) => effect.appearanceUpdate);
    });
    expect(textEditEffect?.appearanceUpdate).toMatchObject({
      appearanceCleared: true,
      borderColorSet: true,
      backgroundColorSet: true,
      appearanceGenerated: true,
    });
    // Keep the edited native ink in view alongside the inspector. Merely
    // "visible" can leave the object occluded behind the Layers panel.
    await target.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
    await expect.poll(() => target.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return !!hit && (node === hit || node.contains(hit));
    })).toBe(true);
    await screenshotEditor(page, 'plan-freetext-edited.png');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-freetext-moved',
    );
    writeFileSync(join(OUT_DIR, 'plan-freetext-edited.pdf'), exported.bytes);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopenedProject = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'plan-freetext-reopened-project',
    );
    const reopenedAnnotations = JSON.parse(reopenedProject.bytes.toString('utf8')).docs?.[0]?.annotations || [];
    writeFileSync(
      join(OUT_DIR, 'plan-freetext-reopened-annotations.json'),
      JSON.stringify(reopenedAnnotations, null, 2),
    );
    const reopened = reopenedAnnotations.filter((annotation: any) =>
      String(annotation.text || '').includes('VZ 274'));
    expect(reopened).toHaveLength(2);
    expect(reopened.some((annotation: any) => annotation.text === editedText)).toBe(true);
    expect(reopened.every((annotation: any) => (
      annotation.color === '#000000' &&
      annotation.backgroundColor === '#ffffff' &&
      annotation.borderColor === '#ff0000' &&
      annotation.fontSize === 12
    ))).toBe(true);
  });

  test('keeps one text identity through move, edit and move-back without touching neighbours', async ({ page }) => {
    test.setTimeout(240_000);
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, PLAN_PDF);

    const originalTitle = privateText('cad-plan', 'company');
    const replacementTitle = privateText('cad-plan', 'companyShort');
    const target = await sourceTextBox(page, originalTitle);
    const targetSourceId = await target.getAttribute('data-source-id');
    expect(targetSourceId).toBeTruthy();
    const neighbour = await sourceTextBox(page, 'Hauptsitz');
    const neighbourNeedles = [
      'Niederlassung',
      'Vorhaben:',
      privateText('cad-plan', 'project'),
      'Maßstab',
      'gezeichnet:',
      'Datum:',
      privateText('cad-plan', 'layer'),
      privateText('cad-plan', 'variant'),
    ];
    const neighbourGeometry = Object.fromEntries(await Promise.all(neighbourNeedles.map(async needle => [
      needle,
      await sourceGeometry(await sourceTextBox(page, needle)),
    ])));
    const originalTarget = await sourceGeometry(target);
    const originalNeighbour = await sourceGeometry(neighbour);
    const originalInventory = await textGeometryInventory(page);
    let revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

    await dragAndHold(page, target, -300, -80);
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    const moved = await sourceGeometry(target);
    expect(moved.x).toBeLessThan(originalTarget.x - 295);
    expect(moved.y).toBeLessThan(originalTarget.y - 75);

    await target.dblclick();
    const editor = target.locator('textarea');
    await expect(editor).toHaveValue(originalTitle);
    await editor.fill(replacementTitle);
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await expect(target).toHaveAttribute('data-current-text', replacementTitle);
    await expect(page.getByRole('status').filter({ hasText: /Applying .*change/ })).toHaveCount(0, {
      timeout: 30_000,
    });

    const editedAt = await sourceGeometry(target);
    await dragAndHold(
      page,
      target,
      originalTarget.x - editedAt.x,
      originalTarget.y - editedAt.y,
    );
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    await expect(page.getByRole('status').filter({ hasText: /Applying .*change/ })).toHaveCount(0, {
      timeout: 30_000,
    });

    const returned = await sourceGeometry(target);
    expect(returned.x).toBeCloseTo(originalTarget.x, 0);
    expect(returned.y).toBeCloseTo(originalTarget.y, 0);
    expect(await sourceGeometry(neighbour)).toEqual(originalNeighbour);

    const identityAudit = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.slice(-3).map((transaction: any) => ({
        revision: transaction.revision,
        effects: (transaction.effects || []).map((effect: any) => ({
          stableId: effect.stableId,
          semanticSourceId: effect.semanticSourceId,
          action: effect.action,
          beforeBounds: effect.beforeBounds,
          afterBounds: effect.afterBounds,
        })),
      }));
    });
    expect(identityAudit).toHaveLength(3);
    expect(identityAudit.every((entry: any) => entry.effects.length >= 1)).toBe(true);
    const stableIds = identityAudit.flatMap((entry: any) =>
      entry.effects.map((effect: any) => effect.stableId));
    expect(new Set(stableIds).size, JSON.stringify(identityAudit, null, 2)).toBe(1);
    expect(identityAudit.flatMap((entry: any) => entry.effects)
      .every((effect: any) => effect.semanticSourceId === targetSourceId)).toBe(true);
    expect(identityAudit[0].effects.some((effect: any) => effect.action === 'object.transform')).toBe(true);
    expect(identityAudit[1].effects.some((effect: any) => effect.action === 'text.replace')).toBe(true);
    expect(identityAudit[2].effects.some((effect: any) => effect.action === 'object.transform')).toBe(true);
    const finalBefore = identityAudit[2].effects.find(
      (effect: any) => effect.action === 'object.transform',
    ).beforeBounds;
    expect(finalBefore.right - finalBefore.left).toBeGreaterThan(200);

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'plan-text-identity-project',
    );
    const textEdits = Object.values(JSON.parse(project.bytes.toString('utf8')).docs?.[0]?.textEdits || {}) as any[];
    const persistedEdit = textEdits.find(edit => edit.text === replacementTitle);
    expect(persistedEdit?.liveStableId).toBe(stableIds[0]);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-text-identity-roundtrip',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopenedTarget = await sourceTextBox(page, replacementTitle);
    const reopenedNeighbour = await sourceTextBox(page, 'Hauptsitz');
    const reopenedTargetGeometry = await sourceGeometry(reopenedTarget);
    expect(Math.abs(reopenedTargetGeometry.x - originalTarget.x)).toBeLessThan(1.5);
    expect(Math.abs(reopenedTargetGeometry.y - originalTarget.y)).toBeLessThan(1.5);
    const reopenedNeighbourGeometry = await sourceGeometry(reopenedNeighbour);
    expect(Math.abs(reopenedNeighbourGeometry.x - originalNeighbour.x)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbourGeometry.y - originalNeighbour.y)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbourGeometry.w - originalNeighbour.w)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbourGeometry.h - originalNeighbour.h)).toBeLessThan(0.75);
    for (const needle of neighbourNeedles) {
      const reopened = await sourceGeometry(await sourceTextBox(page, needle));
      const original = neighbourGeometry[needle];
      expect(Math.abs(reopened.x - original.x), needle).toBeLessThan(0.75);
      expect(Math.abs(reopened.y - original.y), needle).toBeLessThan(0.75);
      expect(Math.abs(reopened.w - original.w), needle).toBeLessThan(0.75);
      expect(Math.abs(reopened.h - original.h), needle).toBeLessThan(0.75);
    }

    const reopenedInventory = await textGeometryInventory(page);
    let invariantRunCount = 0;
    let largestDelta = 0;
    for (const [text, originalRuns] of Object.entries(originalInventory)) {
      if (text === originalTitle || text === replacementTitle) continue;
      const reopenedRuns = reopenedInventory[text];
      if (!reopenedRuns || reopenedRuns.length !== originalRuns.length) continue;
      invariantRunCount += originalRuns.length;
      for (let index = 0; index < originalRuns.length; index += 1) {
        for (const key of ['x', 'y', 'w', 'h'] as const) {
          largestDelta = Math.max(
            largestDelta,
            Math.abs(originalRuns[index][key] - reopenedRuns[index][key]),
          );
        }
      }
    }
    expect(invariantRunCount).toBeGreaterThan(75);
    expect(largestDelta).toBeLessThan(0.75);
  });

  test('ah77 fragmented line is fully replaced after a move and remains movable after reopen', async ({ page }) => {
    test.setTimeout(300_000);
    test.skip(!AH77_PDF || !existsSync(AH77_PDF), MISSING_PRIVATE_PDF);
    await page.setViewportSize({ width: 390, height: 844 });
    await openRealPdf(page, AH77_PDF);

    const originalText = privateText('guideline', 'phrase');
    const replacementText = 'hshhshd';
    const target = await sourceTextBox(page, originalText);
    await target.scrollIntoViewIfNeeded();
    const originalBox = await target.boundingBox();
    expect(originalBox).toBeTruthy();

    let beforeRevision = await page.evaluate(
      () => Number((window as any).__fernworkPdfSession?.revision || 0),
    );
    await dragAndHold(page, target, 18, 85);
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRevision);
    const moveEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.transform');
    });
    expect(moveEffect?.logicalObjectCount).toBe(4);

    beforeRevision = await page.evaluate(
      () => Number((window as any).__fernworkPdfSession?.revision || 0),
    );
    await target.dblclick();
    await target.locator('textarea').fill(replacementText);
    await target.locator('textarea').press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRevision);
    const replaceEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'text.replace');
    });
    expect(replaceEffect?.removedObjectCount).toBe(4);
    expect(replaceEffect?.structuralReplacement).toBe(true);

    const exported = await clickAndDownload(
      page,
      () => exportPdf(page),
      'ah77-fragmented-line-replaced',
    );
    const exportedText = (await extractPdfText(exported.bytes)).replace(/\s+/g, ' ');
    expect(exportedText).toContain(replacementText);
    expect(exportedText).not.toContain(originalText);
    expect(exportedText).not.toContain(privateText('guideline', 'phraseEnd'));

    await uploadPdf(page, exported.path);
    await selectAllObjects(page);
    const reopened = await sourceTextBox(page, replacementText);
    await reopened.scrollIntoViewIfNeeded();
    const reopenedBefore = await reopened.boundingBox();
    expect(reopenedBefore).toBeTruthy();
    beforeRevision = await page.evaluate(
      () => Number((window as any).__fernworkPdfSession?.revision || 0),
    );
    await dragAndHold(page, reopened, 20, 16);
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRevision);
    const reopenedAfter = await reopened.boundingBox();
    expect(reopenedAfter!.x).toBeGreaterThan(reopenedBefore!.x + 13);
    expect(reopenedAfter!.y).toBeGreaterThan(reopenedBefore!.y + 10);
    expect(reopenedAfter!.width).toBeCloseTo(reopenedBefore!.width, 4);
    expect(reopenedAfter!.height).toBeCloseTo(reopenedBefore!.height, 4);
    await page.locator('.oo-pdf-sheet').nth(1).screenshot({
      path: join(OUT_DIR, 'ah77-fragmented-line-after-reopen-move.png'),
    });
  });

  test('explicitly converted FreeText frame resizes and moves without changing font size', async ({ page }) => {
    test.setTimeout(180_000);
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    const target = await openPlanFreeTextTarget(page, 'plan-resize-before-conversion');
    const layer = await explicitlyConvertPlanFreeText(page, target);
    await expect(target).toBeVisible({ timeout: 30_000 });
    await target.scrollIntoViewIfNeeded();
    await target.click();
    // Committed native APs are painted by PDFium, not duplicate DOM glyphs.
    const fontSizeControl = layer.getByRole('textbox', { name: 'Size', exact: true });
    const fontBefore = Number(await fontSizeControl.inputValue());
    expect(fontBefore).toBe(12);
    const frameBefore = await sourceGeometry(target);
    await expect(target.locator('.oo-pdf-resize')).toHaveCount(8);
    const currentRevision = () => page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0));
    const waitForRevision = async (before: number) => expect.poll(currentRevision, {
      timeout: 30_000,
    }).toBeGreaterThan(before);
    const dragHandle = async (handle: string, dx: number, dy: number) => {
      const node = target.locator(`.oo-pdf-resize.${handle}`);
      const box = await node.boundingBox();
      expect(box).toBeTruthy();
      const before = await currentRevision();
      const x = box!.x + box!.width / 2;
      const y = box!.y + box!.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      await page.mouse.up();
      await waitForRevision(before);
    };
    const expectFontSize = async () => expect.poll(async () => Number(await fontSizeControl.inputValue()))
      .toBeCloseTo(fontBefore, 4);

    // A side handle changes only one frame dimension, never the glyph size.
    await dragHandle('e', 90, 0);
    const frameAfterSideResize = await sourceGeometry(target);
    expect(frameAfterSideResize.w).toBeGreaterThan(frameBefore.w + 80);
    expect(frameAfterSideResize.h).toBeCloseTo(frameBefore.h, 4);
    await expectFontSize();

    // Moving an already resized box must preserve both its frame and text
    // properties. A subsequent corner resize still edits only the frame.
    const beforeMoveRevision = await currentRevision();
    await dragAndHold(page, target, 65, 35);
    await page.mouse.up();
    await waitForRevision(beforeMoveRevision);
    const frameAfterMove = await sourceGeometry(target);
    expect(frameAfterMove.x).toBeGreaterThan(frameAfterSideResize.x + 55);
    expect(frameAfterMove.y).toBeGreaterThan(frameAfterSideResize.y + 25);
    expect(frameAfterMove.w).toBeCloseTo(frameAfterSideResize.w, 4);
    expect(frameAfterMove.h).toBeCloseTo(frameAfterSideResize.h, 4);
    await expectFontSize();

    await dragHandle('nw', -35, -25);
    const frameAfterCornerResize = await sourceGeometry(target);
    expect(frameAfterCornerResize.x).toBeLessThan(frameAfterMove.x - 25);
    expect(frameAfterCornerResize.y).toBeLessThan(frameAfterMove.y - 15);
    expect(frameAfterCornerResize.w).toBeGreaterThan(frameAfterMove.w + 25);
    expect(frameAfterCornerResize.h).toBeGreaterThan(frameAfterMove.h + 15);
    await expectFontSize();

    // History is part of the interaction contract: undo/redo restores the
    // frame states without ever turning a frame resize into a font resize.
    let historyRevision = await currentRevision();
    await page.getByRole('button', { name: 'Undo' }).click();
    await waitForRevision(historyRevision);
    await expect.poll(async () => (await sourceGeometry(target)).x).toBeCloseTo(frameAfterMove.x, 4);
    const frameAfterUndo = await sourceGeometry(target);
    expect(frameAfterUndo.x).toBeCloseTo(frameAfterMove.x, 4);
    expect(frameAfterUndo.y).toBeCloseTo(frameAfterMove.y, 4);
    expect(frameAfterUndo.w).toBeCloseTo(frameAfterMove.w, 4);
    expect(frameAfterUndo.h).toBeCloseTo(frameAfterMove.h, 4);
    await expectFontSize();
    historyRevision = await currentRevision();
    await page.getByRole('button', { name: 'Redo' }).click();
    await waitForRevision(historyRevision);
    await expect.poll(async () => (await sourceGeometry(target)).x).toBeCloseTo(frameAfterCornerResize.x, 4);
    const frameAfterRedo = await sourceGeometry(target);
    expect(frameAfterRedo.x).toBeCloseTo(frameAfterCornerResize.x, 4);
    expect(frameAfterRedo.y).toBeCloseTo(frameAfterCornerResize.y, 4);
    expect(frameAfterRedo.w).toBeCloseTo(frameAfterCornerResize.w, 4);
    expect(frameAfterRedo.h).toBeCloseTo(frameAfterCornerResize.h, 4);
    await expectFontSize();

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'plan-freetext-frame-resize-project',
    );
    const annotations = JSON.parse(project.bytes.toString('utf8')).docs?.[0]?.annotations || [];
    const annotation = annotations.find((item: any) => String(item.text || '').includes('VZ 274'));
    expect(annotation.x).toBeCloseTo(frameAfterRedo.x, 2);
    expect(annotation.y).toBeCloseTo(frameAfterRedo.y, 2);
    expect(annotation.w).toBeCloseTo(frameAfterRedo.w, 2);
    expect(annotation.h).toBeCloseTo(frameAfterRedo.h, 2);
    expect(annotation.fontSize).toBeCloseTo(fontBefore, 4);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-freetext-frame-resize-roundtrip',
    );
    expect((await planFreeTextAppearance(exported.bytes)).defaultAppearance).toMatch(/\s12\s+Tf\b/);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-object.type-text').and(page.getByRole('button', { name: /^Text: VZ 274/ })).first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedFrame = await sourceGeometry(reopened);
    await reopened.click();
    await openLayers(page);
    const reopenedLayer = page.locator('.oo-pdf-layer-item.is-active');
    const reopenedText = reopenedLayer.getByRole('textbox', { name: 'Text', exact: true });
    await expect(reopenedText).toHaveValue(/VZ 274/);
    await expect(reopenedText).toBeEnabled({ timeout: 30_000 });
    const reopenedFont = Number(await reopenedLayer.getByRole('textbox', { name: 'Size', exact: true }).inputValue());
    expect(reopenedFrame.x).toBeCloseTo(frameAfterRedo.x, 1);
    expect(reopenedFrame.y).toBeCloseTo(frameAfterRedo.y, 1);
    expect(reopenedFrame.w).toBeCloseTo(frameAfterRedo.w, 1);
    expect(reopenedFrame.h).toBeCloseTo(frameAfterRedo.h, 1);
    expect(reopenedFont).toBeCloseTo(fontBefore, 1);
  });

  test('enforces target lineage and inverse-move invariants across a stateful edit sequence', async ({ page }) => {
    test.setTimeout(180_000);
    await openRealPdf(page, STATEFUL_PDF);

    const target = await sourceTextBox(page, 'ORIGINAL');
    const neighbour = await sourceTextBox(page, 'background must stay continuous after edit');
    const sourceId = await target.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    const neighbourOrigin = await sourceGeometry(neighbour);
    const initialTargetPdf = await exportedTextObservation(readFileSync(STATEFUL_PDF), 'ORIGINAL');
    const initialNeighbourPdf = await exportedTextObservation(
      readFileSync(STATEFUL_PDF),
      'background must stay continuous after edit',
    );
    const expectedMatrix = [...initialTargetPdf.matrix];
    const model = { text: 'ORIGINAL' };
    let previousUiGeometry = await sourceGeometry(target);
    let previousNativeBounds: Record<string, number> | null = null;
    let stableId = '';
    let finalExportPath = '';
    const actions = [
      { type: 'move', dx: 75, dy: 25 },
      { type: 'edit', text: 'ALPHA' },
      { type: 'move', dx: -130, dy: 45 },
      { type: 'edit', text: 'BETA LONGER' },
      { type: 'move', dx: 55, dy: -70 },
      { type: 'move', dx: -40, dy: -20 },
      { type: 'move', dx: 40, dy: 20 },
      { type: 'edit', text: 'GAMMA' },
    ] as const;

    for (const [index, action] of actions.entries()) {
      const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      if (action.type === 'move') {
        await dragAndHold(page, target, action.dx, action.dy);
        await page.mouse.up();
        expectedMatrix[4] += action.dx;
        expectedMatrix[5] -= action.dy;
      } else {
        await target.dispatchEvent('dblclick', { detail: 2 });
        const editor = target.locator('textarea');
        await editor.fill(action.text);
        await editor.press('Control+Enter');
        model.text = action.text;
      }
      await expect.poll(
        () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
        { timeout: 30_000 },
      ).toBeGreaterThan(revision);
      await expect(target).toHaveAttribute('data-current-text', model.text);
      expect(await sourceGeometry(neighbour)).toEqual(neighbourOrigin);

      const effects = await page.evaluate(() => {
        const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
        return transactions.at(-1)?.effects || [];
      });
      const objectEffects = effects.filter((effect: any) => effect.stableId);
      expect(objectEffects).toHaveLength(1);
      const effect = objectEffects[0];
      expect(effect.semanticSourceId).toBe(sourceId);
      if (!stableId) stableId = String(effect.stableId);
      expect(effect.stableId, `action ${index + 1} changed identity`).toBe(stableId);
      // A coalesced gesture starts from the acknowledged PDFium descriptor.
      // Its matrix components are float32 values, so compare them at the same
      // precision as the native bounds lineage asserted below.
      expect(Number(effect.afterMatrix?.e), `action ${index + 1} native baseline x`)
        .toBeCloseTo(expectedMatrix[4], 4);
      expect(Number(effect.afterMatrix?.f), `action ${index + 1} native baseline y`)
        .toBeCloseTo(expectedMatrix[5], 4);

      const beforeBounds = effect.beforeBounds as Record<string, number>;
      const afterBounds = effect.afterBounds as Record<string, number>;
      const boundKeys = ['left', 'bottom', 'right', 'top'] as const;
      expect(boundKeys.every(key => Number.isFinite(beforeBounds?.[key])),
        `action ${index + 1} native before bounds`).toBe(true);
      expect(boundKeys.every(key => Number.isFinite(afterBounds?.[key])),
        `action ${index + 1} native after bounds`).toBe(true);
      if (previousNativeBounds) {
        for (const key of boundKeys) {
          expect(beforeBounds[key], `action ${index + 1} native ${key} lineage`)
            .toBeCloseTo(previousNativeBounds[key], 4);
        }
      }

      const targetGeometry = await sourceGeometry(target);
      if (action.type === 'move') {
        // Movement deliberately preserves the current extractor's UI box. Check
        // its relative translation and validate the PDFium glyph box separately.
        expect(targetGeometry.x, `action ${index + 1} UI move x`)
          .toBeCloseTo(previousUiGeometry.x + action.dx, 4);
        expect(targetGeometry.y, `action ${index + 1} UI move y`)
          .toBeCloseTo(previousUiGeometry.y + action.dy, 4);
        expect(targetGeometry.w, `action ${index + 1} UI move width`)
          .toBeCloseTo(previousUiGeometry.w, 4);
        expect(targetGeometry.h, `action ${index + 1} UI move height`)
          .toBeCloseTo(previousUiGeometry.h, 4);
        expect(afterBounds.left - beforeBounds.left, `action ${index + 1} native glyph move x`)
          .toBeCloseTo(action.dx, 4);
        expect(afterBounds.right - beforeBounds.right, `action ${index + 1} native glyph move right`)
          .toBeCloseTo(action.dx, 4);
        expect(afterBounds.bottom - beforeBounds.bottom, `action ${index + 1} native glyph move y`)
          .toBeCloseTo(-action.dy, 4);
        expect(afterBounds.top - beforeBounds.top, `action ${index + 1} native glyph move top`)
          .toBeCloseTo(-action.dy, 4);
      } else {
        // A replacement adopts the post-commit PDFium inspection bounds.
        const nativeGeometry = {
          x: Number(afterBounds.left),
          y: initialTargetPdf.pageHeight - Number(afterBounds.top),
          w: Number(afterBounds.right) - Number(afterBounds.left),
          h: Number(afterBounds.top) - Number(afterBounds.bottom),
        };
        expect(targetGeometry.x, `action ${index + 1} replacement glyph-box x`)
          .toBeCloseTo(nativeGeometry.x, 2);
        expect(targetGeometry.y, `action ${index + 1} replacement glyph-box y`)
          .toBeCloseTo(nativeGeometry.y, 2);
        expect(targetGeometry.w, `action ${index + 1} replacement glyph-box width`)
          .toBeCloseTo(nativeGeometry.w, 2);
        expect(targetGeometry.h, `action ${index + 1} replacement glyph-box height`)
          .toBeCloseTo(nativeGeometry.h, 2);
      }
      previousUiGeometry = targetGeometry;
      previousNativeBounds = { ...afterBounds };

      // Export without reopening so the original source-bound DOM locator stays
      // stable. PDF.js independently verifies the serialized text matrix.
      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `stateful-text-lineage-action-${index + 1}`,
      );
      finalExportPath = exported.path;
      const exportedTarget = await exportedTextObservation(exported.bytes, model.text);
      expect(exportedTarget.matrix).toHaveLength(6);
      for (let component = 0; component < 6; component += 1) {
        expect(exportedTarget.matrix[component], `action ${index + 1} exported matrix[${component}]`)
          .toBeCloseTo(expectedMatrix[component], 4);
      }
      const exportedNeighbour = await exportedTextObservation(
        exported.bytes,
        'background must stay continuous after edit',
      );
      for (let component = 0; component < 6; component += 1) {
        expect(exportedNeighbour.matrix[component], `action ${index + 1} neighbour matrix[${component}]`)
          .toBeCloseTo(initialNeighbourPdf.matrix[component], 4);
      }
      expect(exportedNeighbour.width, `action ${index + 1} neighbour width`)
        .toBeCloseTo(initialNeighbourPdf.width, 4);
      expect(exportedNeighbour.height, `action ${index + 1} neighbour height`)
        .toBeCloseTo(initialNeighbourPdf.height, 4);
      await expect(target).toHaveAttribute('data-source-id', sourceId!);
    }

    expect(expectedMatrix[4]).toBeCloseTo(initialTargetPdf.matrix[4], 6);
    expect(expectedMatrix[5]).toBeCloseTo(initialTargetPdf.matrix[5], 6);
    expect(finalExportPath).toBeTruthy();
    await uploadPdf(page, finalExportPath);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = await sourceTextBox(page, model.text);
    await expect(reopened).toHaveAttribute('data-current-text', model.text);
    const reopenedGeometry = await sourceGeometry(reopened);
    expect(Math.abs(reopenedGeometry.x - previousUiGeometry.x)).toBeLessThan(1.5);
    expect(Math.abs(reopenedGeometry.y - previousUiGeometry.y)).toBeLessThan(1.5);
    // Do not compare the derived width/height across extractors: live
    // inspection uses PDFium ink bounds, while a freshly reopened document is
    // initially indexed by PDF.js loose glyph bounds. The primitive linear
    // matrix was asserted after every operation above; x/y ensure the reopened
    // selectable object still resolves at the committed page position.
    const reopenedNeighbour = await sourceGeometry(
      await sourceTextBox(page, 'background must stay continuous after edit'),
    );
    expect(Math.abs(reopenedNeighbour.x - neighbourOrigin.x)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbour.y - neighbourOrigin.y)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbour.w - neighbourOrigin.w)).toBeLessThan(0.75);
    expect(Math.abs(reopenedNeighbour.h - neighbourOrigin.h)).toBeLessThan(0.75);
  });

  test('transparent sign image moves as one image and survives export/reopen', async ({ page }) => {
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, PLAN_PDF);

    // This fixture's masked sign is PDFium object 4676. A lazy preview is
    // absent at rest; identify the actual native object, then test its pixels.
    const target = page.locator('.oo-pdf-imagebox[data-object-index="4676"]');
    await expect(target).toBeVisible({ timeout: 30_000 });
    await target.scrollIntoViewIfNeeded();
    const targetBox = await target.boundingBox();
    expect(targetBox).toBeTruthy();
    const hitStack = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).map(node => ({
      tag: node.tagName,
      className: (node as HTMLElement).className,
      sourceId: (node as HTMLElement).dataset?.sourceId || '',
      objectType: (node as HTMLElement).dataset?.objectType || '',
    })), {
      x: targetBox!.x + targetBox!.width / 2,
      y: targetBox!.y + targetBox!.height / 2,
    });
    writeFileSync(join(OUT_DIR, 'plan-image-hit-stack.json'), JSON.stringify(hitStack, null, 2));
    await expect(target.locator('.oo-pdf-image-preview')).toHaveCount(0);
    const beforeGeometry = await sourceGeometry(target);
    const beforeSourceId = await target.getAttribute('data-source-id');
    await screenshotEditor(page, 'plan-image-before.png');
    await dragAndHold(page, target, 130, 70);
    expect(await target.getAttribute('data-source-id')).toBe(beforeSourceId);
    await expect(target).toHaveClass(/is-selected/);
    await screenshotEditor(page, 'plan-image-during.png');
    await expect(page.locator('.oo-pdf-image-cover')).toHaveCount(0);
    await page.mouse.up();

    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await expect.poll(
      () => page.evaluate(() => Boolean((window as any).__fernworkLastPdfApplyReport)),
      { timeout: 30_000 },
    ).toBe(true);
    const applyReport = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
    expect(applyReport?.operations?.[0]?.mutationMode).toBe('pdfium-transform-page-object');
    const movedProject = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'plan-transparent-image-project',
    );
    const movedProjectJson = JSON.parse(movedProject.bytes.toString('utf8'));
    const imageEdits = Object.values(movedProjectJson.docs?.[0]?.imageEdits || {}) as any[];
    expect(imageEdits).toHaveLength(1);
    expect(imageEdits[0].dataUrl).toBeFalsy();
    expect(imageEdits[0].previewDataUrl).toBeFalsy();
    expect(imageEdits[0].liveCommitted).toBeTruthy();
    await expect(target.locator('img')).toHaveCount(0);
    const movedGeometry = await sourceGeometry(target);
    expect(movedGeometry.x).toBeGreaterThan(beforeGeometry.x);
    expect(movedGeometry.y).toBeGreaterThan(beforeGeometry.y);
    await screenshotEditor(page, 'plan-image-after.png');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-transparent-image-moved',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    await selectAllObjects(page);
    await expect(target).toBeVisible({ timeout: 30_000 });
    const reopenedGeometry = await sourceGeometry(target);
    for (const key of ['x', 'y', 'w', 'h'] as const) expect(reopenedGeometry[key]).toBeCloseTo(movedGeometry[key], 1);
    await screenshotEditor(page, 'plan-image-reopened.png');
  });

  test('keeps all 12 plan image instances independently addressable and moves explicitly selected twins together', async ({ page }) => {
    // This corpus case performs 12 separate native edits plus twin/bulk history
    // and cold reopen. Keep each operation's deadline; allow the whole sequence.
    test.setTimeout(360_000);
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, PLAN_PDF);

    const images = page.locator('.oo-pdf-imagebox');
    await expect(images).toHaveCount(12, { timeout: 30_000 });
    const paintedSourceCopies = await images.evaluateAll(nodes => nodes.filter(node => {
      const image = node.querySelector('img');
      return image && getComputedStyle(image).display !== 'none';
    }).length);
    expect(paintedSourceCopies).toBe(0);
    const inventory = await images.evaluateAll(nodes => nodes.map(node => {
      const element = node as HTMLElement;
      return {
        sourceId: element.dataset.sourceId || '',
        objectId: element.dataset.objectId || '',
        objectIndex: Number(element.dataset.objectIndex),
        geometry: [element.style.left, element.style.top, element.style.width, element.style.height].join('|'),
      };
    }));
    expect(new Set(inventory.map(item => item.sourceId)).size).toBe(12);
    expect(new Set(inventory.map(item => item.objectId)).size).toBe(12);
    expect(inventory.every(item => item.objectId && Number.isInteger(item.objectIndex))).toBe(true);

    const coincidentGroups = Object.values(inventory.reduce<Record<string, typeof inventory>>((groups, item) => {
      (groups[item.geometry] ||= []).push(item);
      return groups;
    }, {})).filter(group => group.length > 1);
    expect(coincidentGroups).toHaveLength(1);
    expect(coincidentGroups[0].map(item => item.objectIndex).sort((a, b) => a - b)).toEqual([4611, 4672]);

    // This case isolates the two coincident images. The real plan also has a
    // path at that point; do not mislabel a correct mixed-type 3-item hit stack.
    await setSelectableType(page, 'Paths', false);
    await expect(await selectableTypeState(page, 'Paths')).toBe(false);
    const twins = page.locator('.oo-pdf-imagebox[data-object-index="4611"], .oo-pdf-imagebox[data-object-index="4672"]');
    await twins.first().scrollIntoViewIfNeeded();
    const overlap = await twins.first().boundingBox();
    expect(overlap).toBeTruthy();
    const hit = { x: overlap!.x + overlap!.width / 2, y: overlap!.y + overlap!.height / 2 };
    await page.mouse.click(hit.x, hit.y);
    const firstSelectedId = await page.locator('.oo-pdf-imagebox.is-selected').getAttribute('data-object-id');
    // The next object at this point: Alt+click (PDF-A17).
    await page.keyboard.down('Alt');
    await page.mouse.click(hit.x, hit.y);
    await page.keyboard.up('Alt');
    const secondSelected = page.locator('.oo-pdf-imagebox.is-selected');
    await expect(secondSelected).not.toHaveAttribute('data-object-id', firstSelectedId || '');
    const secondSelectedId = await secondSelected.getAttribute('data-object-id');
    expect(firstSelectedId).toBeTruthy();
    expect(secondSelectedId).toBeTruthy();
    expect(secondSelectedId).not.toBe(firstSelectedId);
    await expect(page.locator('.oo-pdf-stack-chip .oo-ui-stack-count')).toHaveText('2 / 2');

    const twinBefore = await sourceGeometry(page.locator(`.oo-pdf-imagebox[data-object-id="${firstSelectedId}"]`));
    const selectedBefore = await secondSelected.evaluate(node => parseFloat((node as HTMLElement).style.left));
    const selectedBox = await secondSelected.boundingBox();
    const revisionBeforeTwinMove = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.mouse.move(selectedBox!.x + selectedBox!.width / 2, selectedBox!.y + selectedBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(selectedBox!.x + selectedBox!.width / 2 + 42, selectedBox!.y + selectedBox!.height / 2 + 18, { steps: 6 });
    await page.mouse.up();
    // Intentionally nudge before the slower post-drag page inspection has
    // settled. An older reconciliation must not overwrite this newer move.
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
      timeout: 30_000,
    }).toBeGreaterThanOrEqual(revisionBeforeTwinMove + 2);
    await expect.poll(() => secondSelected.evaluate(node => parseFloat((node as HTMLElement).style.left)))
      .toBeGreaterThan(selectedBefore + 42.5);
    const stackedTwin = page.locator(`.oo-pdf-imagebox[data-object-id="${firstSelectedId}"]`);
    expect(await sourceGeometry(stackedTwin)).toEqual(twinBefore);

    // Select both explicitly. This is one bulk native transaction, and Undo
    // restores both while preserving the earlier independent movement.
    await secondSelected.focus();
    await stackedTwin.click({ modifiers: ['Shift'], position: { x: 2, y: 2 } });
    await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
    const pair = page.locator('.oo-pdf-imagebox.is-selected');
    await expect(pair).toHaveCount(2);
    const pairBefore = await pair.evaluateAll(nodes => nodes.map(node => ({
      id: (node as HTMLElement).dataset.objectId,
      x: parseFloat((node as HTMLElement).style.left),
      y: parseFloat((node as HTMLElement).style.top),
    })));
    const pairRevision = await page.evaluate(() => (window as any).__fernworkPdfSession.revision);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession.revision))
      .toBe(pairRevision + 1);
    for (const item of pairBefore) {
      const actual = await sourceGeometry(page.locator(`.oo-pdf-imagebox[data-object-id="${item.id}"]`));
      expect(actual.x).toBeCloseTo(item.x + 1, 2);
      expect(actual.y).toBeCloseTo(item.y, 2);
    }
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession.revision)).toBe(pairRevision + 2);
    for (const item of pairBefore) {
      const image = page.locator(`.oo-pdf-imagebox[data-object-id="${item.id}"]`);
      // Native revision advances before the corresponding React Undo refresh.
      // Assert its actual settled geometry rather than sampling that boundary.
      await expect.poll(async () => (await sourceGeometry(image)).x).toBeCloseTo(item.x, 2);
      await expect.poll(async () => (await sourceGeometry(image)).y).toBeCloseTo(item.y, 2);
    }

    // Exercise identity-based movement for every image object in the file.
    for (const item of inventory) {
      const image = page.locator(`.oo-pdf-imagebox[data-object-id="${item.objectId}"]`);
      await image.focus();
      const before = await image.evaluate(node => parseFloat((node as HTMLElement).style.left));
      const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
      await image.press('ArrowRight');
      await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
        timeout: 30_000,
      }).toBeGreaterThan(revision);
      await expect.poll(() => image.evaluate(node => parseFloat((node as HTMLElement).style.left)))
        .toBeGreaterThan(before + 0.5);
    }

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'plan-all-images-project',
    );
    const imageEdits = Object.values(JSON.parse(project.bytes.toString('utf8')).docs?.[0]?.imageEdits || {}) as any[];
    expect(imageEdits).toHaveLength(12);
    expect(new Set(imageEdits.map(edit => edit.objectId)).size).toBe(12);
    expect(imageEdits.every(edit => edit.liveCommitted && !edit.dataUrl && !edit.previewDataUrl)).toBe(true);

    const transactionLog = await page.evaluate(() => (window as any).__fernworkPdfSession?.transactionLog || []);
    const lastImageMove = [...transactionLog].reverse().find((transaction: any) =>
      transaction.effects?.some((effect: any) => effect.typeName === 'image'));
    expect(lastImageMove?.effects?.map((effect: any) => effect.action)).toEqual(['object.transform']);

    let revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 })
      .toBeGreaterThan(revision);
    revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 })
      .toBeGreaterThan(revision);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-all-images-moved',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(12, { timeout: 30_000 });
    const reopenedObjectIds = await page.locator('.oo-pdf-imagebox').evaluateAll(nodes =>
      nodes.map(node => (node as HTMLElement).dataset.objectId || ''));
    expect(new Set(reopenedObjectIds).size).toBe(12);
  });

  test('edits a path after moving it and keeps the path controls viewport-pinned', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, PLAN_PDF);

    await setSelectableType(page, 'Paths', true);
    const pathCandidates = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect.poll(() => pathCandidates.count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const pathSourceId = await pathCandidates.evaluateAll(nodes => {
      const candidates = nodes.map(node => {
        const element = node as HTMLElement;
        const width = parseFloat(element.style.width || '0');
        const height = parseFloat(element.style.height || '0');
        return { sourceId: element.dataset.sourceId || '', area: width * height, width, height };
      });
      return candidates
        .filter(item => item.sourceId && item.width >= 8 && item.height >= 8 && item.width <= 500 && item.height <= 500)
        .sort((left, right) => left.area - right.area)[0]?.sourceId || candidates[0]?.sourceId || '';
    });
    expect(pathSourceId).toBeTruthy();
    const path = page.locator(`.oo-pdf-native-object[data-source-id="${pathSourceId}"]`);
    const objectIndex = await path.getAttribute('data-object-index');
    expect(objectIndex).toBeTruthy();
    await path.scrollIntoViewIfNeeded();
    await path.focus();
    await expect(path).toHaveClass(/is-selected/);
    const leftBefore = await path.evaluate(node => parseFloat((node as HTMLElement).style.left));
    // Where on the page the path sits: handles are only rendered for the
    // visible part of a page, so the reopened copy is scrolled there first.
    const pathPagePosition = await path.evaluate(node => {
      const rect = (node as HTMLElement).getBoundingClientRect();
      const surface = (node.closest('.oo-pdf-page-surface') as HTMLElement).getBoundingClientRect();
      return {
        x: (rect.left + rect.width / 2 - surface.left) / surface.width,
        y: (rect.top + rect.height / 2 - surface.top) / surface.height,
      };
    });
    const revisionBeforeMove = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    const pathBox = await path.boundingBox();
    expect(pathBox).toBeTruthy();
    const pointerBase = {
      pointerId: 141,
      pointerType: 'mouse',
      isPrimary: true,
      clientX: pathBox!.x + pathBox!.width / 2,
      clientY: pathBox!.y + pathBox!.height / 2,
    };
    await path.dispatchEvent('pointerdown', { ...pointerBase, buttons: 1 });
    await path.dispatchEvent('pointermove', {
      ...pointerBase,
      clientX: pointerBase.clientX + 36,
      clientY: pointerBase.clientY + 18,
      buttons: 1,
    });
    await path.dispatchEvent('pointerup', {
      ...pointerBase,
      clientX: pointerBase.clientX + 36,
      clientY: pointerBase.clientY + 18,
      buttons: 0,
    });
    // Reproduce the historical lost-update race by nudging immediately after
    // pointerup, before the drag's asynchronous PDFium inspection completes.
    await path.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
      timeout: 30_000,
    }).toBeGreaterThanOrEqual(revisionBeforeMove + 2);
    await expect.poll(() => path.evaluate(node => parseFloat((node as HTMLElement).style.left)))
      .toBeGreaterThan(leftBefore + 36.5);

    const editPath = page.getByRole('button', { name: 'Edit path points' });
    await expect(editPath).toBeVisible();
    await editPath.click();
    const editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    // Since the one-editor merge (0d0653b0a) the path actions are the mini toolbar at the object, portaled out of the
    // isolation dialog; it is placed in the viewport, not pinned with position: fixed.
    const toolbar = page.getByRole('toolbar', { name: 'Edit path', exact: true });
    await expect(editor).toBeVisible();
    await expect(toolbar).toBeVisible();
    const assertToolbarInViewport = async () => {
      const result = await toolbar.evaluate(node => {
        const rect = (node as HTMLElement).getBoundingClientRect();
        return {
          top: rect.top,
          bottom: rect.bottom,
          viewportHeight: window.innerHeight,
          position: getComputedStyle(node).position,
          background: getComputedStyle(node).backgroundColor,
          accent: getComputedStyle(node.closest('.oo-pdf-shell') as HTMLElement).getPropertyValue('--pdf-accent').trim(),
        };
      });
      expect(result.top).toBeGreaterThanOrEqual(0);
      expect(result.bottom).toBeLessThanOrEqual(result.viewportHeight);
      expect(result.background).not.toBe('rgba(255, 255, 255, 0.97)');
      // The accent is the host's (--pdf-host-accent = the site's --accent-fill since 09552c6a5), no fixed PDF grey.
    };
    await assertToolbarInViewport();

    const viewport = page.locator('.oo-pdf-viewport');
    await viewport.evaluate((node: HTMLElement) => {
      node.scrollLeft += 600;
      node.scrollTop += 220;
      node.dispatchEvent(new Event('scroll'));
    });
    await assertToolbarInViewport();

    const bounds = editor.locator('.oo-pdf-path-editor-bounds');
    const anchors = editor.locator('.oo-pdf-path-point');
    await expect.poll(() => anchors.count()).toBeGreaterThan(1);
    const geometry = await editor.evaluate(node => {
      const boundsNode = node.querySelector('.oo-pdf-path-editor-bounds') as HTMLElement;
      const rect = boundsNode.getBoundingClientRect();
      return {
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        points: [...node.querySelectorAll('.oo-pdf-path-point')].map(point => {
          const pointRect = (point as HTMLElement).getBoundingClientRect();
          return { x: pointRect.left + pointRect.width / 2, y: pointRect.top + pointRect.height / 2 };
        }),
      };
    });
    expect(geometry.points.every(point => (
      point.x >= geometry.rect.left - 3 && point.x <= geometry.rect.right + 3 &&
      point.y >= geometry.rect.top - 3 && point.y <= geometry.rect.bottom + 3
    ))).toBe(true);

    const anchor = editor.locator('.oo-pdf-path-point.is-anchor').first();
    await expect(anchor).toBeVisible();
    const pointBefore = await anchor.getAttribute('style');
    await anchor.focus();
    await anchor.press('ArrowRight');
    await expect.poll(() => anchor.getAttribute('style')).not.toBe(pointBefore);
    const editedPointPosition = await anchor.evaluate(node => {
      const pointRect = (node as HTMLElement).getBoundingClientRect();
      const surface = node.closest('.oo-pdf-page-surface') as HTMLElement;
      const surfaceRect = surface.getBoundingClientRect();
      return {
        x: (pointRect.left + pointRect.width / 2 - surfaceRect.left) / surfaceRect.width,
        y: (pointRect.top + pointRect.height / 2 - surfaceRect.top) / surfaceRect.height,
      };
    });
    const revisionBeforeApply = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await toolbar.getByRole('button', { name: 'Apply path' }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), {
      timeout: 30_000,
    }).toBeGreaterThan(revisionBeforeApply);
    await expect(bounds).toHaveCount(0);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'plan-path-moved-and-point-edited',
    );
    const poppler = spawnSync('pdftoppm', [
      '-png',
      '-f', '1',
      '-singlefile',
      '-r', '12',
      exported.path,
      testInfo.outputPath('plan-path-poppler-render'),
    ], { encoding: 'utf8' });
    expect(poppler.error).toBeFalsy();
    expect(poppler.status, poppler.stderr || poppler.stdout).toBe(0);
    // This original references unembedded Symbol/ArialUnicode, which this
    // Windows Poppler installation already warns about before any mutation.
    // Require the exact same reader diagnostics, never waive new export errors.
    const originalPoppler = spawnSync('pdftoppm', [
      '-png', '-f', '1', '-singlefile', '-r', '12', PLAN_PDF,
      testInfo.outputPath('plan-path-original-poppler-render'),
    ], { encoding: 'utf8' });
    expect(originalPoppler.error).toBeFalsy();
    expect(originalPoppler.status, originalPoppler.stderr || originalPoppler.stdout).toBe(0);
    expect(poppler.stderr).toBe(originalPoppler.stderr);
    expect(await unresolvedPageExtGStates(exported.path)).toEqual([]);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    await page.locator('.oo-pdf-viewport').evaluate((node: HTMLElement, position) => {
      const surface = node.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect();
      const viewport = node.getBoundingClientRect();
      node.scrollLeft += surface.left + position.x * surface.width - (viewport.left + viewport.width / 2);
      node.scrollTop += surface.top + position.y * surface.height - (viewport.top + viewport.height / 2);
    }, pathPagePosition);
    const reopenedPath = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-object-index="${objectIndex}"]`,
    );
    await reopenedPath.scrollIntoViewIfNeeded();
    await reopenedPath.focus();
    await expect(reopenedPath).toHaveClass(/is-selected/);
    await expect.poll(() => reopenedPath.evaluate(node => parseFloat((node as HTMLElement).style.left)))
      .toBeGreaterThan(leftBefore + 36.5);
    await page.getByRole('button', { name: 'Edit path points' }).click();
    const reopenedEditor = page.getByRole('dialog', { name: 'Path isolation editor' });
    const reopenedAnchor = reopenedEditor.locator('.oo-pdf-path-point.is-anchor').first();
    await expect(reopenedAnchor).toBeVisible();
    const reopenedPointPosition = await reopenedAnchor.evaluate(node => {
      const pointRect = (node as HTMLElement).getBoundingClientRect();
      const surface = node.closest('.oo-pdf-page-surface') as HTMLElement;
      const surfaceRect = surface.getBoundingClientRect();
      return {
        x: (pointRect.left + pointRect.width / 2 - surfaceRect.left) / surfaceRect.width,
        y: (pointRect.top + pointRect.height / 2 - surfaceRect.top) / surfaceRect.height,
      };
    });
    // PDF number serialization may round by a sub-pixel amount on this
    // 5,000-point-wide page; the actual page-relative anchor must survive.
    expect(Math.abs(reopenedPointPosition.x - editedPointPosition.x)).toBeLessThan(0.0003);
    expect(Math.abs(reopenedPointPosition.y - editedPointPosition.y)).toBeLessThan(0.0003);
    await page.getByRole('toolbar', { name: 'Edit path', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
  });

  test('moving letter text never creates a duplicate and editor metrics remain faithful', async ({ page }) => {
    test.skip(!existsSync(LETTER_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, LETTER_PDF);

    const target = await sourceTextBox(page, privateText('office-letter', 'topic'));
    await target.scrollIntoViewIfNeeded();
    const sourceId = await target.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    const before = await visualStyle(target);
    await screenshotEditor(page, 'letter-text-before.png');

    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toBeVisible();
    await expect(editor.locator('xpath=..')).toHaveAttribute('data-source-id', sourceId!);
    const editorMetrics = await editor.evaluate((node: HTMLTextAreaElement) => {
      const style = getComputedStyle(node);
      return {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        transform: style.transform,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      };
    });
    expect(editorMetrics.fontFamily).toBe(before.fontFamily);
    expect(editorMetrics.fontSize).toBe(before.fontSize);
    expect(editorMetrics.fontWeight).toBe(before.fontWeight);
    expect(editorMetrics.scrollWidth).toBeLessThanOrEqual(editorMetrics.clientWidth + 6);
    expect(editorMetrics.scrollHeight).toBeLessThanOrEqual(editorMetrics.clientHeight + 6);
    await editor.press('Escape');

    await dragAndHold(page, target, 150, 65);
    // While held, the moved text is PDFium's composition (native-drag-composition.js), not a DOM snapshot and cover.
    await screenshotEditor(page, 'letter-text-during.png');
    await page.mouse.up();
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await expect(target.locator('.oo-pdf-text-snapshot')).toHaveCount(0);
    await expect(page.locator(`.oo-pdf-text-cover[data-source-id="${sourceId}"]`)).toHaveCount(0);
    await screenshotEditor(page, 'letter-text-after.png');

    await expect(page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`)).toHaveCount(1);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'letter-text-moved-once',
    );
    const exportedText = (await extractPdfText(exported.bytes)).replace(/\s+/g, ' ');
    expect(exportedText.match(new RegExp(privateText('office-letter', 'topic'), 'g')) || []).toHaveLength(1);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    await screenshotEditor(page, 'letter-text-reopened.png');
  });

  test('commits source-text color, size and font family to PDFium and survives reopen', async ({ page }) => {
    test.skip(!existsSync(LETTER_PDF), MISSING_PRIVATE_PDF);
    await openRealPdf(page, LETTER_PDF);

    const target = await sourceTextBox(page, privateText('office-letter', 'topic'));
    await target.scrollIntoViewIfNeeded();
    const beforeBox = await target.boundingBox();
    expect(beforeBox).toBeTruthy();
    expect(await countCanvasPixelsInBox(page, target, 'dark')).toBeGreaterThan(8);

    await target.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: privateText('office-letter', 'topic') }).first();
    await expect(layer).toBeVisible();
    if (!await layer.locator('.oo-pdf-layer-details').isVisible()) {
      await layer.locator('.oo-pdf-layer-row').click();
    }
    const details = layer.locator('.oo-pdf-layer-details');
    const size = details.getByLabel('Size', { exact: true });
    const color = details.getByLabel('Color');
    const font = details.getByRole('combobox', { name: 'Font', exact: true });
    const initialSize = Number(await size.inputValue());
    let revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

    await color.fill('#d7191c');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

    const targetSize = Math.max(initialSize + 5, Math.round(initialSize * 1.45));
    await size.fill(String(targetSize));
    await size.press('Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

    await chooseInspectorOption(details, 'Font', 'Courier');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(revision);
    await expect.poll(() => countCanvasPixelsInBox(page, target, 'red'), { timeout: 30_000 })
      .toBeGreaterThan(8);
    await screenshotEditor(page, 'letter-text-style-after.png');

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'letter-text-style-project',
    );
    const projectJson = JSON.parse(project.bytes.toString('utf8'));
    const edits = Object.values(projectJson.docs?.[0]?.textEdits || {}) as any[];
    const styled = edits.find(edit => String(edit.text || edit.sourceText || '').includes(privateText('office-letter', 'topic')));
    expect(styled).toMatchObject({
      color: '#d7191c',
      colorOverride: true,
      fontSizeOverride: true,
      fontKey: 'courier',
      fontOverride: true,
    });

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'letter-text-style',
    );
    writeFileSync(join(OUT_DIR, 'letter-text-style.pdf'), exported.bytes);
    // Font size is a PDF text primitive. The ink/selection height may shrink
    // when Arial is replaced by Courier, whose glyph metrics are different.
    const structuredText = spawnSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', exported.path], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(structuredText.status, structuredText.stderr || structuredText.error?.message).toBe(0);
    const exportedStyles = await page.evaluate(({ xml, topic }) => {
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      if (document.querySelector('parsererror')) throw new Error('Invalid MuPDF structured text.');
      return [...document.querySelectorAll('font')].map(font => {
        const chars = [...font.querySelectorAll('char')];
        return {
          name: font.getAttribute('name'),
          size: Number(font.getAttribute('size')),
          text: chars.map(char => char.getAttribute('c') || '').join(''),
          colors: [...new Set(chars.map(char => char.getAttribute('color')))],
        };
      }).filter(font => font.text === topic);
    }, { xml: structuredText.stdout, topic: privateText('office-letter', 'topic') });
    expect(exportedStyles).toHaveLength(1);
    expect(exportedStyles[0].name).toBe('Courier');
    // The size is a scale of the text's own: PDFium writes it with seven digits (15.549999).
    expect(exportedStyles[0].size).toBeCloseTo(targetSize, 5);
    expect(exportedStyles[0].colors).toEqual(['#d7191c']);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = await sourceTextBox(page, privateText('office-letter', 'topic'));
    expect(await page.locator('.oo-pdf-textbox').evaluateAll((nodes, topic) => nodes.filter(node => (
      ((node as HTMLElement).dataset.sourceText || '').includes(topic)
    )).length, privateText('office-letter', 'topic'))).toBe(1);
    const reopenedBox = await reopened.boundingBox();
    expect(reopenedBox).toBeTruthy();
    await expect.poll(() => countCanvasPixelsInBox(page, reopened, 'red'), { timeout: 30_000 })
      .toBeGreaterThan(8);
    await reopened.click();
    if (!await page.locator('.oo-pdf-inspector').isVisible()) {
      await openLayers(page);
    }
    const reopenedLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: privateText('office-letter', 'topic') }).first();
    // The field is "Size" until the text's formatting is read, then the one of the formatted text ("Rich text size"): the user sees one field.
    await expect(reopenedLayer.getByLabel(/^(Size|Rich text size)$/u)).toHaveValue(String(targetSize));
    await screenshotEditor(page, 'letter-text-style-reopened.png');
  });

  for (const variant of pdfVariants('processing-report')) {
  test(`replaces a selected word in a Chromium CID title without retaining the old glyphs${variant.suffix}`, async ({ page }, info) => {
    await openRealPdf(page, await variant.open(page, info));

    const originalTitle = variant.generated ? 'Annual Review Project' : 'Untitled PhotoLab Project';
    const replacementTitle = originalTitle.replace('Project', 'Revised');
    const target = await sourceTextBox(page, originalTitle);
    await target.scrollIntoViewIfNeeded();
    await screenshotEditor(page, 'report-title-before.png');

    const beforeRevision = await page.evaluate(
      () => (window as any).__fernworkPdfSession?.revision || 0,
    );
    await target.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toHaveValue(originalTitle);
    await editor.evaluate((node: HTMLTextAreaElement) => {
      const start = node.value.lastIndexOf('Project');
      node.focus();
      node.setSelectionRange(start, start + 'Project'.length);
    });
    await page.keyboard.type('Revised');
    await expect(editor).toHaveValue(replacementTitle);
    await editor.press('Control+Enter');
    await expect.poll(
      () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
      { timeout: 30_000 },
    ).toBeGreaterThan(beforeRevision);
    await expect(page.getByRole('status').filter({ hasText: /Applying .*change/ })).toHaveCount(0, {
      timeout: 30_000,
    });
    await screenshotEditor(page, 'report-title-after.png');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'report-title-word-replaced',
    );
    const exportedText = (await extractPdfText(exported.bytes)).replace(/\s+/g, ' ');
    expect(exportedText).toContain(replacementTitle);
    expect(exportedText).not.toContain(originalTitle);
    expect(exportedText.split(replacementTitle)).toHaveLength(2);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await sourceTextBox(page, replacementTitle);
    await screenshotEditor(page, 'report-title-reopened.png');
  });
  }
});
