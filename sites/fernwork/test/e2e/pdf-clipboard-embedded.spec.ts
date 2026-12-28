import { expect, Page, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import {
  clickAndDownload,
  extractPdfText,
  openPdfJsNodeDocument, MISSING_PRIVATE_PDF, privateText,
} from './util';
import { openRealPdf } from './real-pdf-util';

const AH77_PDF = process.env.FERNWORK_AH77_PDF || '';
const PHRASE = privateText('guideline', 'phrase');
const REPLACEMENT = 'hshhshd';
const compactText = (value: string) => value.replace(/\s+/gu, '');
const EXPORTED_PHRASE = compactText(PHRASE);

type PdfTextRun = {
  text: string;
  transform: number[];
};

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, {
    timeout: 30_000,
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

async function exportDocument(page: Page, name: string) {
  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    name,
  );
  return {
    ...download,
    // The original PDF splits "letzten" into "let" and "zten" objects.
    // Reader-inserted whitespace is not a reliable native-text boundary.
    text: compactText(await extractPdfText(download.bytes)),
  };
}

async function pageTwoTextRuns(bytes: Buffer | Uint8Array): Promise<PdfTextRun[]> {
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const content = await (await document.getPage(2)).getTextContent();
    return content.items
      .filter((item: any) => typeof item?.str === 'string' && item.str.trim())
      .map((item: any) => ({
        text: String(item.str),
        transform: item.transform.map((value: unknown) => Number(value)),
      }));
  } finally {
    await document.destroy();
  }
}

function phraseSequences(runs: PdfTextRun[], phrase: string) {
  const normalize = compactText;
  const expected = normalize(phrase);
  const matches: PdfTextRun[][] = [];
  for (let start = 0; start < runs.length; start += 1) {
    for (let end = start + 1; end <= Math.min(runs.length, start + 8); end += 1) {
      const candidate = runs.slice(start, end);
      const text = normalize(candidate.map(run => run.text).join(' '));
      if (text === expected) {
        matches.push(candidate);
        break;
      }
      if (text.length > expected.length + 4) break;
    }
  }
  return matches;
}

function textScale(run: PdfTextRun) {
  return {
    x: Math.hypot(run.transform[0], run.transform[1]),
    y: Math.hypot(run.transform[2], run.transform[3]),
  };
}

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  console.log('AH77_EMBEDDED_CLIPBOARD_FAILURE', JSON.stringify(await page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
    transaction: (window as any).__fernworkLastLivePdfTransaction || null,
    error: (window as any).__fernworkLastLivePdfError || '',
    boxes: [...document.querySelectorAll('.oo-pdf-textbox')].map(node => ({
      source: (node as HTMLElement).dataset.sourceText || '',
      current: (node as HTMLElement).dataset.currentText || '',
      sourceId: (node as HTMLElement).dataset.sourceId || '',
    })),
  }))));
});

test('AH77 embedded Times fragments copy, edit and retain exact Undo and Redo history', async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!AH77_PDF || !existsSync(AH77_PDF), MISSING_PRIVATE_PDF);
  await openRealPdf(page, AH77_PDF);

  const original = await sourceTextBox(page, PHRASE);
  await original.scrollIntoViewIfNeeded();
  await expect(original).toBeVisible();
  expect(await original.evaluate(node => (
    [...document.querySelectorAll('.oo-pdf-sheet')].indexOf(node.closest('.oo-pdf-sheet')!)
  )), 'the licensed regression phrase must remain on page 2').toBe(1);

  await original.focus();
  await page.keyboard.press('ControlOrMeta+c');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const beforePaste = await revision(page);
  await page.keyboard.press('ControlOrMeta+v');
  await waitForCommit(page, beforePaste);

  const pasteEffect = await page.evaluate(() => {
    const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
    return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.paste') || null;
  });
  expect(pasteEffect?.insertedObjectCount).toBe(4);
  expect(pasteEffect?.logicalObjectCount).toBe(4);

  const copied = await exportDocument(page, 'ah77-embedded-fragments-copied');
  expect(copied.text.split(EXPORTED_PHRASE).length - 1).toBe(2);
  const copiedSequences = phraseSequences(await pageTwoTextRuns(copied.bytes), PHRASE);
  expect(copiedSequences, 'source and pasted phrase must each retain their extracted text runs')
    .toHaveLength(2);
  for (const sequence of copiedSequences) expect(sequence).toHaveLength(4);
  for (let index = 0; index < 4; index += 1) {
    const sourceScale = textScale(copiedSequences[0][index]);
    const pastedScale = textScale(copiedSequences[1][index]);
    expect(pastedScale.x, `pasted fragment ${index + 1} horizontal scale`)
      .toBeCloseTo(sourceScale.x, 5);
    expect(pastedScale.y, `pasted fragment ${index + 1} vertical scale`)
      .toBeCloseTo(sourceScale.y, 5);
    expect(copiedSequences[1][index].transform[4] - copiedSequences[0][index].transform[4])
      .toBeCloseTo(16, 3);
    expect(copiedSequences[1][index].transform[5] - copiedSequences[0][index].transform[5])
      .toBeCloseTo(-16, 3);
  }

  const pasted = page.locator(`.oo-pdf-textbox[data-current-text="${PHRASE}"]`).last();
  await expect(pasted).toBeVisible();
  await pasted.dblclick();
  const beforeEdit = await revision(page);
  await pasted.locator('textarea').fill(REPLACEMENT);
  await pasted.locator('textarea').press('Control+Enter');
  await waitForCommit(page, beforeEdit);

  const edited = await exportDocument(page, 'ah77-embedded-fragments-edited');
  expect(edited.text.split(EXPORTED_PHRASE).length - 1).toBe(1);
  expect(edited.text.split(REPLACEMENT).length - 1).toBe(1);
  const editedRuns = await pageTwoTextRuns(edited.bytes);
  const editedRun = editedRuns.find(run => run.text === REPLACEMENT);
  expect(editedRun, 'the edited pasted object must be independently readable').toBeTruthy();
  const originalScale = textScale(copiedSequences[0][0]);
  const editedScale = textScale(editedRun!);
  expect(editedScale.x, 'editing the paste must preserve embedded Times horizontal scale')
    .toBeCloseTo(originalScale.x, 5);
  expect(editedScale.y, 'editing the paste must preserve embedded Times vertical scale')
    .toBeCloseTo(originalScale.y, 5);

  let beforeHistory = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, beforeHistory);
  const editUndone = await exportDocument(page, 'ah77-embedded-fragments-edit-undone');
  expect(editUndone.text.split(EXPORTED_PHRASE).length - 1).toBe(2);
  expect(editUndone.text).not.toContain(REPLACEMENT);

  beforeHistory = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, beforeHistory);
  const pasteUndone = await exportDocument(page, 'ah77-embedded-fragments-paste-undone');
  expect(pasteUndone.text.split(EXPORTED_PHRASE).length - 1).toBe(1);
  expect(pasteUndone.text).not.toContain(REPLACEMENT);

  beforeHistory = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForCommit(page, beforeHistory);
  const pasteRedone = await exportDocument(page, 'ah77-embedded-fragments-paste-redone');
  expect(pasteRedone.text.split(EXPORTED_PHRASE).length - 1).toBe(2);
  expect(pasteRedone.text).not.toContain(REPLACEMENT);
  const redoneSequences = phraseSequences(await pageTwoTextRuns(pasteRedone.bytes), PHRASE);
  expect(redoneSequences).toHaveLength(2);
  for (const sequence of redoneSequences) expect(sequence).toHaveLength(4);
});
