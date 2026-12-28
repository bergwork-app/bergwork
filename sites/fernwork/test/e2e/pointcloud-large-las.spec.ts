import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const configuredFile = process.env.POINTCLOUD_LAS_FILE;
const lasFile = configuredFile ? resolve(configuredFile) : '';

function readLasPointCount(path: string) {
  const bytes = Buffer.alloc(375);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, bytes, 0, bytes.length, 0);
  } finally {
    closeSync(fd);
  }
  if (bytes.toString('ascii', 0, 4) !== 'LASF') throw new Error('Test file is not LAS.');
  const legacyCount = bytes.readUInt32LE(107);
  if (bytes[25] >= 4 && bytes.length >= 255) {
    const extendedCount = Number(bytes.readBigUInt64LE(247));
    if (extendedCount > 0) return extendedCount;
  }
  return legacyCount;
}

test.describe('large LAS streaming import', () => {
  test.skip(!lasFile || !existsSync(lasFile), 'Set POINTCLOUD_LAS_FILE to a local LAS file.');

  test('loads the complete file into a sharded octree', async ({}, testInfo) => {
    test.setTimeout(30 * 60_000);
    const source = statSync(lasFile);
    const expectedPoints = readLasPointCount(lasFile);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const context = await chromium.launchPersistentContext(testInfo.outputPath('profile'), {
      headless: true,
      viewport: { width: 1440, height: 900 },
    });
    const page = context.pages()[0] || await context.newPage();
    try {
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('pageerror', (error) => pageErrors.push(error.message));

      const baseUrl = test.info().project.use.baseURL;
      await page.goto(`${baseUrl}/tools/viewers#pointcloud`);
      const storageBefore = await page.evaluate(() => navigator.storage.estimate());
      console.log(`Browser storage before LAS import: ${JSON.stringify(storageBefore)}`);
      const notice = page.getByRole('dialog', { name: 'Storage notice' });
      if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).click();

      await page.locator('#tab-pointcloud input[type="file"]').setInputFiles(lasFile);
      await expect(page.locator('#pcv-file')).toContainText(basename(lasFile));
      await expect(page.locator('#pcv-loading')).toBeHidden({ timeout: 25 * 60_000 });
      await expect(page.locator('#pcv-empty')).toBeHidden();
      await expect(page.locator('#pcv-status')).toContainText('points');
      await expect(page.locator('#pcv-wrap canvas.pcv-canvas')).toBeVisible();

      const cache = await page.evaluate(async ({ sourceSize }) => {
        const root = await navigator.storage.getDirectory();
        const base = await root.getDirectoryHandle('oo-pointcloud-v1');
        for await (const [, entry] of base.entries()) {
          if (entry.kind !== 'directory') continue;
          try {
            const metadataHandle = await (entry as FileSystemDirectoryHandle).getFileHandle('metadata.json');
            const metadata = JSON.parse(await (await metadataHandle.getFile()).text());
            if (metadata?.format !== 'las' || metadata?.source?.size !== sourceSize) continue;
            const nodes = Array.isArray(metadata.nodes) ? metadata.nodes : [];
            return {
              sourceSize: metadata.source.size,
              totalPoints: metadata.totalPoints,
              storedPoints: metadata.storedPoints,
              nodeCount: nodes.length,
              nodeBytes: nodes.reduce((sum, node) => sum + Number(node.byteLength || 0), 0),
              files: [...new Set(nodes.map((node) => node.file))],
              segmentCount: nodes.reduce((sum, node) => sum + (node.segments?.length || 0), 0),
            };
          } catch {
            // Ignore unrelated or incomplete caches.
          }
        }
        return null;
      }, { sourceSize: source.size });

      expect(cache).not.toBeNull();
      expect(cache?.sourceSize).toBe(source.size);
      expect(cache?.totalPoints).toBe(expectedPoints);
      expect(cache?.storedPoints).toBe(expectedPoints);
      expect(cache?.nodeCount).toBeGreaterThan(0);
      expect(cache?.nodeBytes).toBe((cache?.storedPoints || 0) * 16);
      expect(cache?.files).toEqual(['las-points.bin']);
      expect(cache?.segmentCount).toBeGreaterThan(0);

      await page.evaluate(() => {
        const browserWindow = window as typeof window & {
          THREE?: any;
          __pcvResidencyAudit?: { camera: any; removed: string[]; removedVisible: string[] };
        };
        const THREE = browserWindow.THREE;
        if (!THREE) throw new Error('Three.js is not available for the residency audit.');
        browserWindow.__pcvResidencyAudit = { camera: null, removed: [], removedVisible: [] };

        const rendererPrototype = THREE.WebGLRenderer.prototype;
        const originalRender = rendererPrototype.render;
        rendererPrototype.render = function residencyAuditRender(scene: any, renderCamera: any) {
          if (browserWindow.__pcvResidencyAudit) browserWindow.__pcvResidencyAudit.camera = renderCamera;
          return originalRender.call(this, scene, renderCamera);
        };

        const objectPrototype = THREE.Object3D.prototype;
        const originalRemove = objectPrototype.remove;
        objectPrototype.remove = function residencyAuditRemove(...objects: any[]) {
          const audit = browserWindow.__pcvResidencyAudit;
          const renderCamera = audit?.camera;
          for (const object of objects) {
            if (!audit || !object?.name?.startsWith('pcv-octree-') || object.name === 'pcv-octree-root') continue;
            audit.removed.push(object.name);
            const bounds = object.geometry?.boundingBox;
            if (!renderCamera || !bounds) continue;
            renderCamera.updateMatrixWorld(true);
            object.updateMatrixWorld(true);
            const matrix = new THREE.Matrix4().multiplyMatrices(
              renderCamera.projectionMatrix,
              renderCamera.matrixWorldInverse,
            );
            const frustum = new THREE.Frustum().setFromProjectionMatrix(matrix);
            const worldBounds = bounds.clone().applyMatrix4(object.matrixWorld);
            const radius = worldBounds.getSize(new THREE.Vector3()).length() / 2;
            worldBounds.expandByScalar(radius * 0.2);
            if (frustum.intersectsBox(worldBounds)) audit.removedVisible.push(object.name);
          }
          return originalRemove.apply(this, objects);
        };
      });

      const canvas = page.locator('#pcv-wrap canvas.pcv-canvas');
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox).not.toBeNull();
      const centerX = canvasBox!.x + canvasBox!.width * 0.5;
      const centerY = canvasBox!.y + canvasBox!.height * 0.5;
      const clearResidencyAudit = () => page.evaluate(() => {
        const audit = (window as any).__pcvResidencyAudit;
        audit.removed.length = 0;
        audit.removedVisible.length = 0;
      });
      const readResidencyAudit = () => page.evaluate(() => {
        const audit = (window as any).__pcvResidencyAudit;
        return { removed: [...audit.removed], removedVisible: [...audit.removedVisible] };
      });

      await page.waitForTimeout(2_000);
      await clearResidencyAudit();
      await page.waitForTimeout(2_500);
      expect((await readResidencyAudit()).removed).toEqual([]);

      await page.mouse.move(centerX, centerY);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(centerX + 180, centerY + 70, { steps: 12 });
      await page.mouse.up({ button: 'right' });
      await page.waitForTimeout(2_000);
      expect((await readResidencyAudit()).removed).toEqual([]);

      await clearResidencyAudit();
      await page.mouse.move(centerX, centerY);
      await page.mouse.down({ button: 'left' });
      await page.mouse.move(centerX + 230, centerY + 90, { steps: 16 });
      await page.mouse.up({ button: 'left' });
      await page.waitForTimeout(4_000);
      expect((await readResidencyAudit()).removedVisible).toEqual([]);

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      console.log(`Loaded LAS octree: ${JSON.stringify(cache)}`);
    } finally {
      await context.close();
    }
  });
});
