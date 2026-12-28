import test from 'node:test';
import assert from 'node:assert/strict';
import { probeAlphatransPositiveLifecycle } from '../../helpers/probe-alphatrans-positive-lifecycle.mjs';

test('alphatrans text and image preserve siblings through forward cold and exact inverse second cold', async () => {
  const lifecycle = await probeAlphatransPositiveLifecycle();
  assert.equal(lifecycle.ok, true);
  assert.equal(lifecycle.sourceSha256, '234c0ab8e9458f4d17133b08d2b66170eeb92be2a80e1508aa5117a2bf568f63');
  assert.deepEqual(lifecycle.results.map(result => result.kind), ['text', 'image']);
  for (const result of lifecycle.results) {
    assert.equal(result.originalHandleStable, true, `${result.kind}: live document handle changed`);
    assert.notEqual(result.forwardRaster, result.baselineRaster, `${result.kind}: forward mutation was not visible`);
    assert.ok(result.outsidePixels > 0, `${result.kind}: no non-target sibling pixels were compared`);
    assert.equal(result.inverseRaster, result.baselineRaster, `${result.kind}: inverse did not restore baseline raster`);
    assert.equal(result.inverseColdRaster, result.baselineRaster, `${result.kind}: second cold did not retain inverse raster`);
    assert.equal(result.coldObjects, result.sourceObjects, `${result.kind}: forward cold changed object count`);
    assert.notDeepEqual(result.movedBounds, result.originalBounds, `${result.kind}: forward bounds did not move`);
    assert.ok(result.forwardBytes > 0 && result.inverseBytes > 0, `${result.kind}: cold artifacts were empty`);
  }
});
