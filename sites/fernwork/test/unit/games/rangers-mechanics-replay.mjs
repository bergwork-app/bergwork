// Explicit comparison against an immutable checkout; not a balancing bot test.
// node test/unit/games/rangers-mechanics-replay.mjs BASELINE_DIRECTORY OUTPUT_JSON [CANDIDATE_DIRECTORY]
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeMechanics as encode, numericCampaignRecipes as numericLevels, replayCampaign } from './rangers-mechanics-replay-lib.mjs';

const baseline = process.argv[2], output = process.argv[3];
if (!baseline || !output) throw new Error('Supply the immutable baseline directory and output JSON path');
const candidate = process.argv[4] || fileURLToPath(new URL('../../../', import.meta.url));
const load = (root, file) => import(pathToFileURL(resolve(root, file)).href);
const [oldGame, newGame, oldLevels, newLevels, bot, currentProfile] = await Promise.all([
  load(baseline, 'tools/js/games/fern-rangers.js'), load(candidate, 'tools/js/games/fern-rangers.js'),
  load(baseline, 'tools/js/games/fern-rangers-levels.js'), load(candidate, 'tools/js/games/fern-rangers-levels.js'),
  load(baseline, 'test/unit/games/fern-rangers-bot.mjs'), load(candidate, 'tools/js/games/profile.js'),
]);
currentProfile.profile().upgrades = {};
// The baseline port also has optional upgrades. Clear those independently.
(await load(baseline, 'tools/js/games/profile.js')).profile().upgrades = {};
assert.equal(numericLevels(oldLevels.LEVELS), numericLevels(newLevels.LEVELS), 'level recipes must retain their numerical campaign values');
const rows = [];
for (const strategy of ['bot', 'idle', 'sweep']) for (let index = 0; index < 44; index++) {
  const before = replayCampaign(oldGame.FernRangersSession, index, strategy, bot), after = replayCampaign(newGame.FernRangersSession, index, strategy, bot);
  rows.push({ index, strategy, identical: encode(before) === encode(after), before, after });
}
const report = { baseline: resolve(baseline), candidate: resolve(candidate), levelRecipesEqual: true, hz: 60, sampleHz: 10,
  runs: rows.length, identical: rows.filter(r => r.identical).length, rows };
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ runs: report.runs, identical: report.identical, output }, null, 2));
assert.equal(report.identical, report.runs, 'a seeded campaign replay changed; inspect the comparison JSON');
