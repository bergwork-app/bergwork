// The watcher after a landing (scripts/nightly/fernwork-units.sh) must never hold a lock a landing waits for. On 2026-12-22 its slow run
// held the "one suite at a time" lock of test-known.mjs, and landings on the PC stood behind it.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';

import { notMeasured } from '../../support/not-measured.mjs';

const skip = notMeasured({ git: true, files: ['scripts/nightly/fernwork-units.sh', 'scripts/nightly/fernwork-nach-landung.sh'] }) || process.platform !== 'linux';

const repo = path.resolve(import.meta.dirname, '../../../../..');

/** fernwork-units.sh on a small repository of its own. `typecheck` stands in for the type check, `commits` for later landings. */
function units(t, { probe, typecheck = 'exit 0', commits = [], green }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nach-landung-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const at = (...parts) => path.join(root, ...parts);
  const lock = at('home', '.agent-locks', 'fernwork-suite.lock');
  for (const dir of ['bin', 'home/.agent-locks', 'home/.agents/bin', 'up/sites/fernwork/scripts', 'up/sites/fernwork/test/unit', 'up/sites/fernwork/test/fixtures', 'up/packages/office-editor/test', 'up/packages']) mkdirSync(at(dir), { recursive: true });
  const script = (file, text) => { writeFileSync(at(file), `#!/bin/bash\n${text}\n`); chmodSync(at(file), 0o755); };
  // `heavy` as it is for this test: starts the command. The machine has one, so the suite would queue and lock.
  script('home/.agents/bin/heavy', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"');
  script('bin/npm', `case "$*" in *test:pdf-architecture*) cd sites/fernwork && exec node scripts/test-known.mjs test/unit/probe.test.mjs;; *typecheck*) ${typecheck};; esac`);
  // The real script of the suite, with the real queueing; its one test looks whether a landing would get the lock now.
  cpSync(path.join(repo, 'sites/fernwork/scripts/test-known.mjs'), at('up/sites/fernwork/scripts/test-known.mjs'));
  cpSync(path.join(repo, 'sites/fernwork/test/support'), at('up/sites/fernwork/test/support'), { recursive: true });
  writeFileSync(at('up/sites/fernwork/test/known-failures.json'), '{ "failures": [] }');
  writeFileSync(at('up/sites/fernwork/test/unit/probe.test.mjs'), probe(at, lock));
  writeFileSync(at('up/sites/fernwork/test/fixtures/fetch-mandatory-pdf-corpus.mjs'), '');
  writeFileSync(at('up/packages/office-editor/test/x.test.mjs'), '');
  writeFileSync(at('up/package-lock.json'), '{}');
  const env = { ...process.env, HOME: at('home'), PATH: `${at('bin')}:${process.env.PATH}`, FW_NIGHTLY_REPO: at('repo'), FW_UNITS_DIR: at('units'),
    GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' };
  for (const name of ['FW_SUITE_LOCKED', 'NODE_TEST_CONTEXT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name];
  const git = (dir, ...args) => execFileSync('git', args, { cwd: at(dir), env, stdio: 'pipe' });
  git('up', 'init', '-q', '-b', 'main'); git('up', 'add', '-A'); git('up', 'commit', '-qm', 'one');
  const shas = [git('up', 'rev-parse', 'HEAD').toString().trim()];
  for (const file of commits) { writeFileSync(at('up', file), 'x'); git('up', 'add', '-A'); git('up', 'commit', '-qm', file); shas.push(git('up', 'rev-parse', 'HEAD').toString().trim()); }
  git('.', 'clone', '-q', 'up', 'repo');
  const run = spawnSync('bash', [path.join(repo, 'scripts/nightly/fernwork-units.sh'), ...(green ? [shas[0]] : [])], { cwd: root, env, encoding: 'utf8' });
  return { run, at, shas };
}

test('while its suite runs, the watcher holds no lock: a landing beside it gets the suite lock at once', { skip }, t => {
  const { run, at } = units(t, { probe: (at, lock) => `import { spawnSync } from 'node:child_process'; import { writeFileSync } from 'node:fs'; import test from 'node:test';
test('probe', () => { writeFileSync(${JSON.stringify(at('seen'))}, spawnSync('flock', ['-n', ${JSON.stringify(lock)}, 'true']).status === 0 ? 'free' : 'held'); });\n` });
  assert.ok(existsSync(at('seen')), `the suite ran\n${run.stdout}\n${run.stderr}`);
  assert.equal(readFileSync(at('seen'), 'utf8'), 'free');
  assert.match(run.stdout, /VERDICT=green/);
  assert.doesNotMatch(run.stdout, /UNMEASURED/);
});

test('a red type check is red, names each file once and the landing that brought it', { skip }, t => {
  const error = 'if [ -e bad ]; then echo "../../packages/a/b.js(4,2): error TS2339: one"; echo "../../packages/a/b.js(9,2): error TS2339: two"; echo "test/e2e/c.ts(1,1): error TS1: three"; exit 2; fi';
  const { run, shas } = units(t, { probe: () => "import test from 'node:test';\ntest('fine', () => {});\n", typecheck: error, commits: ['good', 'bad', 'later'], green: true });
  assert.match(run.stdout, /VERDICT=red/);
  assert.deepEqual(run.stdout.match(/^RED=.*/gm), ['packages/a/b.js', 'test/e2e/c.ts'].map(file => `RED=type check (npm run typecheck -w fernwork) › ${file}`));
  assert.match(run.stdout, new RegExp(`^CULPRIT=${shas[2]}$`, 'm'));
});

// When the watcher speaks up without a verdict (2026-12-22: "no result after 20 minutes" only meant that the PC was full).
// `units` stands in for the suite. The clock is ours: `minutes 25` lets 25 minutes pass for the watcher, with its real limits, and goes on once
// it has looked at every step. Nothing here waits for real time, so a busy machine changes nothing (2026-12-23: red under load, 64 s).
const CLOCK = `now=; at=; state=
looked() { while read -r now < $HOME/clock; do # it sleeps again, or it has said its word and is gone
  at=; read -r at 2>/dev/null < $HOME/seen; [ "$at" != "$now" ] || return 0
  if read -r at 2>/dev/null < $HOME/watcher; then state=; read -r state 2>/dev/null < /proc/$at/stat; [[ -n "$state" && "$state" != *") Z "* ]] || return 0; fi
  /bin/sleep 0.02; done; }
minutes() { local i; for ((i = 0; i < $1; i += 5)); do looked; [ -z "$2" ] || echo "| $2 $i"; echo $((now + 300)) > $HOME/clock.new; mv $HOME/clock.new $HOME/clock; looked; done; }
`;
const author = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' };
const NO_GIT = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX'];
/** `up` with two commits and its clone `repo`, made once and copied for each case. The stand-in for the suite runs what FW_TEST_UNITS says. */
let made = null;
function repositories(to) {
  if (!made) {
    made = mkdtempSync(path.join(os.tmpdir(), 'waechter-vorlage-'));
    process.on('exit', () => rmSync(made, { recursive: true, force: true }));
    const env = { ...process.env, ...author };
    for (const name of NO_GIT) delete env[name];
    const git = (dir, ...args) => execFileSync('git', args, { cwd: path.join(made, dir), env, stdio: 'pipe' });
    mkdirSync(path.join(made, 'up/scripts/nightly'), { recursive: true });
    writeFileSync(path.join(made, 'up/scripts/nightly/fernwork-units.sh'), `${CLOCK}eval "$FW_TEST_UNITS"\n`);
    git('up', 'init', '-q', '-b', 'main', '--template='); git('up', 'commit', '-qm', 'one', '--allow-empty'); git('up', 'add', '-A'); git('up', 'commit', '-qm', 'two');
    git('.', 'clone', '-q', '--template=', 'up', 'repo'); git('repo', 'remote', 'set-url', 'origin', '../up');
  }
  for (const dir of ['up', 'repo']) cpSync(path.join(made, dir), path.join(to, dir), { recursive: true });
}
/** Ends every process that still works in `root`, orphans too; returns their command lines. */
function clear(root) {
  const left = [];
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      if (!`${readlinkSync(`/proc/${pid}/cwd`)}/`.startsWith(`${root}/`)) continue;
      left.push(readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim());
      process.kill(Number(pid), 'SIGKILL');
    } catch { /* gone, or not ours */ }
  }
  return left.filter(Boolean);
}
const LIMIT = 90_000; // per test; it takes 1 to 3 s. `node --test` alone would wait for ever
function watch(t, { units, load, laptop = 'exit 255' }) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'waechter-')));
  t.after(() => { clear(root); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  t.signal.addEventListener('abort', () => clear(root));
  const at = (...parts) => path.join(root, ...parts);
  for (const dir of ['bin', 'home']) mkdirSync(at(dir), { recursive: true });
  repositories(root);
  writeFileSync(at('bin/ssh'), `#!/bin/bash\n${laptop}\n`); chmodSync(at('bin/ssh'), 0o755);
  // The watcher's `sleep` ends when the clock moves on, and its `date +%s` reads the clock.
  writeFileSync(at('bin/sleep'), `#!/bin/bash\nread -r now < "$HOME/clock"; echo $PPID > "$HOME/watcher.new"; mv "$HOME/watcher.new" "$HOME/watcher"; echo "$now" > "$HOME/seen.new"; mv "$HOME/seen.new" "$HOME/seen"
while read -r next < "$HOME/clock" && [ "$next" = "$now" ]; do /bin/sleep 0.02; done\n`); chmodSync(at('bin/sleep'), 0o755);
  writeFileSync(at('bin/date'), '#!/bin/bash\n[ "$*" = +%s ] && exec cat "$HOME/clock"\nexec /bin/date "$@"\n'); chmodSync(at('bin/date'), 0o755);
  writeFileSync(at('load'), `${load * os.availableParallelism()} 0 0 1/1 1\n`);
  const env = { ...process.env, HOME: at('home'), PATH: `${at('bin')}:${process.env.PATH}`, FW_NIGHTLY_REPO: at('repo'), FW_LANDUNG_DIR: at('out'), FW_LANDUNG_TROCKEN: '1',
    FW_LANDUNG_AN: 'someone', FW_LANDUNG_ORT: 'pc', FW_LANDUNG_HEAVY: 'env', FW_UNITS_LOADAVG: at('load'), FW_LANDUNG_STUNDE: '12', FW_TEST_UNITS: units };
  for (const name of NO_GIT) delete env[name];
  return more => new Promise((done, failed) => {
    const all = { ...env, ...more };
    for (const name of ['seen', 'watcher']) rmSync(path.join(all.HOME, name), { force: true });
    writeFileSync(path.join(all.HOME, 'clock'), '1800000000\n');
    // Its output is read from a file: an orphan that holds it open is named below instead of being waited for.
    const file = path.join(all.HOME, 'said'), out = openSync(file, 'w');
    const child = spawn('bash', [path.join(repo, 'scripts/nightly/fernwork-nach-landung.sh')], { cwd: root, env: all, stdio: ['ignore', out, 'ignore'] });
    closeSync(out);
    child.on('error', failed);
    child.on('exit', () => {
      const left = clear(root);
      if (left.length) failed(new Error(`the watcher is gone, but still running: ${left.join(' | ')}`)); else done(readFileSync(file, 'utf8'));
    });
  });
}
const green = 'echo SHA=$(git -C "$FW_NIGHTLY_REPO" rev-parse origin/main); echo VERDICT=green\n';
const moving = minutes => `echo STARTED=x; minutes ${minutes} step; ${green}`;
describe('the watcher without a verdict', { concurrency: true }, () => {
test('no message while the suite moves on and the machine is overloaded', { skip, timeout: LIMIT }, async t => assert.equal(await watch(t, { units: moving(40), load: 5 })(), ''));
test('a message when the suite is slow on a machine with room, not before 20 minutes', { skip, timeout: LIMIT }, async t => {
  assert.equal(await watch(t, { units: moving(20), load: 0.5 })(), '');
  assert.match(await watch(t, { units: moving(25), load: 0.5 })(), /ungewöhnlich langsam[\s\S]*20 Minuten gerechnet/);
});
test('overloaded or not, after 45 minutes there is a message', { skip, timeout: LIMIT }, async t =>
  assert.match(await watch(t, { units: moving(50), load: 5 })(), /kommt voran, ist aber noch nicht fertig[\s\S]*45 Minuten gerechnet/));
test('a standstill of 10 minutes is told at once, on an overloaded machine too', { skip, timeout: LIMIT }, async t => {
  assert.equal(await watch(t, { units: `echo STARTED=x; minutes 5; echo "| on"; minutes 5; ${green}`, load: 5 })(), '');
  assert.match(await watch(t, { units: 'echo STARTED=x; minutes 20; echo VERDICT=none\n', load: 5 })(), /STILLSTAND[\s\S]*seit 10 Minuten/);
});
test('a run that died is told at once', { skip, timeout: LIMIT }, async t => assert.match(await watch(t, { units: 'echo STARTED=x; echo "| last words"; kill -9 $$\n', load: 5 })(), /ABGEBROCHEN[\s\S]*last words/));
test('waiting for a place is no standstill, and is told after 45 minutes', { skip, timeout: LIMIT }, async t => {
  assert.equal(await watch(t, { units: `minutes 40; ${green}`, load: 0.5 })(), '');
  assert.match(await watch(t, { units: `minutes 50; ${green}`, load: 0.5 })(), /Seit 45 Minuten[\s\S]*wartet noch auf einen Platz/);
});
test('waiting for a place does not count as running slowly', { skip, timeout: LIMIT }, async t => assert.equal(await watch(t, { units: `minutes 25; ${moving(15)}`, load: 0.5 })(), ''));
test('at night: slow and waiting wait for the morning, a standstill, a crash and a red test do not', { skip, timeout: LIMIT }, async t => {
  const night = { FW_LANDUNG_STUNDE: '3' }, slow = watch(t, { units: moving(25), load: 0.5 });
  assert.equal(await slow(night), '');
  assert.match(await slow({ FW_LANDUNG_STUNDE: '8' }), /gesammelt aus der Nacht[\s\S]*ungewöhnlich langsam/);
  assert.equal(await slow({ FW_LANDUNG_STUNDE: '8' }), '', 'told once');
  assert.match(await watch(t, { units: 'echo STARTED=x; minutes 20; echo VERDICT=none\n', load: 5 })(night), /STILLSTAND/);
  assert.match(await watch(t, { units: 'echo STARTED=x; kill -9 $$\n', load: 5 })(night), /ABGEBROCHEN/);
  assert.match(await watch(t, { units: 'echo STARTED=x; echo SHA=$(git -C "$FW_NIGHTLY_REPO" rev-parse origin/main); echo VERDICT=red; echo RED=one test\n', load: 0.5 })(night), /sind rot[\s\S]*one test/);
});
test('tests that do not run here either are told once: Oracle leaves them to this run', { skip, timeout: LIMIT }, async t => {
  const run = watch(t, { units: 'echo SHA=x; echo "UNMEASURED=NOT MEASURED here: no git: 16 test(s)"; echo VERDICT=green\n', load: 0.5 });
  assert.match(await run(), /also nirgends[\s\S]*no git: 16/);
  assert.equal(await run(), '');
});
test('an overloaded PC hands over to the laptop only when it is idle and released', { skip, timeout: LIMIT }, async t => {
  // The stand-in for ssh: answers the burden, the question for the release file, and runs the suite.
  const laptop = (burden, released) => `case "$*" in *laptop-frei*) exit ${released};; *'heavy --status'*) echo ${burden};; *'cat >'*) cat >/dev/null;; *fernwork-units.sh*) echo ON-LAPTOP >> "$HOME/ran"; echo SHA=x; echo VERDICT=green;; esac`;
  const place = async (burden, released, load) => {
    const run = watch(t, { units: 'echo SHA=x; echo VERDICT=green\n', load, laptop: laptop(burden, released) });
    const home = mkdtempSync(path.join(os.tmpdir(), 'waechter-home-')); t.after(() => rmSync(home, { recursive: true, force: true }));
    await run({ HOME: home }); return existsSync(path.join(home, 'ran')) ? 'laptop' : 'pc';
  };
  assert.equal(await place(20, 0, 5), 'laptop');
  assert.equal(await place(20, 1, 5), 'pc', 'not released');
  assert.equal(await place(150, 0, 5), 'pc', 'somebody waits there');
  assert.equal(await place(20, 0, 0.5), 'pc', 'the PC has room');
});
});
