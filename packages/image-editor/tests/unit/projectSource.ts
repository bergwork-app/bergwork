import { zipSync } from 'fflate';
import { expect } from 'vitest';
import { PRO_DOCUMENT_LIMITS as limits, newLayer } from '../../src/core/document';
import { makeTransform } from '../../src/core/geometry';
import { RasterResidency, TileCache } from '../../src/core/storage';
import { decodeImageAsset, decodeImageFile } from '../../src/io/imageImport';
import { cpuCompositeRegion } from '../../src/render/cpuRender';
import { readArchive, verifyProjectSave, writeArchiveStreaming } from '../../src/io/project';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';

export async function checkProjectSource(bytes: Uint8Array) {
  const raster = await decodeImageFile(bytes, limits.maxPixels, limits);
  const { width, height } = raster;
  const layer = newLayer({ id: 'pixels', name: 'Image', raster, transform: makeTransform({ x: 0, y: 0 }, { width, height }) });
  const doc = { id: 'source', width, height, resolution: 72, layers: [layer], selection: null };
  const archive = await writeArchiveStreaming(doc, 'Picture', 'pixels');
  await verifyProjectSave(archive.blob, archive.manifest, limits, archive.sourceHeaders);
  const archives = [archive.blob];
  if (raster.format === 'rgba16' && raster.source?.mime === 'image/png') {
    // Writers now canonicalize 16-bit images. Exercise older projects retaining the input as well.
    const original = { ...archive.manifest.assets[0]!, sha256: raster.source.sha256 };
    const manifest = { ...archive.manifest, assets: [original] };
    const zipped = zipSync({ 'manifest.json': new TextEncoder().encode(JSON.stringify(manifest)),
      [original.path]: [bytes, { level: 0 }] });
    archives.push(new Blob([zipped as BlobPart]));
  }
  for (const blob of archives) {
    const residency = new RasterResidency(new TileCache(new MemoryScratchHost(), 16 * 1024 * 1024));
    const loaded = await readArchive(blob, (data) => decodeImageAsset(data, limits.maxPixels, limits), limits, residency);
    const result = loaded.document.layers[0]!.raster!;
    const lease = await residency.ensureResident([result]);
    try {
      // The export renderer accepts regions up to 30,000 px per side. Compare every column of wide images.
      for (let x = 0; x < width; x += 16_384) {
        const rect = { x, y: 0, width: Math.min(width - x, 16_384), height };
        expect(Buffer.compare(cpuCompositeRegion(doc, rect), cpuCompositeRegion(loaded.document, rect))).toBe(0);
      }
      expect(result.format).toBe(raster.format);
      expect(Buffer.compare(Buffer.from(result.toPixelsNative().buffer), Buffer.from(raster.toPixelsNative().buffer))).toBe(0);
    } finally { lease.release(); }
  }
}
