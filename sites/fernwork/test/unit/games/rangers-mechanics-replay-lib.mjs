import { createHash } from 'node:crypto';

const visualFields = new Set(['reason', 'flash', 'pulse', 'hitAt', 'fireAt', 'attackAt', 'spawnHull', 'disabledAt', 'fade']);
export const encodeMechanics = v => JSON.stringify(v, (key, value) => visualFields.has(key) ? undefined : value);
export const numericCampaignRecipes = levels => JSON.stringify(levels, (key, value) => ['name', 'hint'].includes(key) ? undefined : value);
const fields = ['t', 'n', 'pos', 'px', 'tx', 'speed', 'radius', 'fullRadius', 'squeeze', 'goal', 'score', 'kills', 'peak', 'weapon', 'rateMul', 'grenades', 'grenadeCd', 'revives', 'turretX', 'turretAcc', 'lanes', 'heft', 'onIce', 'forkSide', 'buffs', 'throws', 'goo', 'warnings', 'waveFront', 'waveAwake', 'waveHold', 'laneAcc', 'result', 'hurtLog'];
function snapshot(s) {
  const state = Object.fromEntries(fields.map(k => [k, s[k]]));
  state.ents = s.ents.filter(e => e.alive);
  state.shots = Object.fromEntries(['x', 'd', 'prev', 'dmg', 'life', 'heft', 'turret'].map(k => [k, Array.from(s.shots[k].subarray(0, s.shots.n))]));
  return encodeMechanics(state);
}

/** 60-Hz inputs and simulation, with all live combat state fingerprinted at
 * 10 Hz plus the exact result frame. Only presentation metadata is omitted. */
export function replayCampaign(Session, index, strategy, bot) {
  const s = new Session(index), hash = createHash('sha256');
  let samples = 0, attacks = 0, bossStart = null, bossDown = null;
  const attack = s.bossAttack.bind(s); s.bossAttack = (...args) => { attacks++; attack(...args); };
  for (let frame = 0; frame < 14400 && !s.result; frame++) {
    if (strategy === 'bot') { s.tx = bot.botTarget(s); bot.botGrenade(s); }
    else if (strategy === 'sweep') s.tx = Math.sin(frame / 60 * .7) * 2.4;
    s.update(1 / 60);
    if (s.boss?.active && bossStart == null) bossStart = s.t;
    if (s.boss && !s.boss.alive && bossDown == null) bossDown = s.t;
    if (frame % 6 === 0 || s.result) { hash.update(snapshot(s)); samples++; }
  }
  return { result: JSON.parse(encodeMechanics(s.result)), n: s.n, score: s.score, kills: s.kills, t: s.t,
    bossStart, bossDown, attacks, samples, simulationHash: hash.digest('hex') };
}
