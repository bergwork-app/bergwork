import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, fixturePath, openPdfTools, parsePdf, uploadPdf } from './util';
import { deviceOptions } from './support/editor';

type RotationAngle = 0 | 90 | 180 | 270;

type RotatedPageCase = {
  id: string;
  label: string;
  pageRotation: RotationAngle;
  mkRotation: RotationAngle;
  visualRotation: RotationAngle;
};

const ROTATED_PAGE_CASES: RotatedPageCase[] = [
  { id: 'r0', label: 'page 0°', pageRotation: 0, mkRotation: 0, visualRotation: 0 },
  { id: 'r90', label: 'page 90°', pageRotation: 90, mkRotation: 0, visualRotation: 90 },
  { id: 'r180', label: 'page 180°', pageRotation: 180, mkRotation: 0, visualRotation: 180 },
  { id: 'r270', label: 'page 270°', pageRotation: 270, mkRotation: 0, visualRotation: 270 },
  { id: 'r90mk90', label: 'page 90° + /MK /R 90° (upright)', pageRotation: 90, mkRotation: 90, visualRotation: 0 },
  { id: 'r0mk90', label: 'page 0° + /MK /R 90° (270°)', pageRotation: 0, mkRotation: 90, visualRotation: 270 },
];

const FIELD_NAMES = ['plain', 'multi', 'num', 'date', 'pw', 'comb'] as const;

async function buildRotatedTextFieldsPdf(item: RotatedPageCase): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  const page = doc.addPage([460, 460]);
  if (item.pageRotation) page.setRotation(degrees(item.pageRotation));
  const swappedMk = item.mkRotation === 90 || item.mkRotation === 270;

  // Helper: place field on page with optional /MK /R 90 while keeping a properly oriented /AP stream.
  const specs: Array<{
    name: string;
    localW: number;
    localH: number;
    x0: number;
    y0: number;
    mkX: number;
    mkY: number;
    fontSize: number;
    value: string;
    appearance?: string;
    multiLine?: boolean;
    password?: boolean;
    combMaxLen?: number;
    formatJs?: string;
  }> = [
    { name: 'prev', localW: 120, localH: 22, x0: 40, y0: 410, mkX: 24, mkY: 120, fontSize: 12, value: 'Start' },
    { name: 'plain', localW: 220, localH: 28, x0: 40, y0: 364, mkX: 60, mkY: 120, fontSize: 14, value: 'Hallo Welt' },
    { name: 'multi', localW: 220, localH: 76, x0: 40, y0: 274, mkX: 102, mkY: 120, fontSize: 12, value: 'Zeile eins\nZeile zwei', multiLine: true },
    {
      name: 'num', localW: 220, localH: 28, x0: 40, y0: 230, mkX: 194, mkY: 120, fontSize: 14,
      value: '1234.5', appearance: '1.234,50 EUR',
      formatJs: 'AFNumber_Format(2, 2, 0, 0, " EUR", false)',
    },
    {
      name: 'date', localW: 220, localH: 28, x0: 40, y0: 184, mkX: 238, mkY: 120, fontSize: 14,
      value: '2026-12-09', appearance: '09.12.2026',
      formatJs: 'AFDate_FormatEx("dd.mm.yyyy")',
    },
    { name: 'pw', localW: 220, localH: 28, x0: 40, y0: 138, mkX: 282, mkY: 120, fontSize: 14, value: 'geheim', password: true },
    { name: 'comb', localW: 180, localH: 28, x0: 40, y0: 92, mkX: 326, mkY: 120, fontSize: 14, value: 'AB1234', combMaxLen: 6 },
  ];

  for (const spec of specs) {
    const field = form.createTextField(spec.name);
    if (spec.multiLine) field.enableMultiline();
    if (spec.password) field.enablePassword();
    if (spec.combMaxLen) {
      field.setMaxLength(spec.combMaxLen);
      field.enableCombing();
    }
    const baseX = swappedMk ? spec.mkX : spec.x0;
    const baseY = swappedMk ? spec.mkY : spec.y0;
    field.addToPage(page, { x: baseX, y: baseY, width: spec.localW, height: spec.localH, font });
    field.setFontSize(spec.fontSize);
    field.setText(spec.appearance ?? spec.value);
    field.updateAppearances(font);
    const widget = field.acroField.getWidgets()[0];
    if (swappedMk) {
      widget.dict.set(PDFName.of('Rect'), doc.context.obj([baseX, baseY, baseX + spec.localH, baseY + spec.localW]));
      const mk = widget.dict.lookup(PDFName.of('MK'));
      if (mk && 'set' in mk) (mk as any).set(PDFName.of('R'), doc.context.obj(item.mkRotation));
      if (spec.password) {
        widget.dict.delete(PDFName.of('AP'));
      } else {
        const apStream = doc.context.lookup(widget.getAppearances()?.normal);
        if (apStream && 'dict' in apStream) {
          (apStream as any).dict.set(PDFName.of('Matrix'), doc.context.obj([0, 1, -1, 0, spec.localH, 0]));
        }
      }
    } else if (spec.password) {
      // Let PDFium draw the masked password appearance (******) instead of pdf-lib plaintext.
      widget.dict.delete(PDFName.of('AP'));
    }
    if (spec.formatJs) {
      field.acroField.dict.set(PDFName.of('AA'), doc.context.obj({
        F: { S: 'JavaScript', JS: PDFString.of(spec.formatJs) },
      }));
      field.acroField.dict.set(PDFName.of('V'), PDFString.of(spec.value));
    }
  }

  return new Uint8Array(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

const fieldControl = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
const fieldWrapper = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer .oo-pdf-form-field:has([data-field-name="${name}"])`);

async function measureTextFieldGeometry(page: Page, name: string, visualRotation: RotationAngle) {
  return page.evaluate(([fieldName, rot]) => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`.oo-pdf-form-layer [data-field-name="${fieldName}"]`)!;
    const wrapper = el.closest('.oo-pdf-form-field')!;
    const ir = el.getBoundingClientRect();
    const wr = wrapper.getBoundingClientRect();
    const vertical = rot === 90 || rot === 270;
    const isComb = el.classList.contains('is-comb');
    const inputLong = vertical ? ir.height : ir.width;
    const wrapperLong = vertical ? wr.height : wr.width;
    // Comb inputs intentionally extend by one cell width (clipped by the wrapper).
    const insideWrapper = isComb
      ? (vertical
          ? ir.left >= wr.left - 2 && ir.right <= wr.right + 2
          : ir.top >= wr.top - 2 && ir.bottom <= wr.bottom + 2)
      : (ir.left >= wr.left - 2 && ir.right <= wr.right + 2 && ir.top >= wr.top - 2 && ir.bottom <= wr.bottom + 2);
    return {
      overflowPx: isComb ? 0 : el.scrollWidth - el.clientWidth,
      longCoverage: wrapperLong > 0 ? inputLong / wrapperLong : 0,
      insideWrapper,
      inputRect: { w: Math.round(ir.width), h: Math.round(ir.height) },
      wrapperRect: { w: Math.round(wr.width), h: Math.round(wr.height) },
    };
  }, [name, visualRotation] as const);
}

async function compareInkOverlap(page: Page, restPng: Buffer, focusPng: Buffer, radius = 3) {
  return page.evaluate(async ([a64, b64, rad]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const w = Math.min(a.width, b.width);
    const h = Math.min(a.height, b.height);
    const read = (bm: ImageBitmap) => {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bm, 0, 0);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const [pa, pb] = [read(a), read(b)];
    // Detect either dark ink or selection-blue highlight pixels.
    const isInk = (data: Uint8ClampedArray, x: number, y: number) => {
      const idx = (y * w + x) * 4;
      return (data[idx] + data[idx + 1] + data[idx + 2]) / 3 < 185;
    };
    const nearInk = (data: Uint8ClampedArray, x: number, y: number) => {
      for (let dy = -rad; dy <= rad; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -rad; dx <= rad; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (isInk(data, xx, yy)) return true;
        }
      }
      return false;
    };
    let restCount = 0;
    let focusCount = 0;
    let restMatched = 0;
    let focusMatched = 0;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const ra = isInk(pa, x, y);
        const rb = isInk(pb, x, y);
        if (ra) {
          restCount += 1;
          if (nearInk(pb, x, y)) restMatched += 1;
        }
        if (rb) {
          focusCount += 1;
          if (nearInk(pa, x, y)) focusMatched += 1;
        }
      }
    }
    return {
      restCount,
      focusCount,
      restMatchRatio: restCount ? restMatched / restCount : 0,
      focusMatchRatio: focusCount ? focusMatched / focusCount : 0,
    };
  }, [restPng.toString('base64'), focusPng.toString('base64'), radius] as const);
}

// Map a local (xLocal, yLocal) coordinate inside an unrotated field box to screen coordinates at `rot`.
async function localPointInField(
  page: Page,
  name: string,
  visualRotation: RotationAngle,
  prefix: string,
  options: { rowIndex?: number; combCell?: number; fromEnd?: boolean } = {},
) {
  return page.evaluate(([fieldName, rot, textPrefix, opts]) => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`.oo-pdf-form-layer [data-field-name="${fieldName}"]`)!;
    const box = el.closest('.oo-pdf-form-field')!.getBoundingClientRect();
    const style = getComputedStyle(el);
    const vertical = rot === 90 || rot === 270;
    const localW = vertical ? box.height : box.width;
    const localH = vertical ? box.width : box.height;
    let xLocal: number;
    let yLocal: number;
    if (typeof opts.combCell === 'number') {
      const cell = localW / (el.maxLength || 6);
      xLocal = opts.combCell === 0
        ? 2
        : opts.fromEnd
          ? Math.min(localW - 2, (opts.combCell + 0.75) * cell)
          : Math.min(localW - 2, opts.combCell * cell);
      yLocal = localH / 2;
    } else {
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      xLocal = opts.fromEnd
        ? Math.min(localW - 4, padLeft + canvas.measureText(textPrefix).width + 8)
        : textPrefix.length === 0
          ? Math.max(1, padLeft)
          : padLeft + canvas.measureText(textPrefix).width;
      if (typeof opts.rowIndex === 'number') {
        const padTop = Number.parseFloat(style.paddingTop) || 0;
        const lineH = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.15;
        yLocal = padTop + (opts.rowIndex + 0.5) * lineH;
      } else {
        yLocal = localH / 2;
      }
    }
    if (rot === 90) return { x: box.right - yLocal, y: box.top + xLocal };
    if (rot === 180) return { x: box.right - xLocal, y: box.bottom - yLocal };
    if (rot === 270) return { x: box.left + yLocal, y: box.bottom - xLocal };
    return { x: box.left + xLocal, y: box.top + yLocal };
  }, [name, visualRotation, prefix, options] as const);
}

for (const item of ROTATED_PAGE_CASES) {
  test(`rotated text fields (${item.label}): focus picture, Tab selection, boundary clicks and typing across all 6 kinds`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const bytes = await buildRotatedTextFieldsPdf(item);
    const file = info.outputPath(`text-fields-${item.id}.pdf`);
    writeFileSync(file, bytes);
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    const notice = page.getByRole('dialog', { name: 'Storage notice' });
    if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click();
    const zoomBtn = page.locator('.oo-pdf-zoom-level').first();
    await zoomBtn.click();
    await page.getByRole('button', { name: 'Set zoom to 150%', exact: true }).click();
    await expect(zoomBtn).toHaveText('150%');
    await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(7);
    await page.mouse.move(8, 8);

    // 1. Focus vs rest picture + geometry across all 6 field kinds.
    for (const name of FIELD_NAMES) {
      const wrapper = fieldWrapper(page, name);
      const ctrl = fieldControl(page, name);
      await wrapper.scrollIntoViewIfNeeded();
      await page.mouse.move(8, 8);
      const restPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.id}-${name}-rest.png`) });

      if (name === 'plain' || name === 'multi' || name === 'comb') {
        const expected = name === 'plain' ? 'Hallo Welt' : name === 'multi' ? 'Zeile eins\nZeile zwei' : 'AB1234';
        await ctrl.focus();
        await page.keyboard.press('Control+a');
        if (name === 'multi') {
          await page.keyboard.type('Zeile eins');
          await page.keyboard.press('Enter');
          await page.keyboard.type('Zeile zwei');
        } else {
          await page.keyboard.type(expected);
        }
        await expect(ctrl).toHaveValue(expected);
        const geom = await measureTextFieldGeometry(page, name, item.visualRotation);
        const focusPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.id}-${name}-focus.png`) });
        const overlap = await compareInkOverlap(page, restPng, focusPng, name === 'comb' ? 4 : 3);
        console.log(`[rotated-text] ${item.label} ${name} geom=${JSON.stringify(geom)} overlap=${JSON.stringify(overlap)}`);
        expect(geom.overflowPx, `${item.label} ${name} no overflow`).toBeLessThanOrEqual(2);
        expect(geom.longCoverage, `${item.label} ${name} spans long edge`).toBeGreaterThanOrEqual(0.9);
        expect(geom.insideWrapper, `${item.label} ${name} inside box`).toBe(true);
        expect(overlap.restCount, `${item.label} ${name} rest ink`).toBeGreaterThan(20);
        expect(overlap.focusCount, `${item.label} ${name} focus ink`).toBeGreaterThan(20);
        expect(overlap.restMatchRatio, `${item.label} ${name} rest matched`).toBeGreaterThanOrEqual(0.75);
        expect(overlap.focusMatchRatio, `${item.label} ${name} focus matched`).toBeGreaterThanOrEqual(0.75);
        await page.keyboard.press('Escape');
      } else if (name === 'pw') {
        await ctrl.focus();
        await expect(ctrl).toHaveAttribute('type', 'password');
        const geom = await measureTextFieldGeometry(page, name, item.visualRotation);
        const focusPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.id}-${name}-focus.png`) });
        const overlap = await compareInkOverlap(page, restPng, focusPng, 5);
        console.log(`[rotated-text] ${item.label} ${name} geom=${JSON.stringify(geom)} overlap=${JSON.stringify(overlap)}`);
        expect(geom.overflowPx, `${item.label} pw no overflow`).toBeLessThanOrEqual(2);
        expect(geom.longCoverage, `${item.label} pw spans long edge`).toBeGreaterThanOrEqual(0.9);
        expect(geom.insideWrapper, `${item.label} pw inside box`).toBe(true);
        expect(overlap.restCount, `${item.label} pw rest ink`).toBeGreaterThan(15);
        expect(overlap.focusCount, `${item.label} pw focus ink`).toBeGreaterThan(15);
        expect(overlap.focusMatchRatio, `${item.label} pw dots aligned with rest asterisks`).toBeGreaterThanOrEqual(0.7);
        await page.keyboard.press('Escape');
      } else {
        // Formatted number / date: focus shows raw value in field direction.
        await ctrl.focus();
        const raw = name === 'num' ? '1234.5' : '2026-12-09';
        await expect(ctrl).toHaveValue(raw);
        // Collapse the initial select-all so we compare raw glyph ink directly against the rest appearance.
        await page.keyboard.press('ArrowRight');
        const geom = await measureTextFieldGeometry(page, name, item.visualRotation);
        const focusPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.id}-${name}-focus.png`) });
        const overlap = await compareInkOverlap(page, restPng, focusPng, 5);
        console.log(`[rotated-text] ${item.label} ${name} geom=${JSON.stringify(geom)} overlap=${JSON.stringify(overlap)}`);
        expect(geom.overflowPx, `${item.label} ${name} no overflow`).toBeLessThanOrEqual(2);
        expect(geom.longCoverage, `${item.label} ${name} spans long edge`).toBeGreaterThanOrEqual(0.9);
        expect(geom.insideWrapper, `${item.label} ${name} inside box`).toBe(true);
        expect(overlap.focusCount, `${item.label} ${name} raw ink`).toBeGreaterThan(20);
        expect(overlap.focusMatchRatio, `${item.label} ${name} raw value aligned in field direction`).toBeGreaterThanOrEqual(0.75);
        await page.keyboard.press('Escape');
      }
    }

    // 2. Tab traversal into every field selects the entire value.
    const expectedValues: Record<typeof FIELD_NAMES[number], string> = {
      plain: 'Hallo Welt',
      multi: 'Zeile eins\nZeile zwei',
      num: '1234.5',
      date: '2026-12-09',
      pw: 'geheim',
      comb: 'AB1234',
    };
    const focusables = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.oo-pdf-form-layer [data-field-name]')]
        .map(node => node.dataset.fieldName!),
    );
    const seen = new Set<string>();
    // Enter focusables[0] via Shift+Tab from focusables[1], then Tab forward through all remaining fields,
    // so every one of the 6 field kinds is entered by keyboard traversal regardless of rotated reading order.
    await fieldControl(page, focusables[1]).focus();
    for (let step = 0; step < focusables.length; step += 1) {
      await page.keyboard.press(step === 0 ? 'Shift+Tab' : 'Tab');
      const active = await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
        return {
          name: el?.dataset?.fieldName || '',
          value: el?.value ?? '',
          start: el?.selectionStart ?? -1,
          end: el?.selectionEnd ?? -1,
        };
      });
      if ((FIELD_NAMES as readonly string[]).includes(active.name)) {
        seen.add(active.name);
        const wanted = expectedValues[active.name as typeof FIELD_NAMES[number]];
        expect(active.value, `${item.label} Tab ${active.name} value`).toBe(wanted);
        expect([active.start, active.end], `${item.label} Tab ${active.name} selects all`).toEqual([0, wanted.length]);
        if (active.name === 'plain') {
          // Verify the blue selection highlight visibly lies along the text in field direction.
          await fieldWrapper(page, 'plain').scrollIntoViewIfNeeded();
          const selPng = await fieldWrapper(page, 'plain').screenshot({ caret: 'hide', path: info.outputPath(`${item.id}-plain-tab-sel.png`) });
          const blueBounds = await page.evaluate(async ([b64, rot]) => {
            const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
            const c = new OffscreenCanvas(bm.width, bm.height);
            const ctx = c.getContext('2d')!;
            ctx.drawImage(bm, 0, 0);
            const data = ctx.getImageData(0, 0, bm.width, bm.height).data;
            let count = 0, minX = bm.width, maxX = -1, minY = bm.height, maxY = -1;
            for (let y = 0; y < bm.height; y += 1) {
              for (let x = 0; x < bm.width; x += 1) {
                const i = (y * bm.width + x) * 4;
                if (data[i + 2] > 180 && data[i + 2] - data[i] > 80) {
                  count += 1;
                  if (x < minX) minX = x;
                  if (x > maxX) maxX = x;
                  if (y < minY) minY = y;
                  if (y > maxY) maxY = y;
                }
              }
            }
            const spanX = maxX >= minX ? maxX - minX + 1 : 0;
            const spanY = maxY >= minY ? maxY - minY + 1 : 0;
            const vertical = rot === 90 || rot === 270;
            return { count, spanAlong: vertical ? spanY : spanX, spanAcross: vertical ? spanX : spanY };
          }, [selPng.toString('base64'), item.visualRotation] as const);
          console.log(`[rotated-text] ${item.label} plain Tab selection highlight:`, blueBounds);
          expect(blueBounds.count, `${item.label} plain Tab blue highlight visible`).toBeGreaterThan(200);
          expect(blueBounds.spanAlong, `${item.label} plain Tab highlight runs along text`).toBeGreaterThan(blueBounds.spanAcross * 2);
        }
      }
    }
    expect([...seen].sort(), `${item.label} Tab reached all 6 kinds`).toEqual([...FIELD_NAMES].sort());
    await page.keyboard.press('Escape');

    // 3. Boundary clicks (start, middle, end) and typing at the caret position.
    await fieldWrapper(page, 'plain').scrollIntoViewIfNeeded();
    for (const [posLabel, prefix, expectedOffset, fromEnd] of [
      ['start', '', 0, false],
      ['middle', 'Hallo', 5, false],
      ['end', 'Hallo Welt', 10, true],
    ] as const) {
      const pt = await localPointInField(page, 'plain', item.visualRotation, prefix, { fromEnd });
      await page.mouse.click(pt.x, pt.y);
      await expect(fieldControl(page, 'plain')).toBeFocused();
      const sel = await fieldControl(page, 'plain').evaluate((n: HTMLInputElement) => [n.selectionStart, n.selectionEnd]);
      console.log(`[rotated-text] ${item.label} plain click ${posLabel}:`, sel);
      expect(sel, `${item.label} plain click ${posLabel}`).toEqual([expectedOffset, expectedOffset]);
      await page.keyboard.press('Escape');
    }
    // Click middle of plain and type 'X' -> 'HalloX Welt'.
    const midPlain = await localPointInField(page, 'plain', item.visualRotation, 'Hallo');
    await page.mouse.click(midPlain.x, midPlain.y);
    await page.keyboard.type('X');
    await expect(fieldControl(page, 'plain')).toHaveValue('HalloX Welt');
    await page.keyboard.press('Enter');

    // Multiline: click middle of row 1 (offset 5), type '1' -> 'Zeile1 eins\nZeile zwei'.
    await fieldWrapper(page, 'multi').scrollIntoViewIfNeeded();
    const midMulti = await localPointInField(page, 'multi', item.visualRotation, 'Zeile', { rowIndex: 0 });
    await page.mouse.click(midMulti.x, midMulti.y);
    await expect(fieldControl(page, 'multi')).toBeFocused();
    expect(await fieldControl(page, 'multi').evaluate((n: HTMLTextAreaElement) => [n.selectionStart, n.selectionEnd]))
      .toEqual([5, 5]);
    await page.keyboard.type('1');
    await expect(fieldControl(page, 'multi')).toHaveValue('Zeile1 eins\nZeile zwei');
    // Blur multiline cleanly by clicking the helper field on the same page.
    await fieldControl(page, 'prev').click();
    await page.keyboard.press('Escape');

    // Comb: click start (0), middle boundary (2), and trailing empty cell (end = 5).
    await fieldWrapper(page, 'comb').scrollIntoViewIfNeeded();
    // A full comb field (form-comb-full-end-click): a click into the right part of the last cell goes after the last character.
    for (const [cellIdx, expectedOff, fromEnd] of [[0, 0, false], [2, 2, false], [5, 6, true]] as const) {
      const pt = await localPointInField(page, 'comb', item.visualRotation, '', { combCell: cellIdx, fromEnd });
      await page.mouse.click(pt.x, pt.y);
      await expect(fieldControl(page, 'comb')).toBeFocused();
      const sel = await fieldControl(page, 'comb').evaluate((n: HTMLInputElement) => [n.selectionStart, n.selectionEnd]);
      expect(sel, `${item.label} comb click cell ${cellIdx}`).toEqual([expectedOff, expectedOff]);
      await page.keyboard.press('Escape');
    }

    // Formatted number & date: click end of visible appearance maps to raw value end / year end.
    await fieldWrapper(page, 'num').scrollIntoViewIfNeeded();
    const numEnd = await localPointInField(page, 'num', item.visualRotation, '1.234,50 EUR', { fromEnd: true });
    await page.mouse.click(numEnd.x, numEnd.y);
    await expect(fieldControl(page, 'num')).toBeFocused();
    expect(await fieldControl(page, 'num').evaluate((n: HTMLInputElement) => [n.value, n.selectionStart, n.selectionEnd]))
      .toEqual(['1234.5', 6, 6]);
    await page.keyboard.press('Escape');

    await fieldWrapper(page, 'date').scrollIntoViewIfNeeded();
    const dateEnd = await localPointInField(page, 'date', item.visualRotation, '09.12.2026', { fromEnd: true });
    await page.mouse.click(dateEnd.x, dateEnd.y);
    await expect(fieldControl(page, 'date')).toBeFocused();
    expect(await fieldControl(page, 'date').evaluate((n: HTMLInputElement) => [n.value, n.selectionStart, n.selectionEnd]))
      .toEqual(['2026-12-09', 4, 4]);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('24');
    await page.keyboard.press('Enter');

    const { bytes: savedBytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      info.testId,
    );
    const savedForm = (await parsePdf(savedBytes)).getForm();
    expect(savedForm.getTextField('plain').getText(), `${item.label} saved plain`).toBe('HalloX Welt');
    expect(savedForm.getTextField('multi').getText()?.replace(/\r\n?/g, '\n'), `${item.label} saved multi`).toBe('Zeile1 eins\nZeile zwei');
    expect(savedForm.getTextField('date').acroField.getValue()?.decodeText(), `${item.label} saved date`).toBe('2024-12-09');
  });
}

test.describe('rotated text fields on a phone', () => {
  test.use(deviceOptions('phone'));

  test('90° page on a phone (390 CSS-px DPR 3): all 6 text field kinds follow field direction, tap maps formatted date and saves /V', async ({ page }, info) => {
    test.setTimeout(150_000);
    const item = ROTATED_PAGE_CASES.find(c => c.id === 'r90')!;
    const bytes = await buildRotatedTextFieldsPdf(item);
    const file = info.outputPath('text-fields-r90-phone.pdf');
    writeFileSync(file, bytes);
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    const notice = page.getByRole('dialog', { name: 'Storage notice' });
    if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).tap();
    expect(page.viewportSize()!.width).toBe(390);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(3);
    await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(7);

    // Tap plain, verify rotated geometry and edit.
    const plain = fieldControl(page, 'plain');
    await fieldWrapper(page, 'plain').scrollIntoViewIfNeeded();
    await plain.tap();
    await expect(plain).toBeFocused();
    const plainGeom = await measureTextFieldGeometry(page, 'plain', 90);
    console.log('[rotated-text-phone] plain geom:', plainGeom);
    expect(plainGeom.overflowPx, 'phone 90deg plain no overflow').toBeLessThanOrEqual(2);
    expect(plainGeom.longCoverage, 'phone 90deg plain spans long edge').toBeGreaterThanOrEqual(0.9);
    expect(plainGeom.insideWrapper, 'phone 90deg plain inside box').toBe(true);
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Mobil90');
    await expect(plain).toHaveValue('Mobil90');

    // Tap multiline, comb, password and number to verify their 90° geometry on phone.
    await page.getByRole('button', { name: 'Done filling in' }).tap();
    for (const name of ['multi', 'comb', 'pw', 'num'] as const) {
      await fieldWrapper(page, name).scrollIntoViewIfNeeded();
      await fieldControl(page, name).tap();
      await expect(fieldControl(page, name)).toBeFocused();
      const geom = await measureTextFieldGeometry(page, name, 90);
      expect(geom.overflowPx, `phone 90deg ${name} no overflow`).toBeLessThanOrEqual(2);
      expect(geom.longCoverage, `phone 90deg ${name} spans long edge`).toBeGreaterThanOrEqual(0.9);
      expect(geom.insideWrapper, `phone 90deg ${name} inside box`).toBe(true);
      await page.getByRole('button', { name: 'Done filling in' }).tap();
    }

    // Tap near the trailing end of the 90° formatted date ('09.12.2026') -> raw caret after year [4, 4].
    await fieldWrapper(page, 'date').scrollIntoViewIfNeeded();
    const dateEnd = await localPointInField(page, 'date', 90, '09.12.2026', { fromEnd: true });
    await page.touchscreen.tap(dateEnd.x, dateEnd.y);
    await expect(fieldControl(page, 'date')).toBeFocused();
    const dateState = await fieldControl(page, 'date').evaluate((n: HTMLInputElement) => [n.value, n.selectionStart, n.selectionEnd]);
    console.log('[rotated-text-phone] date tap state:', dateState);
    expect(dateState, 'phone 90deg date tap lands after year in raw /V').toEqual(['2026-12-09', 4, 4]);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('24');
    await page.getByRole('button', { name: 'Done filling in' }).tap();

    const { bytes: savedBytes } = await clickAndDownload(
      page,
      () => page.keyboard.press('Control+s'),
      info.testId,
    );
    const savedForm = (await parsePdf(savedBytes)).getForm();
    expect(savedForm.getTextField('plain').getText(), 'phone saved plain').toBe('Mobil90');
    expect(savedForm.getTextField('date').acroField.getValue()?.decodeText(), 'phone saved date').toBe('2024-12-09');
  });
});

// Leitstand re-check on 8f2b44eb8 (form-phone-tap-caret-left): in the acceptance run's rotated form (synthetic, ReportLab;
// 12 pt type, 6.6 px at the phone's fit width) taps beside a boundary seemed to put the caret one character left. Those tap
// points were taken from the input's own text, which at rest lies 3 pt left of the drawn picture (the /AP sets its text at
// x = 4, the input starts behind the 1 pt border). What the user hits is the picture, so the points here come from it:
// boundary k at 4 pt plus the Helvetica advance of the first k characters (Arial has the same widths).
async function pictureBoundaryPoint(page: Page, name: string, boundary: number, shift: number, text = 'Einzeilig', rowMiddle: number | null = null) {
  return fieldControl(page, name).evaluate((node: HTMLInputElement, [k, part, picture, middle]) => {
    const style = getComputedStyle(node);
    const zoom = parseFloat(style.fontSize) / 12;
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `${style.fontSize} Arial, Helvetica, "Liberation Sans", sans-serif`;
    const width = (text: string) => context.measureText(text).width;
    const text = picture;
    const neighbour = part > 0 ? text.slice(k, k + 1) : text.slice(k - 1, k);
    // Local x from the input's left edge (1 pt border) and y in the middle of the input.
    const x = 3 * zoom + width(text.slice(0, k)) + part * width(neighbour);
    // A row's middle is given in points below the input's top edge (behind the 1 pt border).
    const y = middle === null ? node.offsetHeight / 2 : middle * zoom;
    const inner = node.closest<HTMLElement>('.oo-pdf-form-field-inner.is-rotated');
    if (!inner) {
      const box = node.getBoundingClientRect();
      return { x: box.left + x, y: box.top + y, zoom };
    }
    let left = 0;
    let top = 0;
    for (let item: HTMLElement | null = node; item && item !== inner; item = item.offsetParent as HTMLElement | null) {
      left += item.offsetLeft;
      top += item.offsetTop;
    }
    const matrix = new DOMMatrix(getComputedStyle(inner).transform);
    const box = inner.getBoundingClientRect();
    const dx = left + x - inner.offsetWidth / 2;
    const dy = top + y - inner.offsetHeight / 2;
    return {
      x: box.left + box.width / 2 + matrix.a * dx + matrix.c * dy,
      y: box.top + box.height / 2 + matrix.b * dx + matrix.d * dy,
      zoom,
    };
  }, [boundary, shift, text, rowMiddle] as const);
}

const PICTURE_TAPS = [[3, 0.3], [6, 0.3], [3, -0.3], [6, -0.3]] as const;

async function openRotatedAcceptanceForm(page: Page, phone: boolean, file = 'forms/form-acceptance-rotated.pdf') {
  if (!phone) await page.setViewportSize({ width: 1360, height: 1080 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixturePath(file));
  const notice = page.getByRole('dialog', { name: 'Storage notice' });
  if (await notice.isVisible()) {
    const ok = notice.getByRole('button', { name: 'OK' });
    if (phone) await ok.tap();
    else await ok.click();
  }
}

test.describe('a tap into small type on a phone', () => {
  test.use(deviceOptions('phone'));
  for (const [name, rotation] of [['ein1', 0], ['ein2', 90]] as const) {
    for (const [boundary, shift] of PICTURE_TAPS) {
      test(`${rotation}° page: a tap ${shift} of a character beside boundary ${boundary} of the picture puts the caret there`, async ({ page }) => {
        test.setTimeout(120_000);
        await openRotatedAcceptanceForm(page, true);
        const field = fieldControl(page, name);
        await expect(field).toHaveValue('Einzeilig');
        await field.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
        await page.waitForTimeout(300);
        const point = await pictureBoundaryPoint(page, name, boundary, shift);
        await page.touchscreen.tap(point.x, point.y);
        await expect(field).toBeFocused();
        await page.waitForTimeout(400);
        const caret = await field.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]);
        console.log(`[picture-tap] phone ${rotation}° boundary ${boundary} ${shift}: zoom ${point.zoom.toFixed(3)}, caret ${JSON.stringify(caret)}`);
        expect(caret, 'the caret at the boundary next to the finger').toEqual([boundary, boundary]);
      });
    }
  }
});

test.describe('a click into a field whose picture is set apart from the input', () => {
  for (const [boundary, shift] of PICTURE_TAPS) {
    test(`0° page at the fit zoom: a click ${shift} of a character beside boundary ${boundary} of the picture puts the caret there`, async ({ page }) => {
      test.setTimeout(120_000);
      await openRotatedAcceptanceForm(page, false);
      const field = fieldControl(page, 'ein1');
      await expect(field).toHaveValue('Einzeilig');
      await field.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
      await page.waitForTimeout(300);
      const point = await pictureBoundaryPoint(page, 'ein1', boundary, shift);
      await page.mouse.click(point.x, point.y);
      await expect(field).toBeFocused();
      await page.waitForTimeout(400);
      const caret = await field.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]);
      console.log(`[picture-click] desktop boundary ${boundary} ${shift}: zoom ${point.zoom.toFixed(3)}, caret ${JSON.stringify(caret)}`);
      expect(caret, 'the caret at the boundary next to the pointer').toEqual([boundary, boundary]);
    });
  }
});

// Leitstand re-check on 492f76edd (points from the /AP picture): the first click into a multiline field (24 of 24 at +0.3) and
// into a field with a format action (date 24 of 24, number at k = 4) still put the caret one position right; both kinds were left
// out of e1b3cdf10. Until the first edit the field shows the file's own picture (text at x = 4 pt in these ReportLab fields), the
// input laid its text out as PDFium will after an edit (form-click-caret-own-picture).
const FIRST_CLICKS = [
  { file: 'forms/form-acceptance-rotated.pdf', name: 'mehr1', picture: 'Zeile eins', row: 9, raw: 'Zeile eins\nZeile zwei', boundary: 3, shift: 0.3, caret: 3 },
  { file: 'forms/form-acceptance-rotated.pdf', name: 'mehr1', picture: 'Zeile eins', row: 9, raw: 'Zeile eins\nZeile zwei', boundary: 3, shift: -0.3, caret: 3 },
  { file: 'forms/form-acceptance-rotated.pdf', name: 'mehr1', picture: 'Zeile eins', row: 9, raw: 'Zeile eins\nZeile zwei', boundary: 6, shift: 0.3, caret: 6 },
  { file: 'forms/form-acceptance.pdf', name: 'datum', picture: '09.12.2026', row: null, raw: '2026-12-09', boundary: 4, shift: 0.3, caret: 6 },
  { file: 'forms/form-acceptance.pdf', name: 'datum', picture: '09.12.2026', row: null, raw: '2026-12-09', boundary: 4, shift: -0.3, caret: 6 },
  { file: 'forms/form-acceptance.pdf', name: 'zahl', picture: '1.234,50 EUR', row: null, raw: '1234.5', boundary: 4, shift: 0.3, caret: 3 },
] as const;

test.describe('the first click into a multiline or formatted field with its own picture', () => {
  for (const item of FIRST_CLICKS) {
    test(`${item.name}: a click ${item.shift} of a character beside boundary ${item.boundary} of the picture puts the caret there`, async ({ page }) => {
      test.setTimeout(120_000);
      await openRotatedAcceptanceForm(page, false, item.file);
      const field = fieldControl(page, item.name);
      await expect(field).toBeVisible();
      await field.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
      await page.waitForTimeout(300);
      const point = await pictureBoundaryPoint(page, item.name, item.boundary, item.shift, item.picture, item.row);
      await page.mouse.click(point.x, point.y);
      await expect(field).toBeFocused();
      await page.waitForTimeout(400);
      const state = await field.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart, node.selectionEnd]);
      console.log(`[first-click] ${item.name} boundary ${item.boundary} ${item.shift}: zoom ${point.zoom.toFixed(3)}, ${JSON.stringify(state)}`);
      expect(state, 'the caret at the boundary next to the pointer').toEqual([item.raw, item.caret, item.caret]);
    });
  }
});

