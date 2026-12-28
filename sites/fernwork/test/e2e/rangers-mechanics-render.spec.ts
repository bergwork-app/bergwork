import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--ozone-platform=headless', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });

test('native campaign and bonus rendering cannot change combat state or seeded outcomes', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/__rangers-mechanics', route => route.fulfill({ contentType: 'text/html', body:
    '<canvas id="screen"></canvas><script type="importmap">{"imports":{"three":"/tools/vendor/three-0.170.0/three.module.min.js"}}</script>',
  }));
  await page.goto('/__rangers-mechanics');
  const rows = await page.evaluate(async () => {
    const gamePath = '/tools/js/games/fern-rangers.js', renderPath = '/tools/js/games/fern-rangers-3d.js';
    const bonusPath = '/tools/js/games/fern-rangers-sturmbastion.js', botPath = '/test/unit/games/fern-rangers-bot.mjs';
    const { fernRangers } = await import(gamePath), { create } = await import(renderPath);
    const { sturmTarget } = await import(bonusPath), { botTarget, botGrenade } = await import(botPath);
    const r = create(document.querySelector('#screen')); r.resize(430, 800, 1);
    const hud = document.createElement('canvas'); hud.width = 430; hud.height = 800;
    const context = hud.getContext('2d');
    const fields = [
      't', 'pos', 'px', 'tx', 'speed', 'n', 'radius', 'squeeze', 'formationSqueeze', 'score', 'kills', 'peak',
      'weapon', 'rateMul', 'grenades', 'grenadeCd', 'throws', 'buffs', 'revives', 'turretX', 'turretAcc',
      'ents', 'boss', 'shots', 'lanes', 'heft', 'laneAcc', 'waveFront', 'waveAwake', 'waveHold', 'goal',
      'result', 'hurtLog', 'groups', 'reserve', 'base', 'core', 'barrier', 'wave', 'emit', 'acc',
      'reinforcements', 'recalled', 'enemyMass', 'gateActivations', 'spawned',
    ];
    const snapshot = s => JSON.stringify(Object.fromEntries(fields.map(k => [k, s[k]])));
    const rows: { index: number; frames: number; renders: number; calls: number }[] = [];
    try {
      for (const index of [0, 27, 43, 50]) {
        const a = fernRangers.create(index), b = fernRangers.create(index);
        // Jump both identical sessions to the fork/boss under audit; this is
        // renderer isolation, not a replacement for full campaign replays.
        if (index === 27) a.pos = b.pos = a.ents.find(e => e.kind === 'fork').d - 2;
        if (a.boss) a.pos = b.pos = a.boss.d - 20;
        const before = snapshot(a);
        await r.prepare(a);
        if (snapshot(a) !== before) throw new Error(`prepare mutated mechanics at level ${index + 1}`);
        let renders = 0, frames = 0;
        for (; frames < 1800 && !a.result; frames++) {
          for (const s of [a, b]) {
            s.tx = s.mode === 'sturmbastion' ? sturmTarget(s) : botTarget(s);
            if (s.mode !== 'sturmbastion') botGrenade(s);
            s.update(1 / 60);
          }
          if (frames % 90 === 0) {
            const before = snapshot(a);
            r.render(a, { dark: false, reduced: false });
            a.render(context, { gl: r, w: 430, h: 800, dark: false, reduced: false });
            if (snapshot(a) !== before) throw new Error(`render mutated mechanics at level ${index + 1}, frame ${frames}`);
            renders++;
          }
          if (snapshot(a) !== snapshot(b)) throw new Error(`rendered/non-rendered paths diverged at level ${index + 1}, frame ${frames}`);
        }
        if (a.rand && a.rand() !== b.rand()) throw new Error(`render consumed gameplay RNG at level ${index + 1}`);
        rows.push({ index, frames, renders, calls: r.renderer.info.render.calls });
      }
    } finally { r.dispose(); }
    return rows;
  });
  expect(rows.map(r => r.index)).toEqual([0, 27, 43, 50]);
  expect(rows.every(r => r.renders > 0 && r.calls > 0)).toBe(true);
  expect(errors).toEqual([]);
});
