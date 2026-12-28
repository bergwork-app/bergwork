// Image Size left the effects of a layer, the guides and the artboards at their old size: a shadow of 20 px stayed 20 px on a picture
// twice as large. As in Photoshop (Scale Styles) they grow with the picture now.
import { describe, expect, it } from 'vitest';
import { resizeImage } from '../../src/core/canvasOps';
import { compositeRegion } from '../../src/core/composite';
import { newLayer, type CanvasDocument, type Layer } from '../../src/core/document';
import { documentWithLayerEffects } from '../../src/core/effects';
import { isValidLayerEffect } from '../../src/core/effects/validate';
import { makeTransform } from '../../src/core/geometry';
import type { LayerEffect } from '../../src/core/model';
import { Raster } from '../../src/core/raster';

const color = { red: 0, green: 0, blue: 0 }, common = { schemaVersion: 1 as const, enabled: true, opacity: 1 };
const EFFECTS: LayerEffect[] = [
  { ...common, kind: 'dropShadow', angle: 135, distance: 12, blur: 6, size: 6, color },
  { ...common, kind: 'stroke', width: 5, position: 'outside', color },
  { ...common, kind: 'outerGlow', color, blendMode: 'normal', spread: 40, size: 8, contour: 'linear', noise: 0 },
  { ...common, kind: 'innerShadow', blendMode: 'normal', color, angle: 120, useGlobalLight: false, distance: 7, choke: 20, size: 5, contour: 'linear' },
  { ...common, kind: 'innerGlow', blendMode: 'normal', color, source: 'edge', choke: 30, size: 6, contour: 'linear' },
  { ...common, kind: 'satin', blendMode: 'normal', color, angle: 19, distance: 9, size: 10, invert: true, contour: 'linear' },
];
function square(effects: LayerEffect[]): CanvasDocument {
  const white = Raster.fromPixels(40, 40, 4, new Uint8Array(40 * 40 * 4).fill(255));
  return { id: 'doc', width: 120, height: 120, resolution: 72, selection: null,
    layers: [newLayer({ id: 'square', name: 'Square', raster: white, transform: makeTransform({ x: 40, y: 40 }, { width: 40, height: 40 }), effects })] };
}
const PLAIN = { transform: (layer: Layer) => layer.transform, maskPlacement: () => null, raster: (layer: Layer) => layer.raster, maskRaster: () => null };
const drawn = (doc: CanvasDocument) => compositeRegion(documentWithLayerEffects(doc, PLAIN), { x: 0, y: 0, width: doc.width, height: doc.height }).rgba;

describe('Image Size takes everything along that is measured in pixels', () => {
  it.each(EFFECTS.map((effect) => [effect.kind, effect] as const))('%s looks the same on a picture of another size', (_kind, effect) => {
    for (const size of [240, 60]) {
      const before = square([effect]), was = drawn(before), is = drawn(resizeImage(before, size, size, 72)), scale = size / 120;
      let apart = 0, plain = 0;
      const without = drawn(square([]));
      for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) {
        const at = (y * 120 + x) * 4, to = (Math.floor((y + 0.5) * scale) * size + Math.floor((x + 0.5) * scale)) * 4;
        for (let c = 0; c < 4; c++) { apart += Math.abs(was[at + c]! - is[to + c]!); plain += Math.abs(was[at + c]! - without[at + c]!); }
      }
      expect(plain, 'the effect shows').toBeGreaterThan(20_000);
      expect(apart / plain, `at ${size} px, against how much the effect changes`).toBeLessThan(size < 120 ? 0.35 : 0.25); // half a pixel weighs more there
    }
  });

  it('bevel and patterns grow as well, percentages and angles stay, and the record can be saved', () => {
    const bevel: LayerEffect = { ...common, kind: 'bevelEmboss', style: 'innerBevel', technique: 'smooth', depth: 100, direction: 'up', size: 20, soften: 3,
      angle: 120, altitude: 30, useGlobalLight: true, highlightMode: 'screen', highlightColor: color, highlightOpacity: 0.5, shadowMode: 'multiply',
      shadowColor: color, shadowOpacity: 0.5, glossContour: 'linear' };
    const pattern: LayerEffect = { ...common, kind: 'patternOverlay', blendMode: 'normal', resourceId: 'p', patternWidth: 8, patternHeight: 8, scale: 50, angle: 10,
      linkWithLayer: true, phase: { x: 3, y: 4 } };
    const next = resizeImage(square([bevel, pattern]), 240, 240, 72).layers[0]!.effects;
    expect(next).toEqual([{ ...bevel, size: 40, soften: 6 }, { ...pattern, scale: 100, phase: { x: 6, y: 8 } }]);
    for (const effect of resizeImage(square([...EFFECTS, bevel, pattern]), 7200, 7200, 72, 'Nearest').layers[0]!.effects) expect(isValidLayerEffect(effect), effect.kind).toBe(true);
  });

  it('guides and artboards stay on the picture under them; a change of the resolution alone moves nothing', () => {
    const doc: CanvasDocument = { ...square(EFFECTS),
      guides: [{ id: 'v', orientation: 'vertical', position: 30 }, { id: 'h', orientation: 'horizontal', position: 45 }],
      artboards: [{ x: 0, y: 0, width: 61, height: 120 }, { x: 61, y: 0, width: 59, height: 120 }].map((rect, index) => ({
        id: `board-${index}`, name: 'Board', rect, background: { ...color, alpha: 1 }, colorLabel: 'none' as const })) };
    const next = resizeImage(doc, 180, 240, 72);
    expect(next.guides!.map((guide) => guide.position)).toEqual([45, 90]);
    expect(next.artboards!.map((board) => board.rect)).toEqual([{ x: 0, y: 0, width: 92, height: 240 }, { x: 92, y: 0, width: 88, height: 240 }]);
    const print = resizeImage(doc, 120, 120, 300, false);
    expect([print.guides, print.artboards, print.layers[0]!.effects]).toEqual([doc.guides, doc.artboards, EFFECTS]);
  });
});
