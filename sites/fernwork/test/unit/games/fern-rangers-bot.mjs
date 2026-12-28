// A Fern Rangers player for tests and the level composer: takes the best gate ahead, picks up items on the way,
// keeps clear of every telegraphed hazard (barricades, lit laser fences, geysers, goo, boss strikes), frees caged
// Rangers, throws grenades into crowds. Good enough to prove a level can be won and to balance levels; a careful
// human does better.
import { applyGate, ROAD, laserOn, geyserState } from '../../../tools/js/games/fern-rangers.js';

function gateValue(s, gate) {
  if (gate.op === 'rate') return s.n * (1 + gate.v / 100) * 0.9 + (gate.v > 0 ? 1 : 0);
  return applyGate(s.n, gate);
}

/** Road intervals [x0, x1] the squad's centre should avoid in the next second or so. */
function dangers(s) {
  const out = [];
  const R = s.radius * 0.8;
  const ahead = (e) => e.d - s.pos;
  const eta = (z) => z / Math.max(0.5, s.speed);
  // on ice the squad slides, so look further ahead
  const icy = s.onIce || s.ents.some((e) => e.kind === 'ice' && e.alive && ahead(e) < 12 && ahead(e) + e.len > 0);
  const look = icy ? 18 : 8;
  for (const e of s.ents) {
    if (!e.alive) continue;
    const z = ahead(e);
    if ((e.kind === 'block') && z > -1.2 && z < look) out.push([e.x0 - R, e.x1 + R, z < 3]);
    else if (e.kind === 'barrel' && z > -1.2 && z < 7) out.push([e.x - 0.45 - R, e.x + 0.45 + R, z < 3]);
    else if (e.kind === 'laser' && z > -1 && z < 9) {
      // only if it will be lit when the squad gets there (give a little margin either side)
      const t = s.t + eta(Math.max(0, z));
      if (laserOn(e, t) || laserOn(e, t + 0.15) || laserOn(e, t - 0.15)) out.push([e.x0 - R, e.x1 + R, z < 3]);
    } else if (e.kind === 'geyser' && z > -1.5 && z < 7) {
      const t = s.t + eta(Math.max(0, z));
      if (geyserState(e, t) !== 'idle' || geyserState(e, t + 0.4) !== 'idle') out.push([e.x - e.r - R * 0.9, e.x + e.r + R * 0.9]);
    }
  }
  for (const g of s.goo) {
    // where the blob will land (it homes on the x the squad had when it was spat)
    if (g.d - s.pos < 9) out.push([g.tx - 0.45 - R * 0.95, g.tx + 0.45 + R * 0.95]);
  }
  for (const w of s.warnings) {
    if (w.done) continue;
    if (w.kind === 'beam' || w.kind === 'strike') out.push([w.x - w.r - R * 0.8, w.x + w.r + R * 0.8]);
    else out.push([w.x0 - R * 0.7, w.x1 + R * 0.7]);
  }
  return out;
}

/** The nearest x to `want` that is outside every danger interval (stays on the road). */
function safeX(s, want, lo = -ROAD, hi = ROAD) {
  const bad = dangers(s);
  // never cut across a barricade or a lit fence that is about to pass: stay on the side the squad is on
  for (const [a, b, near] of bad) {
    if (!near) continue;
    if (s.px <= a) hi = Math.min(hi, a); else if (s.px >= b) lo = Math.max(lo, b);
  }
  want = Math.max(lo, Math.min(hi, want));
  const ok = (x) => x >= lo && x <= hi && bad.every(([a, b]) => x < a || x > b);
  if (ok(want)) return want;
  let best = null, bestD = Infinity;
  for (let x = lo; x <= hi + 1e-6; x += 0.1) if (ok(x) && Math.abs(x - want) < bestD) { bestD = Math.abs(x - want); best = x; }
  return best == null ? want : best;
}

export function botTarget(s) {
  const ahead = (e) => e.d - s.pos;
  const alive = s.ents.filter((e) => e.alive);
  let lo = -ROAD, hi = ROAD;
  const fork = alive.find((e) => e.kind === 'fork' && ahead(e) < 0.5 && ahead(e) + e.len > -0.5 && e.side);
  if (fork) { if (fork.side < 0) hi = fork.x - 0.3; else lo = fork.x + 0.3; }
  let x = null;
  // 1. The next gate group within reach decides the lane (moving gates: where they will be on arrival).
  const gates = alive.filter((e) => e.kind === 'gate' && ahead(e) > 0 && ahead(e) < 26).sort((a, b) => a.d - b.d);
  if (gates.length) {
    const group = gates.filter((g) => g.group === gates[0].group && (g.x1 > lo && g.x0 < hi));
    let best = null, bestV = -Infinity;
    for (const g of group) { const v = gateValue(s, g); if (v > bestV) { bestV = v; best = g; } }
    const covered = group.reduce((acc, g) => acc + (g.x1 - g.x0), 0);
    if (best && bestV < s.n && covered < 2 * ROAD - 0.5) {
      const left = Math.min(...group.map((g) => g.x0)), right = Math.max(...group.map((g) => g.x1));
      x = left > lo + 0.5 ? (lo + left) / 2 : (right + hi) / 2;
    } else if (best) {
      let cx = (best.x0 + best.x1) / 2;
      if (best.move) { const t = s.t + ahead(best) / Math.max(0.5, s.speed); const w = best.bx1 - best.bx0; const off = Math.sin(t * best.move.speed + (best.move.phase || 0)) * best.move.amp; cx = Math.max(-ROAD, Math.min(ROAD - w, best.bx0 + off)) + w / 2; }
      x = cx;
    }
  }
  // 2. Items, crates and cages on the way
  if (x == null) {
    const pick = alive.find((e) => e.kind === 'pickup' && ahead(e) > 0 && ahead(e) < 24 && e.x >= lo && e.x <= hi);
    if (pick) x = pick.x;
  }
  if (x == null) {
    const crate = alive.find((e) => (e.kind === 'crate' || e.kind === 'cage') && ahead(e) > 2 && ahead(e) < 32 && e.x >= lo && e.x <= hi);
    if (crate) x = crate.x;
  }
  // 3. Otherwise face the aliens, the charging ones and those still waiting in formation (boss fights: stay in front
  //    of the boss)
  if (x == null) {
    const foes = alive.filter((e) => e.kind === 'enemy' && ahead(e) > -1 && ahead(e) < 30);
    if (foes.length) {
      let sw = 0, sx = 0;
      for (const f of foes) { const w = (f.type === 'blorb' ? 4 : f.type === 'boss' ? 10 : f.shield > 0 ? 3 : 1) / Math.max(1, ahead(f)); sw += w; sx += w * f.x; }
      x = sx / sw;
    } else x = 0;
  }
  x = Math.max(lo, Math.min(hi, x));
  // 4. Keep clear of everything that is about to hurt
  return safeX(s, x, lo, hi);
}

/** Grenades go where at least five aliens bunch up, or at a boss. */
export function botGrenade(s) {
  if (s.grenades <= 0 || s.grenadeCd > 0) return;
  const foes = s.ents.filter((e) => e.kind === 'enemy' && e.alive && e.active && e.d - s.pos > 3 && e.d - s.pos < 20);
  if (foes.some((f) => f.type === 'boss') || foes.some((f) => foes.filter((o) => Math.hypot(o.x - f.x, o.d - f.d) < 2.5).length >= 5)) s.throwGrenade();
}

/** Play a level to the end. strategy: 'bot' | 'idle'. Returns the session result. */
export function playLevel(FernRangersSession, index, strategy = 'bot', maxSeconds = 240, env = {}) {
  const s = new FernRangersSession(index, { preview: false, ...env });
  env.onCreate?.(s);
  const dt = 1 / 60;
  for (let i = 0; i < maxSeconds * 60 && !s.result; i++) {
    if (strategy === 'bot') { s.tx = botTarget(s); botGrenade(s); }
    s.update(dt);
    env.onStep?.(s);
  }
  return { ...(s.result || { won: false, reason: 'timeout' }), n: s.n, peak: s.peak, kills: s.kills, t: s.t, hurt: s.hurtLog || [] };
}
