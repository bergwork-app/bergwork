// A player bot for Bounce Brigade (tanks.js): finds a straight or once-banked shot at any enemy and takes it, steps
// off incoming shells, mines, vents and boss marks, and otherwise drives (shortest path) to a tile with a shot. Behind a
// crate wall it lays a mine, backs off and shoots it. `idle` never moves or fires.
import { W, H, T } from '../../../tools/js/games/tanks-levels.js';

const STEP = 1 / 60;
const solidT = (t) => t === T.WALL || t === T.CRATE || t === T.PIT;

export function playLevel(Session, index, mode = 'bot', maxT = 240, onStep = null) {
  const s = new Session(index, {});
  const brain = { think: 0, path: null, aimT: 0, goal: null, mineAt: null, waitMine: 0 };
  while (!s.result && s.t < maxT) {
    if (mode === 'bot') think(s, brain, STEP);
    s.update(STEP);
    onStep?.(s, brain);
  }
  const r = s.result || { won: false, reason: 'timeout', stars: 0, score: s.score };
  return { won: r.won, reason: r.reason, stars: r.stars, score: r.score, t: s.t, kills: s.kills, shots: s.shots, killer: s.killer };
}

function think(s, b, dt) {
  const p = s.player;
  if (!p.alive || s.t < 1.4) return;
  const enemies = s.tanks.filter((t) => t.team === 1 && t.alive && !t.under);
  // 1) shoot whenever a shell would hit an enemy first
  b.aimT -= dt;
  if (b.aimT <= 0 && p.live < 5) {
    b.aimT = 0.12;
    const ang = bestShot(s, p, enemies);
    if (ang != null) { s.setAim(p.x + Math.cos(ang) * 3, p.y + Math.sin(ang) * 3); s.fire(); }
  }
  // marked ground (mine, vent, mortar circle, beam) beats a passing shell: decide that first
  if (!b.escape && danger(s, p.x, p.y) > 0.5) { const out = safest(s, p); if (out) b.escape = { x: out[0], y: out[1], t: 1.2 }; }
  // 0) committed to an escape from a marked danger: keep going until it is reached
  if (b.escape) {
    b.escape.t -= dt;
    // a shell about to land still comes first: sidestep it if that doesn't step into the marked ground
    const now = incoming(s, p, 0.6);
    if (now) {
      const v = Math.hypot(now.vx, now.vy), px = -now.vy / v, py = now.vx / v;
      const side = (p.x - now.x) * px + (p.y - now.y) * py >= 0 ? 1 : -1;
      for (const sg of [side, -side]) {
        const x = p.x + px * sg * 0.9, y = p.y + py * sg * 0.9;
        if (!solidT(s.tile(x, y)) && danger(s, x, y) < 0.5) { s.setMove(px * sg, py * sg); return; }
      }
      if (p.live < 5 && now.owner !== p.id) { const a = Math.atan2(now.y - p.y, now.x - p.x); if (s.traceShot(p, a, 1, 6.2, 20).hit !== p) { s.setAim(now.x, now.y); s.fire(); } }
    }
    if (b.escape.t > 0 && Math.hypot(b.escape.x - p.x, b.escape.y - p.y) > 0.15) { steer(s, p, b.escape.x, b.escape.y); return; }
    b.escape = null;
  }
  // 2) incoming shell: dodge sideways (or shoot it down when there is no room)
  const threat = incoming(s, p, 1.3);
  if (threat) {
    const v = Math.hypot(threat.vx, threat.vy), px = -threat.vy / v, py = threat.vx / v;
    const side = (p.x - threat.x) * px + (p.y - threat.y) * py >= 0 ? 1 : -1;
    if (threat.owner !== p.id && p.live < 5) {
      const a = Math.atan2(threat.y - p.y, threat.x - p.x), r = s.traceShot(p, a, 1, 6.2, 20);
      if (r.hit !== p) { s.setAim(threat.x, threat.y); s.fire(); }
    }
    for (const sg of [side, -side]) {
      const x = p.x + px * sg * 0.9, y = p.y + py * sg * 0.9;
      if (!solidT(s.tile(x, y)) && s.danger(x, y) < 1) { s.setMove(px * sg, py * sg); return; }
    }
  }
  // 3) danger where we stand (mine, vent, mortar mark, beam): leave
  const here = danger(s, p.x, p.y);
  if (here > 0.5) {
    const out = safest(s, p);
    if (out) { b.escape = { x: out[0], y: out[1], t: 1.2 }; steer(s, p, out[0], out[1]); return; }
  }
  // 4) a mine of ours is ticking next to the crates: wait away from it, or shoot it
  if (b.waitMine > 0) {
    b.waitMine -= dt;
    const m = s.mines.find((mm) => mm.team === 0);
    if (m) {
      const d = Math.hypot(m.x - p.x, m.y - p.y);
      if (d < 3.2) { const away = farTile(s, p, m.x, m.y, 3.4); if (away) { steer(s, p, away[0], away[1]); return; } }
      s.setMove(0, 0); return;
    }
    b.waitMine = 0;
  }
  // 5) drive to a tile with a shot at the nearest enemy
  b.think -= dt;
  if (b.think <= 0 || !b.path) {
    b.think = 0.4;
    b.path = planToShot(s, p, enemies, b);
  }
  if (b.path && b.path.length && Math.hypot(b.path[0][0] - p.x, b.path[0][1] - p.y) < (b.path.length > 1 ? 0.2 : 0.03)) b.path.shift();
  if (b.path && b.path.length) {
    const [tx, ty] = b.path[0];
    if (danger(s, tx, ty) > 0.5) { s.setMove(0, 0); return; }
    steer(s, p, tx, ty);
  } else if (b.ang != null) {
    // at the planned tile: take the planned shot (nudged until it really hits from here)
    s.setMove(0, 0);
    let shot = false;
    if (p.live < 5) for (const d of [0, 0.015, -0.015, 0.03, -0.03, 0.05, -0.05, 0.08, -0.08]) {
      const r = s.traceShot(p, b.ang + d, 1, 6.2, 20);
      if (r.hit && r.hit.team === 1) { s.setAim(p.x + Math.cos(b.ang + d) * 3, p.y + Math.sin(b.ang + d) * 3); s.fire(); b.think = Math.min(b.think, 0.25); shot = true; break; }
    }
    if (!shot && p.live === 0) { (b.bad = b.bad || new Set()).add(Math.floor(p.y) * W + Math.floor(p.x)); b.ang = null; b.think = 0; }
  } else if (b.goal === 'mine') {
    s.setMove(0, 0); s.layMine(); b.waitMine = 11; b.goal = null;
  } else s.setMove(0, 0);
}

/** The first shell that will pass close to the tank within `time` s, following its bounces: its state on that leg. */
function incoming(s, p, time) {
  let best = null, bt = time;
  for (const sh of s.shells) {
    if (!sh.alive || (sh.owner === p.id && sh.age < 0.1)) continue;
    let x = sh.x, y = sh.y, vx = sh.vx, vy = sh.vy, b = sh.bounces, t = 0;
    let lx = x, ly = y;
    const dt = 0.1 / sh.speed;
    while (t < bt) {
      const nx = x + vx * dt, ny = y + vy * dt;
      if (s.tile(nx, ny) === T.WALL || s.tile(nx, ny) === T.CRATE) {
        let hx = s.tile(nx, y) === T.WALL || s.tile(nx, y) === T.CRATE, hy = s.tile(x, ny) === T.WALL || s.tile(x, ny) === T.CRATE;
        if (!hx && !hy) hx = hy = true;
        if (hx) vx = -vx; if (hy) vy = -vy;
        if (--b < 0) break;
        lx = x; ly = y;
        continue;
      }
      x = nx; y = ny; t += dt;
      if ((x - p.x) ** 2 + (y - p.y) ** 2 < (p.r + 0.42) ** 2) { best = { x: lx, y: ly, vx, vy, owner: sh.owner, t }; bt = t; break; }
    }
  }
  return best;
}

function danger(s, x, y) {
  let k = 0;
  for (const m of s.mines) if (Math.hypot(m.x - x, m.y - y) < 2.2) k += m.team === 0 && m.age < 1.2 ? 0.3 : 1;
  for (const v of s.vents) if (Math.floor(x) === v.x && Math.floor(y) === v.y && v.phase > 3.8) k += 2;
  for (const w of s.warn) {
    if (w.done) continue;
    if (w.kind === 'shell' && Math.hypot(w.x - x, w.y - y) < w.r + 0.6) k += 2;
    if (w.kind === 'beam' && (w.x === w.x2 ? Math.abs(x - w.x) < 1.1 : Math.abs(y - w.y) < 1.1)) k += 2;
    if (w.kind === 'surface' && Math.hypot(w.x - x, w.y - y) < 2.4) k += 1;
  }
  return k;
}

function bestShot(s, p, enemies) {
  if (!enemies.length) return null;
  let best = null, bl = Infinity;
  const ok = (r) => r.hit && r.hit.team === 1 && r.len < bl;
  for (const e of enemies) {
    const d = Math.hypot(e.x - p.x, e.y - p.y), lead = d / 6.2;
    const a = Math.atan2(e.y + e.vy * lead - p.y, e.x + e.vx * lead - p.x);
    const r = s.traceShot(p, a, 1, 6.2, 20);
    if (ok(r)) { bl = r.len; best = a; }
  }
  if (best != null) return best;
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const r = s.traceShot(p, a, 1, 6.2, 20);
    if (ok(r)) { bl = r.len; best = a; }
  }
  return best;
}

function steer(s, p, x, y) {
  const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy), k = Math.min(1, d * 2.5);
  s.setMove(d > 0.01 ? (dx / d) * k : 0, d > 0.01 ? (dy / d) * k : 0);
}

function bfs(s, p) {
  const prev = new Int32Array(W * H).fill(-2), q = [];
  const start = Math.floor(p.y) * W + Math.floor(p.x);
  prev[start] = -1; q.push(start);
  for (let h = 0; h < q.length; h++) {
    const c = q[h], cx = c % W, cy = (c / W) | 0;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cx + ox, y = cy + oy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const n = y * W + x;
      if (prev[n] !== -2 || solidT(s.grid[n])) continue;
      prev[n] = c; q.push(n);
    }
  }
  return { prev, order: q };
}
function pathTo(prev, n) {
  const out = [];
  for (let c = n; c >= 0 && prev[c] !== -1; c = prev[c]) out.unshift([(c % W) + 0.5, ((c / W) | 0) + 0.5]);
  if (!out.length) out.push([(n % W) + 0.5, ((n / W) | 0) + 0.5]); // already on it: settle on its centre
  return out;
}

/** Path to the nearest tile from which some enemy can be shot (straight or one bounce); or to a crate to mine. */
function planToShot(s, p, enemies, b) {
  b.ang = null;
  const { prev, order } = bfs(s, p);
  const probe = { x: 0, y: 0, r: p.r, id: p.id, team: 0, boss: null };
  for (const c of order.slice(0, 110)) {
    const x = (c % W) + 0.5, y = ((c / W) | 0) + 0.5;
    if (danger(s, x, y) > 0.5 || b.bad?.has(c)) continue;
    probe.x = x; probe.y = y;
    for (const e of enemies) {
      const a = Math.atan2(e.y - y, e.x - x), r = s.traceShot(probe, a, 1, 6.2, 18);
      if (r.hit && r.hit.team === 1) { b.ang = a; return pathTo(prev, c); }
    }
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2, r = s.traceShot(probe, a, 1, 6.2, 18);
      if (r.hit && r.hit.team === 1) { b.ang = a; return pathTo(prev, c); }
    }
  }
  // nothing to shoot from anywhere reachable: mine the crate wall nearest to an enemy
  let best = null, bd = Infinity;
  for (const c of order) {
    const cx = c % W, cy = (c / W) | 0;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cx + ox, y = cy + oy;
      if (x < 0 || y < 0 || x >= W || y >= H || s.grid[y * W + x] !== T.CRATE) continue;
      const d = Math.min(...enemies.map((e) => Math.hypot(e.x - x, e.y - y)), 99);
      if (d < bd) { bd = d; best = c; }
    }
  }
  if (best != null && !s.mines.some((m) => m.team === 0)) { b.goal = 'mine'; return pathTo(prev, best); }
  // otherwise just close in on the nearest enemy
  return null;
}

function safest(s, p) {
  const { order } = bfs(s, p);
  for (const c of order.slice(0, 120)) {
    const x = (c % W) + 0.5, y = ((c / W) | 0) + 0.5;
    if (danger(s, x, y) === 0) return [x, y];
  }
  return null;
}
function farTile(s, p, fx, fy, min) {
  const { order } = bfs(s, p);
  for (const c of order) {
    const x = (c % W) + 0.5, y = ((c / W) | 0) + 0.5;
    if (Math.hypot(x - fx, y - fy) >= min && danger(s, x, y) < 0.5) return [x, y];
  }
  return null;
}
