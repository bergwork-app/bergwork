import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { shippedDefaults } from './support/editor';
import { barControl, clickBar, deselect, faceOf, find, mouseClick, mouseDblclick, nativeObjects, norm, note, openEveryday, outFile, pixelDiff, pointOn, rendered, settle } from './support/everyday';
import { mupdfGlyphs, popplerText } from '../support/text-edit-measure.mjs';

// A letter the line's font lacks makes the line several PDF objects in several fonts (TEXT-EDIT-REAL). Every button of the
// bar is pressed on such a line, as a person does it, and the saved file is read: the text is the same (Poppler), no letter
// is the box of a missing one (MuPDF), the line is one line. Sizes up and down once left a box where the typed letter was.
// Two files: a font with a bundled relative (LiberationSans) and one the editor does not know (AuditSerif). What the
// worker does with each command, on the page and inside a Form: line-of-several-fonts-commands-worker.test.mjs.

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

async function savedLine(page: Page, name: string) {
  const b64 = await page.evaluate(async () => {
    const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  });
  const file = outFile(`${name}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const glyphs = await mupdfGlyphs(file, 1);
  return { file, text: await popplerText(file, 1), boxes: glyphs.filter((glyph: any) => glyph.visible && (glyph.gid === '0' || glyph.gid === '.notdef' || glyph.text === '\ufffd')).length };
}

const FILES = [
  { name: 'office-report', open: 'office-report', start: 'Diese Liste', typed: ' X Ω' },
  { name: 'office-report centred', open: 'office-report', start: 'Stand: 1. November', typed: 'X' },
  { name: 'unknown font', open: '', start: 'Quarterly report', typed: ' für Q3' },
];
for (const { name, open, start, typed } of FILES) {
  for (const buttons of [['Bold'], ['Italic'], ['Underline'], ['Strikethrough'], ['Increase', 'Increase', 'Decrease', 'Decrease'], ['Underline', 'Bold', 'Increase']]) {
    test(`${name}: ${buttons.join(', ')} after typing a letter the font lacks: every letter stays`, async ({ page }) => {
      let file = open;
      if (!file) {
        file = outFile('unknown-font.pdf');
        writeFileSync(file, Buffer.from(readFileSync('test/fixtures/pdf-edit-subset-font.pdf.base64', 'utf8'), 'base64'));
      }
      await openEveryday(page, file);
      const line = find(await nativeObjects(page), start);
      // What the bar offers for the line as the file has it: typing takes nothing of it away. For a font without a relative
      // some buttons are off from the start and say why.
      await mouseClick(page, await pointOn(page, line, 0.3), { wait: 900 });
      const offered = new Map<string, boolean>();
      for (const button of new Set(buttons)) offered.set(button, await barControl(page, button).isEnabled());
      const wasBold = (await faceOf(page, start)).every(face => /bold|black|semibold/iu.test(face));
      await deselect(page);
      await mouseDblclick(page, await pointOn(page, line, 0.3));
      await page.keyboard.press('End');
      await page.keyboard.type(typed);
      await page.waitForTimeout(400);
      await deselect(page);
      await settle(page);
      const text = `${norm(line.text)}${typed}`;
      const typedLine = find(await nativeObjects(page), start);
      expect(norm(typedLine.text)).toBe(text);
      expect((await savedLine(page, 'typed')).boxes).toBe(0);
      await mouseClick(page, await pointOn(page, typedLine, 0.3), { wait: 900 });
      for (const button of buttons) {
        const control = barControl(page, button);
        if (!offered.get(button)) {
          expect(String(await control.getAttribute('title')), `${button} is off and says why`).toMatch(/not available|no .*font|upload/iu);
          continue;
        }
        expect(await control.isEnabled(), `${button} is still there for the line`).toBe(true);
        expect(await clickBar(page, button, { wait: 1200 }), `the bar has ${button}`).toBe(true);
        await settle(page);
      }
      const faces = await faceOf(page, start);
      await deselect(page);
      const after = await savedLine(page, 'styled');
      const now = find(await nativeObjects(page), start);
      const problem = await page.evaluate(() => ({ error: (window as any).__fernworkLastTextCommitError || null,
        toasts: [...document.querySelectorAll('.toast, [role="alert"]')].map(node => (node as HTMLElement).innerText.slice(0, 200)) }));
      note(name, { buttons, text: now.text, boxes: after.boxes, faces, before: typedLine.bounds, after: now.bounds, problem });
      expect(after.boxes, 'no letter became the box of a missing one').toBe(0);
      expect(after.text, 'the saved text').toContain(text);
      expect(norm(now.text)).toBe(text);
      // Bold on a line that is bold in the file (AuditSerif-Bold) takes it off, for every letter.
      if (offered.get('Bold')) expect(faces.some(face => /bold|black|semibold/iu.test(face)), `bold: ${faces}`).toBe(!wasBold);
      // Opened again it is one line.
      await openEveryday(page, after.file);
      await expect(page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(text)}]`)).toHaveCount(1);
    });
  }
}

// The face for the completed letters cannot be loaded (offline, the file opened again): the style is refused with a
// sentence a person understands, and the line stays as it was, on the page and in the file.
for (const [name, START, TYPED] of [['unknown font', 'Quarterly report', ' für Q3'], ['office-report', 'Diese Liste', ' X']] as const)
test(`${name}: a style whose letters cannot be drawn is refused in plain words, and the line stays as it was`, async ({ page }) => {
  let file: string = name;
  if (name === 'unknown font') {
    file = outFile('unknown-font.pdf');
    writeFileSync(file, Buffer.from(readFileSync('test/fixtures/pdf-edit-subset-font.pdf.base64', 'utf8'), 'base64'));
  }
  await openEveryday(page, file);
  const line = find(await nativeObjects(page), START);
  const LINE = `${norm(line.text)}${TYPED}`;
  await mouseDblclick(page, await pointOn(page, line, 0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(TYPED);
  await deselect(page);
  await settle(page);
  const typed = await savedLine(page, 'typed');
  await page.route('**/fallback-fonts/**', route => route.abort('internetdisconnected'));
  await openEveryday(page, typed.file);
  const before = await savedLine(page, 'before');
  const picture = await rendered(page, 'before');
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
  const start = await revision();
  const now = find(await nativeObjects(page), START);
  await mouseClick(page, await pointOn(page, now, 0.3), { wait: 900 });
  // The bar may refuse at once (the button is off and says why) or after the press (a notice says why).
  const underline = barControl(page, 'Underline');
  let said = '';
  if (await underline.isEnabled()) {
    await clickBar(page, 'Underline', { wait: 500 });
    const notice = page.locator('.toast, .oo-pdf-session-notice').filter({ hasText: /font/iu }).first();
    await expect(notice, 'the person is told').toBeVisible({ timeout: 30_000 });
    said = await notice.innerText();
  } else said = String(await underline.getAttribute('title'));
  note('refused', { said });
  expect(said).toMatch(/no glyph for|not available|could not be loaded|offline|upload/iu);
  expect(said, 'no internal words').not.toMatch(/undefined|null|rebound|transaction|stable|worker|pdfium|resource|text-edit path/iu);
  await settle(page);
  expect(await revision(), 'nothing was written').toBe(start);
  const after = await savedLine(page, 'after');
  expect([after.text, after.boxes]).toEqual([before.text, 0]);
  expect(pixelDiff(picture, await rendered(page, 'after'), [], { threshold: 8 }).count, 'the page looks as before').toBe(0);
  expect(norm(find(await nativeObjects(page), START).text)).toBe(LINE);
});
