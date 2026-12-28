// Pip’s Tower headless helpers: replay a pull sequence, and search every pull order of a level.
// Controls are numbered pins first, then levers, then flaps (keys 1–9 in the game use the same numbers).

/** Replays [[control, waitSeconds], …] or [control, …] (2.5 s between pulls), then lets the level run out. */
export function replay(PipsTowerSession, index, steps, { tail = 6 } = {}) {
  const s = new PipsTowerSession(index, {});
  const dt = 1 / 60;
  const run = (seconds) => { for (let i = 0; i < seconds * 60 && !s.result; i++) s.update(dt); };
  run(0.5);
  for (const step of steps) {
    const [pin, wait] = Array.isArray(step) ? step : [step, 2.5];
    if (s.result) break;
    s.pull(pin);
    run(wait);
  }
  run(tail);
  return { result: s.result, collected: s.collected, need: s.need, total: s.totalGems, enemies: s.enemies.filter((e) => !e.dead).length, hero: s.hero.dead ? s.hero.cause : 'ok', pulls: s.pulled, session: s };
}

/** A deep copy of a running session (the simulation is deterministic, so a copy plays on exactly like the original). */
export function cloneSession(s) {
  const { sound, L, grid, gridFill, layout, ...state } = s;
  const c = Object.create(Object.getPrototypeOf(s));
  Object.assign(c, structuredClone(state));
  c.sound = sound; c.L = L; c.layout = null;
  return c;
}

const DT = 1 / 60;
/** Runs until the level has a result, things came to rest for a moment (a careful player's pace) or `max` seconds. */
function settle(s, { min = 1.2, max = 6 } = {}) {
  let t = 0, still = 0;
  while (t < max && !s.result) {
    s.update(DT); t += DT;
    still = s.pending ? 0 : s.isCalm() ? still + DT : 0;
    if (t >= min && still > 0.5) break;
  }
}

/**
 * Plays every order of pulls a careful player could try (pull, wait until things settle, choose the next control)
 * and returns the game tree's numbers:
 *   leaves / wins   finished games and won ones
 *   pRandom         chance that a player who pulls uniformly at random wins
 *   minPulls        the fewest pulls of a win;   firstWins: controls whose pull alone (then waiting) wins
 *   decisions       on the best line: steps where some other choice loses for sure
 *   bestLine        that winning line (controls), stars: the best stars reached
 * A control can be used at most `uses` times (flaps flip back and forth; pins and levers once anyway). A flap's quick
 * flip (waiting only 0.7 s before the next move) is listed as its number + 100.
 */
export function explore(PipsTowerSession, index, { depth, uses = 2, budget = 2500, quick = false } = {}) {
  const root = new PipsTowerSession(index, {});
  for (let i = 0; i < 30; i++) root.update(DT);
  depth ??= root.controls.length + root.flaps.length * (uses - 1);
  // orders that end in the same picture (say, a pin with nothing on it pulled earlier or later) share their subtree
  const memo = new Map();
  const key = (s) => s.controls.map((c) => c.state[0] + c.pos).join('') + '|' + s.enemies.map((e) => (e.dead ? 'x' : `${(e.x / 6) | 0}`)).join(',')
    + '|' + s.rocks.map((r) => (r.alive ? `${(r.x / 6) | 0},${(r.y / 6) | 0}` : 'x')).join(';')
    + '|' + s.parts.map((p) => (p.dead ? '' : `${p.t[0]}${(p.x / 6) | 0},${(p.y / 6) | 0}`)).join(' ') + '|' + s.collected;
  let nodes = 0, leaves = 0, wins = 0, best = null, bestStars = 0;
  const firstWins = [];
  const finish = (s) => { settle(s, { min: 6, max: 14 }); if (!s.result) for (let i = 0; i < 600 && !s.result; i++) s.update(DT); };
  // returns { p: random-player win chance, win: some line wins, line: shortest winning line, dec: its decisions }
  const walk = (s, line, used) => {
    nodes++;
    // a flap can also be flipped back quickly, while things still fall (its quick move is numbered control + 100)
    const avail = s.result || s.pending ? [] : s.controls.filter((c) => c.state === 'in' && (used[c.i] || 0) < uses && line.length < depth)
      .flatMap((c) => (c.kind === 'flap' && quick ? [c.i, c.i + 100] : [c.i]));
    if (!avail.length || nodes > budget) {
      if (!s.result) finish(s);
      leaves++;
      const won = !!s.result?.won;
      if (won) { wins++; bestStars = Math.max(bestStars, s.result.stars); }
      return { p: won ? 1 : 0, win: won, line: won ? [] : null, dec: 0 };
    }
    const k = key(s) + '|' + avail.join(',');
    if (memo.has(k)) return memo.get(k);
    let sum = 0, out = null;
    const kids = [];
    for (const a of avail) {
      const c = cloneSession(s), i = a % 100;
      c.pull(i);
      if (a >= 100) for (let k = 0; k < 42 && !c.result; k++) c.update(DT); else settle(c);
      const r = walk(c, [...line, a], { ...used, [i]: (used[i] || 0) + 1 });
      if (!line.length && r.win && r.line.length === 0) firstWins.push(a);
      kids.push(r); sum += r.p;
    }
    const lostKids = kids.filter((k) => k.p === 0).length;
    kids.forEach((k, n) => {
      if (!k.win) return;
      const cand = { line: [avail[n], ...k.line], dec: k.dec + (lostKids > 0 ? 1 : 0) };
      if (!out || cand.line.length < out.line.length || (cand.line.length === out.line.length && cand.dec > out.dec)) out = cand;
    });
    const res = { p: sum / avail.length, win: !!out, line: out?.line || null, dec: out?.dec || 0 };
    memo.set(k, res);
    return res;
  };
  const r = walk(root, [], {});
  best = r.line;
  return {
    nodes, leaves, wins, pRandom: r.p, minPulls: best ? best.length : null, decisions: r.dec, bestLine: best,
    firstWins, stars: bestStars, controls: root.controls.length, truncated: nodes > budget,
  };
}

/** Difficulty in bits: how unlikely a random puller wins (0 = any order wins), plus a little per required pull. */
export const difficulty = (a) => (a.minPulls == null ? Infinity : -Math.log2(Math.max(a.pRandom, 1e-4)) + 0.25 * a.minPulls);
