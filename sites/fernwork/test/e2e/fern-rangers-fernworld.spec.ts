import { expect, test } from '@playwright/test';
test.use({launchOptions:{args:['--ozone-platform=headless','--use-angle=swiftshader','--enable-unsafe-swiftshader']}});

// Exercises the actual packaged Lo/Far meshes and motion atlases, with no remote
// service or mock figure. The normal test server serves the same production files.
test('native Rangers interactions and Sturmbastion use finite, bounded render state', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.text().includes('PropertyBinding')) errors.push(message.text()); });
  await page.route('**/__rangers-native-probe', route => route.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><canvas id="screen"></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>`}));
  await page.goto('/__rangers-native-probe');
  const evidence = await page.evaluate(async () => {
    const gamePath = '/tools/js/games/fern-rangers.js', renderPath = '/tools/js/games/fern-rangers-3d.js';
    const { fernRangers } = await import(gamePath), { create } = await import(renderPath);
    const threePath='three',T=await import(threePath);
    const renderer = create(document.querySelector('#screen'));
    renderer.resize(600, 800, 1);
    const result: {index: number; finite: boolean; calls: number; mode: string}[] = [];
    for (const index of [25, 35, 50]) {
      const s = fernRangers.create(index, {sound: {play() {}}});
      await renderer.prepare(s);
      if (s.mode === 'campaign') {
        const cage = s.ents.find(e => e.kind === 'cage');
        if (cage) { s.pos = cage.d - 9; s.hit(cage, {dmg: 100000, heft: 1}); s.t += 1.3; }
        else { s.buffs.turret = 9; s.turretAt = 0; s.t = .3; }
      } else {
        for (let n = 0; n < 900; n++) s.update(1/60);
      }
      if(index===35){const template=await renderer.art.template('TURRET_DROP','lo');template.scene.updateMatrixWorld(true);let error=0;const v=new T.Vector3(),raw=new T.Vector3();template.scene.traverse(o=>{if(!o.isSkinnedMesh)return;o.skeleton.update();for(let i=0;i<o.geometry.attributes.position.count;i++){raw.fromBufferAttribute(o.geometry.attributes.position,i);v.copy(raw);o.applyBoneTransform(i,v);error=Math.max(error,v.distanceTo(raw));}});if(error>1e-5)throw new Error('Turret static rest does not match skinned bind pose: '+error);}
      renderer.render(s, {dark: false, reduced: true});
      let finite = true;
      renderer.scene.traverse(o => { if (!o.matrixWorld.elements.every(Number.isFinite)) finite = false; });
      result.push({index, finite, calls: renderer.renderer.info.render.calls, mode: s.mode});
    }
    renderer.dispose();
    return result;
  });
  expect(evidence).toHaveLength(3);
  expect(evidence.every(entry => entry.finite && entry.calls > 0 && entry.calls < 160)).toBe(true);
  expect(evidence.at(-1)?.mode).toBe('sturmbastion');
  expect(errors).toEqual([]);
});
