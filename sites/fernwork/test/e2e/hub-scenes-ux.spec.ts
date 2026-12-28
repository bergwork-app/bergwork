import { expect, test } from '@playwright/test';
import { tempo } from '../support/tempo';
import { GAME_IDS, GPU_ARGS, canvasBox, openHub, project, settled, tapScene, watchErrors } from './hub-touch-helpers';

test.use({ video: 'off', launchOptions: { args: GPU_ARGS } });
test.setTimeout(120_000);

const SIZES = [[1440, 900], [1280, 720], [1024, 768], [820, 390]] as const;

for (const [w, h] of SIZES) {
  test(`overview shows all four cabinets and three characters at ${w}x${h}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: w, height: h });
    await openHub(page);
    const canvas = await canvasBox(page);
    expect(await page.evaluate(() => (window as any).__hubView.cabinetCount)).toBe(4);
    expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
    const inside = (b: any, what: string) => {
      expect(b.left, what).toBeGreaterThanOrEqual(canvas.x - 1); expect(b.right, what).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
      expect(b.top, what).toBeGreaterThanOrEqual(canvas.y - 1); expect(b.bottom, what).toBeLessThanOrEqual(canvas.y + canvas.height + 1);
    };
    for (let i = 0; i < 4; i++) inside(await project(page, 'cabinet', i), `cabinet ${i}`);
    for (const id of ['PROFESSOR_OWLBERT', 'PIP_KESSEL', 'MAYOR_TORTELLINI']) inside(await project(page, 'actor', id), id);
    await expect(page.locator('.hb-play')).toBeHidden();
    expect(errors).toEqual([]);
  });
}

test('tapping a cabinet focuses it, shows Play and progress under the screen, Play starts the game', async ({ page }) => {
  const errors = watchErrors(page);
  await openHub(page);
  for (let i = 0; i < 4; i++) {
    await tapScene(page, 'cabinet', i);
    expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe(GAME_IDS[i]);
    const play = page.locator('.hb-btn--play'); await expect(play).toBeVisible();
    const pb = (await play.boundingBox())!, screen = await project(page, 'screen', i);
    expect(pb.height).toBeGreaterThanOrEqual(48);
    expect(pb.y).toBeGreaterThan(screen.y);
    await expect(page.locator('.hb-play__progress')).toContainText(/★ \d+ \/ \d+/);
    await expect(page.locator('.hb-play__progress')).toContainText(/levels cleared/);
    await page.keyboard.press('Escape');
    await settled(page);
    expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
    await expect(page.locator('.hb-play')).toBeHidden();
  }
  await tapScene(page, 'cabinet', 2);
  await page.locator('.hb-back').click(); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
  await tapScene(page, 'cabinet', 1);
  await page.locator('.hb-btn--play').click();
  await expect(page).toHaveURL(/#pips-tower$/);
  expect(errors).toEqual([]);
});

test('tapping empty space leaves the focused cabinet', async ({ page }) => {
  await openHub(page);
  await tapScene(page, 'cabinet', 0);
  const c = await canvasBox(page);
  await page.mouse.click(c.x + c.width * .03, c.y + c.height * .5); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
});

test('each character opens a bubble; every answer shows its panel inside the viewport', async ({ page }) => {
  const errors = watchErrors(page);
  await openHub(page);
  const script: [string, string, string[]][] = [
    ['PROFESSOR_OWLBERT', 'Need better gear for the road?', ['Workshop', 'Tournament ring', 'Not now']],
    ['MAYOR_TORTELLINI', 'Fernhaven always needs a hand.', ['Today’s quests', 'Not now']],
    ['PIP_KESSEL', 'Want to see my tools?', ['Gear', 'Save game', 'Not now']],
  ];
  const vp = page.viewportSize()!;
  for (const [id, line, answers] of script) {
    await tapScene(page, 'actor', id);
    const bubble = page.locator('.hb-bubble');
    await expect(bubble).toContainText(line);
    await expect(bubble.locator('[data-answer]')).toHaveText(answers);
    for (const [i, label] of answers.entries()) {
      if (label === 'Not now') continue;
      await bubble.locator('[data-answer]').nth(i).click();
      await expect(bubble.locator('h2')).toHaveText(label.replace('Today’s quests', 'Today’s quests'));
      const b = (await bubble.boundingBox())!;
      expect(b.width).toBeLessThanOrEqual(360.5); expect(b.height).toBeLessThanOrEqual(vp.height * .86 + 1);
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
      await bubble.locator('[data-act="close"]').click();
      await expect(bubble).toBeHidden();
      await tapScene(page, 'actor', id);
    }
    await bubble.locator('[data-answer]').last().click();
    await expect(bubble).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test('workshop purchase, tournament ring, quests and save code work from the bubbles', async ({ page }) => {
  await openHub(page, { coins: 500 });
  await tapScene(page, 'actor', 'PROFESSOR_OWLBERT');
  await page.locator('[data-answer="workshop"]').click();
  await page.locator('[data-buy="rangers-squad"]').click();
  await expect(page.locator('.hb-balance')).toContainText('380');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fw:games:profile:v1')!).upgrades['rangers-squad'])).toBe(1);
  await page.locator('[data-act="close"]').click();

  await tapScene(page, 'actor', 'PROFESSOR_OWLBERT');
  await page.locator('[data-answer="ring"]').click();
  await page.locator('[data-ring="gold"]').click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fw:games:profile:v1')!).cosmetics.equipped['tournament-ring'])).toBe('gold');
  await page.locator('[data-act="close"]').click();

  await tapScene(page, 'actor', 'MAYOR_TORTELLINI');
  await page.locator('[data-answer="quests"]').click();
  await page.locator('[data-job="stars"]').click();
  await expect(page.locator('[data-job="stars"]')).toBeDisabled();
  await expect(page.locator('.hb-bubble')).toContainText('0 / 3');
  await page.locator('[data-act="close"]').click();

  await tapScene(page, 'actor', 'PIP_KESSEL');
  await page.locator('[data-answer="save"]').click();
  await page.locator('[data-act="export"]').click();
  const code = await page.locator('.hb-code').inputValue();
  expect(code).toMatch(/^FWG1\./);
  await page.locator('.hb-code').fill('nonsense'); await page.locator('[data-act="import"]').click();
  await expect(page.locator('[data-save-status]')).toContainText('not a Fernwork');
  await page.locator('.hb-code').fill(code); await page.locator('[data-act="import"]').click();
  await expect(page.locator('[data-save-status]')).toContainText('Save loaded');
});

test('Pip himself changes outfit: the standing model is swapped, no second model, the choice persists', async ({ page }) => {
  const errors = watchErrors(page);
  await openHub(page);
  const count = () => page.evaluate(() => { let n = 0; (window as any).__hubView.scene.traverse((o: any) => { if (o.isSkinnedMesh) n++; }); return n; });
  const before = await count();
  expect(await page.evaluate(() => (window as any).__hubView.pipModels)).toBe('PIP_KESSEL');
  await tapScene(page, 'actor', 'PIP_KESSEL');
  await page.locator('[data-answer="gear"]').click();
  await settled(page);
  await page.locator('[data-form="1"]').click();
  await page.waitForFunction(() => (window as any).__hubView.pipModels === 'PIP_FIRE_THROW', null, { timeout: 30_000 });
  await page.waitForFunction(() => !(window as any).__hubView.formBusy, null, { timeout: 10_000 });
  await expect(page.locator('[data-form-note]')).toContainText('Fire throw');
  await expect(page.locator('[data-form="1"]')).toHaveAttribute('aria-pressed', 'true');
  expect(await count()).toBe(before);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fw:games:profile:v1')!).cosmetics.equipped['pip-form'])).toBe('PIP_FIRE_THROW');
  await page.locator('[data-act="close"]').click();
  await settled(page);
  await page.reload(); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.pipModels)).toBe('PIP_FIRE_THROW');
  expect(errors).toEqual([]);
});

test('tapping a character moves the camera to a close two-shot and closing returns to the overview', async ({ page }) => {
  await openHub(page);
  const pos = () => page.evaluate(() => (window as any).__hubView.camera.position.toArray());
  const start = await pos();
  const b = await project(page, 'actor', 'PROFESSOR_OWLBERT');
  await page.mouse.click(b.x, b.y);
  await page.waitForFunction(() => (window as any).__hubView.moving, null, { timeout: 2000 });
  await settled(page);
  const talk = await pos();
  expect(Math.hypot(talk[0] - start[0], talk[1] - start[1], talk[2] - start[2])).toBeGreaterThan(4);
  const head = await project(page, 'head', 'PROFESSOR_OWLBERT'), c = await canvasBox(page);
  expect(head.x).toBeLessThan(c.x + c.width * .5);
  const bubble = await page.locator('.hb-bubble').boundingBox();
  expect(bubble!.x).toBeGreaterThan(head.x);
  await page.keyboard.press('Escape'); await settled(page);
  const back = await pos();
  expect(Math.hypot(back[0] - start[0], back[1] - start[1], back[2] - start[2])).toBeLessThan(.05);
  expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
});

test('theme switch re-themes the scene live', async ({ page }) => {
  await openHub(page, { theme: 'light' });
  const light = await page.evaluate(() => (window as any).__hubView.palette);
  const shotLight = await page.locator('.gm-hub__canvas').screenshot();
  const messung = tempo.start();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForFunction(() => (window as any).__hubView.palette.dark === true);
  const timing = await page.evaluate(() => (window as any).__hubView.timings.theme);
  await expect.poll(() => page.evaluate(() => (window as any).__hubView.wiping), { timeout: 30_000 }).toBe(false);
  const dark = await page.evaluate(() => (window as any).__hubView.palette);
  expect(light.dark).toBe(false); expect(dark.dark).toBe(true);
  // Not the accent fill: "Graphit" is the same grey in both themes (Rückmeldung 2026-12-18). The page and the ink on it differ.
  expect(light.bg).not.toBe(dark.bg);
  expect(light['text-1']).not.toBe(dark['text-1']);
  expect(Buffer.compare(shotLight, await page.locator('.gm-hub__canvas').screenshot())).not.toBe(0);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.waitForFunction(() => (window as any).__hubView.palette.dark === false);
  messung.unter('theme switch, apply', timing.apply, 50);
  messung.unter('theme switch, total', timing.total, 400);
});

test('keyboard: arrows cycle cabinets, Enter plays, Escape backs out, every button is reachable by Tab', async ({ page }) => {
  await openHub(page);
  await page.keyboard.press('ArrowRight'); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('fern-rangers');
  await page.keyboard.press('ArrowRight'); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('pips-tower');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('tanks');
  await page.keyboard.press('Escape'); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.overview)).toBe(true);
  await page.keyboard.press('ArrowRight'); await settled(page);
  expect(await page.evaluate(() => (window as any).__hubView.focus)).toBe('tanks');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#tanks$/);
  await page.goto('about:blank');

  await openHub(page);
  const seen = new Set<string>();
  await page.evaluate(() => (document.querySelector('.gm-hub__canvas') as HTMLElement).focus?.());
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); const label = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''); seen.add(label); }
  for (const name of ['Fern Rangers', 'Pip’s Tower', 'Fernling-Arena', 'Bounce Brigade', 'Owlbert', 'Tortellini', 'Pip']) expect([...seen].some(t => t.includes(name)), name).toBe(true);
});

test('reduced motion cuts instantly', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHub(page);
  await tapScene(page, 'cabinet', 3);
  expect(await page.evaluate(() => (window as any).__hubView.moving)).toBe(false);
});
