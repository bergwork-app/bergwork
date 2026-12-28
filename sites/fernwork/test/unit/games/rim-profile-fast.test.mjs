import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const threeURL = new URL('../../../tools/vendor/three-0.170.0/three.module.min.js', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, next) { return specifier === 'three' ? { url: threeURL, shortCircuit: true } : next(specifier, context); } });
const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
globalThis.location = { search: '' };
const T = await import(threeURL);
const { rimProfile, heightGrid } = await import('../../../tools/js/games/world/rim-profile.js');
hook.deregister();

// reference: the straight Raycaster loop the profile used before the bucket grid
function reference(root, hx, hz) {
  root.updateMatrixWorld(true);
  const ray = new T.Raycaster(), down = new T.Vector3(0, -1, 0), meshes = [];
  root.traverse((n) => { if (n.isMesh && [n.material].flat().every((m) => !m.transparent)) meshes.push(n); });
  return (x, z) => { ray.set(new T.Vector3(x, 80, z), down); const hit = ray.intersectObjects(meshes, false)[0]; return hit ? hit.point.y : NaN; };
}

for (const side of [T.FrontSide, T.BackSide, T.DoubleSide]) {
  test(`height grid matches Raycaster (side ${side})`, () => {
    const geo = new T.PlaneGeometry(30, 24, 40, 32); geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, 2 + Math.sin(p.getX(i) * .7) * Math.cos(p.getZ(i) * .5) * 1.5 + (i % 7) * .05);
    const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ side }));
    mesh.position.set(1, .5, -2); mesh.rotation.y = .3; mesh.updateMatrixWorld(true);
    const root = new T.Group(); root.add(mesh);
    const ref = reference(root, 12, 10), grid = heightGrid([mesh]);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let hits = 0;
    for (let k = 0; k < 400; k++) {
      const x = -20 + rnd() * 40, z = -20 + rnd() * 40, want = ref(x, z), got = grid(x, z);
      if (Number.isNaN(want)) assert.equal(got, -Infinity, `miss ${x},${z}`);
      else { hits++; assert.ok(Math.abs(got - want) < 1e-4, `${x},${z}: ${got} vs ${want}`); }
    }
    assert.ok(hits > 100 || side === T.BackSide);
  });
}

test('rimProfile heights equal the Raycaster heights on a ridged slab', () => {
  const geo = new T.BoxGeometry(24, 3, 20, 24, 3, 20);
  const mesh = new T.Mesh(geo, new T.MeshBasicMaterial());
  const root = new T.Group(); root.add(mesh); mesh.position.y = 1;
  const rim = rimProfile(root, 12, 10), ref = reference(root, 12, 10);
  for (const [x, z] of [[0, -9.6], [6, -9.6], [-11.6, 3], [11.6, -4], [3, 9.6]]) assert.ok(Math.abs(rim.edge(x, z) - ref(x, z)) < 1e-4, `${x},${z}`);
});
