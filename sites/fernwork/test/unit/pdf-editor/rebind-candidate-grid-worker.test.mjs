import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// w16-native: a binding that lost its locator searched every object of its kind (dense plan A's map after a delete:
// ~40,000 text objects, 15 ms per binding). nearbyRebindCandidates hands the search only the candidates near the
// expected bounds or matrix. It must never change a result: for random pools with twins, stroke-expanded bounds and
// values right at the 0.05 / 0.5 / 1.5 limits, the search over the nearby candidates answers exactly as over all.

async function loadWorker() {
  const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
  const filename = fileURLToPath(workerUrl);
  const source = await readFile(workerUrl, 'utf8');
  const bundle = await build({ stdin: { contents: `${source}\nexport { nearbyRebindCandidates, rebindSerializedObject, fidelityBaselineYieldChannel };`,
    resolveDir: dirname(filename), sourcefile: filename }, bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['harfbuzzjs'], define: { 'import.meta.url': JSON.stringify(workerUrl.href) } });
  const instance = { exports: {} };
  new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
    { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports, filename, dirname(filename));
  return instance.exports;
}

function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

// `shared`: the matrix keeps no translation (all objects of a round share it, as the text of some plans does).
function fingerprint({ kind = 'text', e, f, width, height, content = 'c', offset = 0, shared = false }) {
  return { kind, formPath: [], contentHash: content, resourceHashes: [],
    matrix: [1, 0, 0, 1, shared ? 0 : e, shared ? 0 : f],
    bounds: [e - offset, f - offset, e + width + offset, f + height + offset] };
}

test('the nearby candidates give every rebind the answer the whole pool gives', async t => {
  const api = await loadWorker();
  t.after(() => { api.fidelityBaselineYieldChannel?.port1.close(); api.fidelityBaselineYieldChannel?.port2.close(); });
  const next = random(7);
  // Offsets at, just inside and just outside every limit of the three stages.
  const steps = [0, 0.01, 0.025, 0.0499, 0.05, 0.0501, 0.24, 0.25, 0.4999, 0.5, 0.5001, 0.74, 0.75, 1.4999, 1.5, 1.5001,
    1.99, 2, 2.01, 3.9, 4];
  let compared = 0;
  let nearbyTotal = 0;
  const statuses = new Set();
  for (let round = 0; round < 40; round += 1) {
    const shared = round % 3 === 1;
    const pool = [];
    for (let index = 0; index < 400; index += 1) {
      const e = Math.round(next() * 600 * 4) / 4;
      const f = Math.round(next() * 400 * 4) / 4;
      pool.push({ locator: `p0:o${index}`, fingerprint: fingerprint({ e, f, width: 5 + Math.round(next() * 40),
        height: 6, content: next() < 0.9 ? `t${index % 97}` : 'a', shared }) });
    }
    const expected = [];
    for (let probe = 0; probe < 30; probe += 1) {
      const base = pool[Math.floor(next() * pool.length)].fingerprint;
      const de = steps[Math.floor(next() * steps.length)] * (next() < 0.5 ? -1 : 1);
      const df = steps[Math.floor(next() * steps.length)] * (next() < 0.5 ? -1 : 1);
      const width = base.bounds[2] - base.bounds[0];
      const height = base.bounds[3] - base.bounds[1];
      if (probe % 3 === 2) {
        // Only one painted edge moved (by up to the bounds stage's 1.5) and the matrix beyond the first two
        // stages: the bounds stage decides.
        const edge = probe % 2;
        const moved = { ...base, matrix: [...base.matrix], bounds: [...base.bounds] };
        moved.matrix[4] += 0.3;
        moved.bounds[edge] += [1, 1.2, 1.4, 1.49, 1.5, 1.51][Math.floor(next() * 6)] * (next() < 0.5 ? -1 : 1);
        expected.push(moved);
        continue;
      }
      expected.push(fingerprint({ e: base.bounds[0] + de, f: base.bounds[1] + df, width, height,
        content: base.contentHash, offset: next() < 0.3 ? steps[Math.floor(next() * steps.length)] : 0, shared }));
      // A twin and a stroke-expanded copy next to it.
      if (probe % 5 === 0) {
        pool.push({ locator: `p0:twin${round}-${probe}`, fingerprint: { ...base } });
        pool.push({ locator: `p0:stroke${round}-${probe}`, fingerprint: fingerprint({ e: base.bounds[0], f: base.bounds[1],
          width, height, content: base.contentHash, offset: 3, shared }) });
      }
    }
    // Matrix within the content stage's 0.05 across a grid line, painted bounds far off: only that stage decides.
    for (const { fingerprint: base } of pool.filter(candidate => candidate.fingerprint.matrix[4] % 2 === 0).slice(0, 10)) {
      const moved = { ...base, matrix: [...base.matrix], bounds: base.bounds.map(value => value + 7) };
      moved.matrix[4] -= [0.01, 0.04, 0.0499, 0.05, 0.0501][Math.floor(next() * 5)];
      expected.push(moved);
    }
    for (const fingerprintExpected of expected) {
      const whole = api.rebindSerializedObject(fingerprintExpected, pool);
      const nearby = api.nearbyRebindCandidates(pool, fingerprintExpected);
      assert.ok(nearby.length <= pool.length);
      assert.deepEqual(api.rebindSerializedObject(fingerprintExpected, nearby), whole);
      compared += 1;
      nearbyTotal += nearby.length;
      statuses.add(whole.status);
    }
  }
  assert.ok(compared >= 1200, `${compared} rebinds compared`);
  assert.deepEqual([...statuses].sort(), ['ambiguous', 'bound', 'missing'], 'the probes reach every kind of answer');
  assert.ok(nearbyTotal / compared < 20, `a search sees ${nearbyTotal / compared} of ~400 candidates`);
});
