import { expect, test, type Page } from '@playwright/test';
import { assertCompositionPngMatches, compareCompositionPng, compareCompositionRegistration,
  compareScaleAwareCompositionPng, type PixelComparisonOptions } from '../../helpers/drag-composition-pixels';
import { openPdfTools, uploadPdf } from '../util';

// The reference PDF is generated independently at its final coordinates. No drag,
// selection, history or workspace from the page under test reaches this context.
export async function staticPagePixels(page: Page, file: string) {
  const reference = await page.context().browser()!.newPage({
    baseURL: test.info().project.use.baseURL, viewport: page.viewportSize(),
    deviceScaleFactor: await page.evaluate(() => devicePixelRatio),
  });
  try {
    await reference.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(reference, 'document');
    await uploadPdf(reference, file);
    const surface = reference.locator('.oo-pdf-page-surface').first();
    // A provisional PDF.js picture already has a render scale. Match the session raster
    // of the drag, so a change of rasterizer cannot look like shifted artwork.
    await expect(surface.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-engine', 'pdfium-session');
    await expect(surface.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-scale', /[0-9]/);
    await reference.mouse.move(0, 0);
    return await surface.screenshot();
  } finally {
    await reference.close();
  }
}

// Independent Poppler guards overall geometry in both zones. Local 12 pt tiles
// include different glyph hinting and overview resampling, so compare those to
// the same browser raster of the independent fixture, including the vacated area.
export function assertDragArtwork(options: PixelComparisonOptions, staticPixels: Buffer, withoutText: Buffer | null = null) {
  const geometry = compareCompositionPng(options);
  for (const zone of [geometry.page, ...geometry.regions]) {
    expect(zone.badPixelRatio, 'Poppler ' + zone.name).toBeLessThanOrEqual(zone.maxBadPixelRatio);
  }
  expect(geometry.actualSize).toEqual(geometry.expectedSize);
  if (withoutText) {
    // At 100% the held glyphs are rasterized on a different pixel grid from the
    // static overview. Bound edge resampling and measure ink displacement
    // separately so even a one-pixel shift cannot hide inside the edge mask.
    const target = options.regions.find(region => region.name === 'target')!.bounds;
    const zoom = geometry.actualSize.width / options.page.width;
    const ink = compareCompositionRegistration({
      actual: options.actual, expected: staticPixels, expectedWithoutTarget: withoutText, coarserRasterScale: 1,
      targetPixelBounds: { x: target.x * zoom, y: (options.page.height - target.y - target.height) * zoom,
        width: target.width * zoom, height: target.height * zoom },
    });
    const content = compareScaleAwareCompositionPng(options.actual, staticPixels);
    expect(ink.pass, JSON.stringify(ink)).toBe(true);
    expect(content.pass, JSON.stringify(content)).toBe(true);
    expect(compareScaleAwareCompositionPng(withoutText, staticPixels).pass, 'missing text').toBe(false);
    return;
  }
  const local = assertCompositionPngMatches({ ...options, expected: staticPixels });
  expect(local.actualSize).toEqual(local.expectedSize);
}
