// A simple Momo player for tests: walks away from nearby enemies (the closest count most), steps out of marked
// hazards and goo, keeps off the arena wall, stays near the generator on defend levels and picks the first card.
// Good enough to prove a level can be won; not a perfect player.
const out = { x: 0, y: 0 };

export function botMove(s) {
  let fx = 0, fy = 0;
  const en = s.en.items;
  let closest = Infinity;
  for (let i = 0; i < s.en.n; i++) {
    const e = en[i];
    if (e.dead || e.hidden) continue;
    const dx = s.x - e.x, dy = s.y - e.y, dist = Math.hypot(dx, dy) || 0.01, d = Math.max(0.2, dist - e.r);
    if (d < closest) closest = d;
    if (d > 7) continue;
    const w = Math.min(4, (e.boss ? 5 : e.elite ? 2.5 : 1) / (d * d));
    fx += (dx / dist) * w; fy += (dy / dist) * w;
  }
  // marked hazards: get out of the circle or off the line, hard
  for (let i = 0; i < s.haz.n; i++) {
    const h = s.haz.items[i];
    if (h.kind === 0) {
      const dx = s.x - h.x, dy = s.y - h.y, d = Math.hypot(dx, dy) || 0.01;
      if (d < h.r + 1.2) { const w = 30 * (h.r + 1.2 - d) / (h.r + 1.2) + 4; fx += (dx / d) * w; fy += (dy / d) * w; }
    } else {
      const ax = h.x2 - h.x, ay = h.y2 - h.y, l2 = ax * ax + ay * ay || 1;
      const t = Math.max(0, Math.min(1, ((s.x - h.x) * ax + (s.y - h.y) * ay) / l2));
      const px = s.x - (h.x + ax * t), py = s.y - (h.y + ay * t), d = Math.hypot(px, py);
      const reach = h.r / 2 + 1.1;
      if (d < reach) {
        let nx = px, ny = py;
        if (d < 0.05) { const l = Math.sqrt(l2); nx = -ay / l; ny = ax / l; } else { nx /= d; ny /= d; }
        const w = 30 * (reach - d) / reach + 4; fx += nx * w; fy += ny * w;
      }
    }
  }
  // goo and shards heading this way: side-step
  for (let i = 0; i < s.foeShots.n; i++) {
    const b = s.foeShots.items[i];
    const dx = s.x - b.x, dy = s.y - b.y, d = Math.hypot(dx, dy);
    if (d > 3.5) continue;
    const sp = Math.hypot(b.vx, b.vy) || 1, vx = b.vx / sp, vy = b.vy / sp;
    if (dx * vx + dy * vy < 0) continue;
    const side = dx * -vy + dy * vx >= 0 ? 1 : -1, w = 2.5 / Math.max(0.5, d);
    fx += -vy * side * w; fy += vx * side * w;
  }
  // sand storms slow Momo down: keep out
  for (const st of s.storms) {
    const dx = s.x - st.x, dy = s.y - st.y, d = Math.hypot(dx, dy) || 0.01;
    if (d < st.r + 1.5) { const w = 0.8 * (st.r + 1.5 - d); fx += (dx / d) * w; fy += (dy / d) * w; }
  }
  // the wall
  const r = Math.hypot(s.x, s.y), edge = s.R - 4.5;
  if (r > edge) { const w = 0.9 * (r - edge); fx -= (s.x / r) * w; fy -= (s.y / r) * w; }
  // defend: stay close to the generator (repairs it)
  if (s.gen) {
    const dx = s.gen.x - s.x, dy = s.gen.y - s.y, d = Math.hypot(dx, dy) || 0.01;
    const want = s.gen.hp < s.gen.max * 0.9 ? 1.8 : 3.5;
    if (d > want) { const w = 0.5 * (d - want); fx += (dx / d) * w; fy += (dy / d) * w; }
  }
  // sparks, when nothing is close
  if (closest > 2.5) {
    let best = null, bd = 36;
    for (let i = 0; i < s.gems.n; i++) {
      const g = s.gems.items[i], d2 = (g.x - s.x) ** 2 + (g.y - s.y) ** 2;
      if (d2 < bd) { bd = d2; best = g; }
    }
    if (best) { const d = Math.sqrt(bd) || 0.01; fx += ((best.x - s.x) / d) * 0.35; fy += ((best.y - s.y) / d) * 0.35; }
  }
  const m = Math.hypot(fx, fy);
  if (m < 0.05) {
    // nothing pushes: stroll in a circle so the horde never closes in on a standing target
    const a = Math.atan2(s.y, s.x) + Math.PI / 2;
    out.x = Math.cos(a) * 0.6; out.y = Math.sin(a) * 0.6;
  } else { out.x = fx / m; out.y = fy / m; }
  return out;
}

/**
 * Play level i headless. mode: 'bot' (botMove + first card) or 'idle' (stand still, first card).
 * Returns the result plus a few numbers for tuning.
 */
export function playLevel(Session, i, mode = 'bot', maxSeconds = 900) {
  const s = new Session(i, {});
  const dt = 1 / 60;
  for (let k = 0; k < maxSeconds * 60 && !s.result; k++) {
    if (s.choice) s.pick(0);
    if (mode === 'bot') { const m = botMove(s); s.setMove(m.x, m.y); } else s.setMove(0, 0);
    s.update(dt);
  }
  const r = s.result || { won: false, stars: 0, reason: 'timeout' };
  return { won: r.won, stars: r.stars, reason: r.reason, score: r.score, t: s.t, hp: s.hp, level: s.level, kills: s.kills, spawned: s.spawned, gen: s.gen?.hp, loadout: s.weapons.map((w) => w.id + w.lv + (w.evo ? '*' : '')).join(' ') + ' | ' + Object.entries(s.passives).filter(([, v]) => v).map(([k, v]) => k + v).join(' ') };
}
