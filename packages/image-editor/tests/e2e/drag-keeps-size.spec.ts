import { expect, test, type Page } from '@playwright/test';
import { mountForTest } from './helpers';

// Frames as they come from Photoshop files, turned pictures and scaled layers: neither whole pixels nor whole degrees.
const UNEVEN = { width: 117.3, height: 46.8 }, ANGLE = 33.7;
const state = (page: Page) => page.evaluate(() => {
  const { session } = (window as any).__editorForTests, layer = session.activeLayer, { origin, size, rotation } = layer.transform;
  return { origin, size, rotation, type: layer.runs?.map((run: any) => run.style.fontSize) ?? null, paths: layer.paths ? JSON.stringify(layer.paths) : null,
    mask: layer.mask?.placement ?? null };
});
/** The middle of the active layer on the screen, moved by document pixels. */
async function middle(page: Page, dx = 0, dy = 0) {
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const point = await page.evaluate(({ dx, dy }) => { const { session } = (window as any).__editorForTests, { origin, size } = session.activeLayer.transform;
    return session.viewport.viewPoint({ x: origin.x + size.width / 2 + dx, y: origin.y + size.height / 2 + dy }, session.document); }, { dx, dy });
  return { x: pane.x + point.x, y: pane.y + point.y };
}
async function drag(page: Page, dx: number, dy: number) {
  const from = await middle(page), to = await middle(page, dx, dy);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
}

for (const kind of ['picture', 'text', 'shape', 'picture with a linked mask'] as const) test(`moving never changes size, angle or type size: ${kind}`, async ({ page }) => {
  await mountForTest(page, { profile: 'pro' });
  await page.evaluate(async ({ kind, UNEVEN, ANGLE }) => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const { Raster } = await load('/src/core/raster.ts'), { session } = (window as any).__editorForTests;
    session.createNewProject(600, 400, 'Drag');
    if (kind === 'text') session.createPointText({ x: 200, y: 200 }, 'Sunday', { schemaVersion: 1, fontFamily: 'Noto Sans', fontStyle: 'normal', fontWeight: 400, fontSize: 30.4,
      color: { red: 0, green: 0, blue: 0, alpha: 1 }, tracking: 0, kerning: 'metric', leading: null, baselineShift: 0, features: {}, axes: {} });
    else {
      session.insertRaster(Raster.fromPixels(40, 20, 4, new Uint8Array(3200).fill(255)), 'Picture');
      if (kind === 'shape') {
        const { newLayer } = await load('/src/core/document.ts');
        const point = (x: number, y: number) => ({ anchor: { x, y }, in: { x, y }, out: { x, y } });
        const path = { schemaVersion: 1, closed: true, points: [point(0, 0), point(40, 0), point(40, 20), point(0, 20)] };
        const old = session.activeLayer;
        session.edit('Shape', () => session.replaceDocument({ ...session.document, layers: session.document.layers.map((layer: any) => layer === old ? newLayer({ id: old.id, name: 'Shape', kind: 'vector',
          transform: old.transform, paths: [path], style: { schemaVersion: 1, fill: { kind: 'solid', schemaVersion: 1, color: { red: 1, green: 0, blue: 0 } }, stroke: null } }) : layer) }));
      }
    }
  }, { kind, UNEVEN, ANGLE });
  await page.evaluate(() => (window as any).__editorForTests.whenFullyResolved());
  await page.getByTestId('tool-move').click();
  // Text can be moved once its font is there.
  await expect.poll(() => page.evaluate(() => (window as any).__editorForTests.session.canTransform), { timeout: 60_000 }).toBe(true);
  await page.evaluate(async ({ kind, UNEVEN, ANGLE }) => {
    const { Raster } = await import(/* @vite-ignore */ '/src/core/raster.ts' as string), { session } = (window as any).__editorForTests;
    session.beginTransform();
    const { draft } = session.transformEdit;
    session.previewTransform({ ...draft, origin: { x: 240.4, y: 170.6 }, size: kind === 'text' ? draft.size : UNEVEN, rotation: ANGLE });
    session.commitTransform();
    if (kind.endsWith('mask')) {
      const { transform } = session.activeLayer, id = session.activeLayer.id, raster = Raster.fromPixels(10, 10, 1, new Uint8Array(100).fill(200, 0, 60));
      session.edit('Mask', () => session.updateLayer(id, (layer: any) => ({ ...layer, mask: { raster, enabled: true, linked: true,
        placement: { ...transform, origin: { x: 250.3, y: 175.1 }, size: { width: 60.7, height: 30.9 } } } })));
    }
  }, { kind, UNEVEN, ANGLE });
  await page.evaluate(() => (window as any).__editorForTests.whenFullyResolved());
  const start = await state(page), same = { size: start.size, rotation: start.rotation, type: start.type, paths: start.paths };
  expect(start.size.height % 1 || start.size.width % 1).not.toBe(0);
  for (let turn = 0; turn < 10; turn++) {
    await drag(page, turn % 2 ? -41 : 41, turn % 2 ? 23 : -23);
    await page.getByTestId('compositor-editor').press(turn % 2 ? 'ArrowLeft' : 'Shift+ArrowDown');
    expect(await state(page), `turn ${turn}`).toMatchObject(same);
  }
  // A guide catches the moved frame: that is a matter of place too.
  const caught = await page.evaluate(() => { const { session } = (window as any).__editorForTests, { origin, size } = session.activeLayer.transform;
    session.addGuide('vertical', Math.round(origin.x + size.width / 2) + 52); return Math.round(origin.x + size.width / 2) + 52; });
  await drag(page, 49, 0);
  expect(await state(page)).toMatchObject(same);
  const now = await state(page);
  expect(Math.abs(now.origin.x + now.size.width / 2 - caught)).toBeLessThanOrEqual(1);
  await page.evaluate(() => { const { session } = (window as any).__editorForTests; session.undo(); session.undo(); });
  const moved = await state(page);
  expect(moved.origin).not.toEqual(start.origin);
  if (start.mask) {
    expect(moved.mask).toMatchObject({ size: start.mask.size, rotation: start.mask.rotation });
    expect(moved.mask.origin.x - start.mask.origin.x).toBeCloseTo(moved.origin.x - start.origin.x, 6);
    expect(moved.mask.origin.y - start.mask.origin.y).toBeCloseTo(moved.origin.y - start.origin.y, 6);
  }
  await page.evaluate(() => { const { session } = (window as any).__editorForTests; for (let i = 0; i < 20; i++) session.undo(); });
  expect(await state(page)).toEqual(start);

  // By its round handle, the frame turns to whole degrees and keeps its size.
  const handle = await page.evaluate(async () => {
    const { overlayGeometry } = await import(/* @vite-ignore */ '/src/ui/canvas/tools.ts' as string);
    return overlayGeometry((window as any).__editorForTests.session).rotationHandle as { x: number; y: number };
  });
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  await page.mouse.move(pane.x + handle.x, pane.y + handle.y);
  await page.mouse.down();
  await page.mouse.move(pane.x + handle.x + 30, pane.y + handle.y + 34, { steps: 4 });
  await page.mouse.up();
  const turned = await state(page);
  expect(turned.rotation).not.toBe(start.rotation);
  expect(turned.rotation % 1).toBe(0);
  expect(turned).toMatchObject({ size: start.size, type: start.type, paths: start.paths });

  // What is typed is taken as it is typed.
  await page.getByTestId('transformX').fill('101.25');
  await page.getByTestId('transformX').press('Enter');
  await page.getByTestId('transformAngle').fill('12.5');
  await page.getByTestId('transformAngle').press('Enter');
  if (await page.getByTestId('applyTransform').isEnabled()) await page.getByTestId('applyTransform').click();
  expect(await state(page)).toMatchObject({ origin: { x: 101.25 }, rotation: 12.5, size: start.size, type: start.type });
  if (kind === 'picture') console.log('FELDER', JSON.stringify(await page.evaluate(() => ['transformX', 'transformY', 'transformW', 'transformH', 'transformAngle'].map((id) => (document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement).value))));
});
