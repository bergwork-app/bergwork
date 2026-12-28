// Fern Rangers pacing audit: plays a level with the test bot and measures what the player sees over time.
//   - per wave: when it comes into clear view, when it starts to charge, when it first reaches the squad (or spits),
//     and how much of its health the squad shot off before that;
//   - gaps: stretches with no alien in clear view (between waves and at the end of the level, up to the finish).
// Used by fern-rangers.test.mjs (limits) and by the level composer.
import { playLevel } from './fern-rangers-bot.mjs';

/** Distance (road units ahead of the squad) at which an alien counts as clearly in view (the 3D fog starts at 50). */
export const VIEW = 45;

/**
 * Audit one level. Returns { won, t, end, maxGap, gaps, waves: [{ wave, d, n, seen, wake, contact, lead, charge, shotOff }] }.
 * `lead` = seconds from coming into view to the first attack, `charge` = seconds from starting to run to the first
 * attack, `shotOff` = share of the wave's health removed before its first attack (null when it never attacked).
 */
export function auditLevel(FernRangersSession, index, env = {}) {
  const dt = 1 / 60;
  let s = null;
  const waves = new Map();
  let lastSeen = 0, firstSeen = null, gaps = [], gapStart = null;
  const res = playLevel(FernRangersSession, index, 'bot', 300, {
    ...env,
    onCreate(session) {
      s = session;
      // tag every scripted alien with its wave (build order follows the level script)
      const evs = s.L.events.filter((e) => e.t === 'wave');
      const foes = s.ents.filter((e) => e.kind === 'enemy' && e.type !== 'boss');
      let k = 0;
      evs.forEach((ev, w) => {
        const list = foes.slice(k, k + ev.n); k += ev.n;
        for (const e of list) e._wave = w;
        waves.set(w, { wave: w, d: ev.d, kind: ev.kind, n: ev.n, list, hp0: list.reduce((a, e) => a + e.hp + (e.shield || 0), 0), seen: null, wake: null, contact: null, hpAtContact: null });
      });
      const hurt = s.hurt.bind(s);
      s.hurt = (k2, reason) => { s._lastHurt = reason; return hurt(k2, reason); };
      const hit = s.hit.bind(s);
      s.hit = (e, b) => { const r = hit(e, b); if (e.kind === 'enemy' && e.hp <= 0) e._killed = true; return r; };
      const spit = s.spit.bind(s);
      s.spit = (e) => { mark(e); return spit(e); };
    },
    onStep() {
      const t = s.t;
      let inView = false;
      for (const W of waves.values()) {
        let alive = 0, near = Infinity, active = false, hp = 0;
        for (const e of W.list) {
          if (!e.alive) {
            // an alien that vanished at the squad without being shot down reached it
            if (!e._gone) { e._gone = true; if (!e._killed && e.d - s.pos < 3 && e.hp > 0) mark(e); }
            continue;
          }
          alive++; hp += e.hp + (e.shield || 0);
          const z = e.d - s.pos;
          near = Math.min(near, z);
          if (e.active) active = true;
        }
        W.hpNow = hp;
        if (alive && near <= VIEW && W.seen == null) W.seen = t;
        if (active && W.wake == null) W.wake = t;
        if (alive && near <= VIEW && near > -2) inView = true;
      }
      // boss fights and their helpers count as action
      if (s.boss && s.boss.alive && s.boss.d - s.pos <= VIEW) inView = true;
      if (s.ents.some((e) => e.kind === 'enemy' && e.alive && e._wave == null && e.d - s.pos <= VIEW && e.d - s.pos > -2)) inView = true;
      if (inView) {
        if (gapStart != null && firstSeen != null) gaps.push({ from: +gapStart.toFixed(2), len: +(t - gapStart).toFixed(2), d: Math.round(s.pos) });
        gapStart = null; lastSeen = t; if (firstSeen == null) firstSeen = t;
      } else if (gapStart == null) gapStart = t;
    },
  });
  function mark(e) {
    const W = waves.get(e._wave);
    if (!W || W.contact != null) return;
    W.contact = s.t; W.hpAtContact = W.hpNow ?? W.hp0;
  }
  void dt;
  const end = res.won ? +(res.t - lastSeen).toFixed(2) : null;
  const list = [...waves.values()].map((W) => ({
    wave: W.wave, d: W.d, kind: W.kind, n: W.n,
    seen: W.seen, wake: W.wake, contact: W.contact,
    lead: W.contact != null && W.seen != null ? +(W.contact - W.seen).toFixed(2) : null,
    charge: W.contact != null && W.wake != null ? +(W.contact - W.wake).toFixed(2) : null,
    shotOff: W.contact != null ? +(1 - W.hpAtContact / Math.max(1e-6, W.hp0)).toFixed(2) : null,
  }));
  const mid = gaps.filter((g) => g.from < lastSeen);
  return { won: res.won, reason: res.reason, t: res.t, n: res.n, peak: res.peak, end, maxGap: mid.reduce((a, g) => Math.max(a, g.len), 0), gaps: mid, waves: list, firstSeen };
}
