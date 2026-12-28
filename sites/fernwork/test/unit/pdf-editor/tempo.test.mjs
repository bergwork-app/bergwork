// Time guards that measure the machine's capacity (test/support/tempo.ts, docs/testing/STRATEGY.md "Tempo-Tests"): a real
// Playwright run without a browser, once on a machine that looks quiet and once on one that looks full (the quiet value
// comes from TEMPO_RUHE_DATEI, the share of others from FW_TEMPO_PROBE), and what the reports and the catch-up list make of it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { lies, offene } from '../../../../../packages/test-tempo/liste.mjs';
import { UNGEEICHT } from '../../../../../packages/test-tempo/tempo.mjs';
import { testsIn } from '../../support/nachholen.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const playwright = path.join(site, '..', '..', 'node_modules', '.bin', 'playwright');
// The key of packages/test-tempo/tempo.mjs, from its message for a machine without a quiet value.
const RUHE_SCHLUESSEL = /\((?:[^,]+), (js-.+?)\): /.exec(UNGEEICHT)[1];
const NAMEN = ['within the limit', 'over the limit', 'one of two over the limit', 'over the limit, then red for another reason', 'red for another reason before the measurement'];

/** The probe with `ruheMs` as this machine's quiet value and `fremd` as the share other processes used: Playwright's statuses, the history and the catch-up list. */
async function probe(ruheMs, fremd) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fw-tempo-'));
  try {
    writeFileSync(path.join(dir, 'ruhe.json'), JSON.stringify({ [RUHE_SCHLUESSEL]: { cpu: ruheMs, wand: ruheMs } }));
    const json = path.join(dir, 'report.json');
    const env = { ...process.env, TEMPO_RUHE_DATEI: path.join(dir, 'ruhe.json'), FW_TEST_HISTORY_DIR: dir, FW_COMMIT: 'probe', FW_DIRTY: '0', PLAYWRIGHT_JSON_OUTPUT_NAME: json, FORCE_COLOR: '0',
      FW_TEMPO_PROBE: JSON.stringify({ fremd, eigen: 0.1, steal: 0 }) };
    for (const name of ['TEMPO_DIR', 'TEMPO_STRENG', 'FW_TEST_HISTORY', 'NODE_TEST_CONTEXT']) delete env[name];
    const lauf = spawn(playwright, ['test', '-c', 'playwright.tempo-probe.config.ts', `--output=${path.join(dir, 'out')}`], { cwd: site, env });
    let text = '';
    lauf.stdout.on('data', stueck => { text += stueck; });
    lauf.stderr.on('data', stueck => { text += stueck; });
    const exit = await new Promise(resolve => lauf.on('close', resolve));
    assert.ok(existsSync(json), `no report (exit ${exit}):\n${text.slice(0, 1500)}`);
    const report = JSON.parse(readFileSync(json, 'utf8'));
    const monat = path.join(dir, 'runs', readdirSync(path.join(dir, 'runs'))[0]);
    const verlauf = readdirSync(monat).filter(name => !name.startsWith('tempo-')).flatMap(name => readFileSync(path.join(monat, name), 'utf8').trim().split('\n').map(JSON.parse));
    return {
      text, report,
      status: Object.fromEntries(verlauf.filter(zeile => zeile.type === 'test').map(zeile => [zeile.name, zeile.nichtGemessen ? 'nicht-gemessen' : zeile.status])),
      counts: verlauf.find(zeile => zeile.type === 'end').counts,
      zeilen: lies(dir),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('over the limit: red on a quiet machine, not measured on a full one, never green', { skip: !existsSync(playwright) && 'no Playwright install' }, async () => {
  const [ruhig, voll] = await Promise.all([probe(1e6, 0.05), probe(1e-3, 0.9)]);
  assert.deepEqual(NAMEN.map(name => ruhig.status[name]), ['passed', 'failed', 'failed', 'failed', 'failed']);
  assert.deepEqual(NAMEN.map(name => voll.status[name]), ['passed', 'nicht-gemessen', 'nicht-gemessen', 'failed', 'failed']);
  assert.ok(voll.zeilen.every(zeile => zeile.fremd === 0.9 && zeile.commit === 'probe'), 'the lines say how full it was');
  assert.ok(voll.zeilen.every(zeile => Number.isInteger(zeile.zeile)), 'and where the test stands, to find it again');
  assert.deepEqual(voll.counts, { passed: 1, 'nicht-gemessen': 2, failed: 2 });
  assert.match(voll.text, /Not measured: 2 time guard\(s\)/);
  assert.doesNotMatch(ruhig.text, /Not measured/);

  const enthaelt = (alt, neu) => alt === neu;
  assert.deepEqual(offene(ruhig.zeilen, { enthaelt }), []);
  // The guard of a test that is red for another reason was not measured either: it stays on the list too.
  const offen = offene(voll.zeilen, { enthaelt }).map(eintrag => eintrag.test);
  assert.deepEqual(offen, NAMEN.slice(1, 4).map(name => `tempo.spec.ts › ${name} [probe]`));
  const vorhanden = testsIn(voll.report);
  assert.ok(offen.every(name => vorhanden.has(name)), 'the catch-up run finds the tests by name');
});
