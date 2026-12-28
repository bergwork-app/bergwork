// The browser tests after a landing (scripts/nightly/betroffen.mjs): who is blamed, what counts as a verdict, and what is tested when main moves on
// while the run waits. Small repositories and a run-queued.sh of our own, no browser.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';

import { notMeasured } from '../../support/not-measured.mjs';

const nightly = path.resolve(import.meta.dirname, '../../../../../scripts/nightly');
const skip = notMeasured({ git: true, files: ['scripts/nightly/betroffen.mjs'] }) || process.platform !== 'linux';

/** `reds(sha name)`: what run-queued.sh reports, by the subject of the commit it ran. */
function watcher(t, { reds = {}, meanwhile = '', broken = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'betroffen-')), at = (...parts) => path.join(root, ...parts);
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const dir of ['home', 'bin', 'cloud', 'up/sites/fernwork/scripts', 'script']) mkdirSync(at(dir), { recursive: true });
  for (const name of ['betroffen.mjs', 'betroffen-waehlen.sh', 'verdacht.mjs']) cpSync(path.join(nightly, name), at('script', name));
  const env = { ...process.env, HOME: at('home'), PATH: `${at('bin')}:${process.env.PATH}`, FW_BETROFFEN_DIR: at('out'), FW_NIGHTLY_REPO: at('repo'), FW_CLOUD_DIR: at('cloud'), FW_TEST_HISTORY_DIR: at('history'), FW_BETROFFEN_TROCKEN: '1',
    FW_BETROFFEN_UHR: '12:00', FW_LANDUNG_AN: 'chief', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name];
  const git = (dir, ...args) => execFileSync('git', args, { cwd: at(dir), env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const script = (file, text) => { writeFileSync(at(file), text); chmodSync(at(file), 0o755); };
  script('bin/systemctl', '#!/bin/bash\nexit 3\n');
  // The chooser of the repository, as far as it matters here: it says for which commit and since when.
  writeFileSync(at('up/sites/fernwork/scripts/test-affected.mjs'), `const a = process.argv, o = name => a[a.indexOf(name) + 1]; // '--tests'
if (a.includes('--pack')) console.log('packed'); else console.log('chosen\\n' + (process.env.NOTHING ? 'nothing' : o('--head') + ' affected --since ' + o('--base') + ' --most ' + o('--most')));\n`);
  // Like the real one: asks FW_SPAET for the arguments when the place is there, then writes a result folder.
  script('cloud/run-queued.sh', `#!/bin/bash
echo "$FW_WORKERS $*" >> ${at('asked')}
if [ -n "$FW_SPAET" ]; then ${meanwhile}
  new=$("$FW_SPAET") || { echo "nothing"; exit 0; }; set -- $new; echo "late $*" >> ${at('asked')}; fi
${broken ? 'echo "CLOUD NICHT ERREICHBAR"; exit 90' : ''}
D=${at('cloud')}/results/$1-affected-1; mkdir -p "$D"; node ${at('result.mjs')} "$D" "$(git -C ${at('repo')} log -1 --format=%s "$1")"; echo "== fertig x rc=$(cat "$D/exit-code"), Ergebnisse: $D"\n`);
  writeFileSync(at('result.mjs'), `import { writeFileSync } from 'node:fs'; const [dir, subject] = process.argv.slice(2), reds = (${JSON.stringify(reds)})[subject] ?? [];
const all = ['one', 'two', 'three'].filter(title => !(subject === 'first' && title === 'three')).map(title => ({ file: 'a.spec.ts', line: 7, title, project: 'chromium', status: reds.includes(title) ? 'failed' : 'passed', pass: 'affected-breadth' }));
writeFileSync(dir + '/summary.json', JSON.stringify({ tests: all, verdict: { new: all.filter(test => test.status === 'failed'), flaky_rerun: [], not_rerun: [] } })); writeFileSync(dir + '/exit-code', reds.length ? '1' : '0');\n`);
  const land = (subject, thread) => {
    git('up', 'commit', '-q', '--allow-empty', '-m', subject);
    if (thread) { const note = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: at('up'), env, input: `thread=${thread}\nhost=pc\n`, encoding: 'utf8' }).trim(); git('up', 'update-ref', `refs/landungen/${git('up', 'rev-parse', 'HEAD')}`, note); }
    return git('up', 'rev-parse', 'HEAD');
  };
  git('up', 'init', '-q', '-b', 'main', '--template='); git('up', 'add', '-A'); const first = land('first');
  git('.', 'clone', '-q', '--template=', 'up', 'repo');
  const look = (more = {}) => { const run = spawnSync(process.execPath, [at('script/betroffen.mjs')], { env: { ...env, ...more }, encoding: 'utf8' }); assert.equal(run.stderr, ''); return run.stdout; };
  const read = file => (existsSync(at(file)) ? readFileSync(at(file), 'utf8') : '');
  assert.equal(look(), ''); // the first look only notes where it begins
  return { look, land, first, read, at, git };
}

describe('the browser tests after a landing', { skip, concurrency: true }, () => {
  test('green says nothing, and the next look has nothing to do', t => {
    const w = watcher(t), second = w.land('second', 'lander');
    assert.equal(w.look(), '');
    assert.equal(w.read('asked'), `4 ${second} affected\nlate ${second} affected --since ${w.first} --most 60\n`);
    assert.equal(w.read('out/last-sha'), second);
    assert.equal(w.look(), ''); assert.equal(w.read('asked').split('\n').length, 3);
  });

  test('new red goes to who landed and to the coordinator, red before is said to be that', t => {
    const w = watcher(t, { reds: { first: ['two'], second: ['one', 'two', 'three'] } }); w.land('second', 'lander');
    const said = w.look();
    assert.deepEqual(said.match(/^== an .*/gm), ['== an pc/lander', '== an chief']);
    assert.match(said, /NEU ROT, auch allein wiederholt[^\n]*\n- a\.spec\.ts:7 › one \(davor grün\)\n- a\.spec\.ts:7 › three \(davor gab es dort nicht\)\nSCHON VORHER ROT[^\n]*\n- a\.spec\.ts:7 › two\n/);
    assert.match(said, /Gelandet:\n- [0-9a-f]+ second/);
  });

  test('only red before: nobody who landed is told', t => {
    const w = watcher(t, { reds: { first: ['two'], second: ['two'] } }); w.land('second', 'lander');
    const said = w.look();
    assert.deepEqual(said.match(/^== an .*/gm), ['== an chief']);
    assert.doesNotMatch(said, /NEU ROT|Gelandet/);
  });

  test('main moves on while the run waits: the newest is tested, for everything since the last judged state', t => {
    const w = watcher(t, { reds: { third: ['one'] }, meanwhile: 'git -C "$(dirname "$0")/../up" commit -q --allow-empty -m third' }); w.land('second', 'lander');
    const said = w.look(), third = w.git('up', 'rev-parse', 'HEAD');
    assert.match(w.read('asked'), new RegExp(`late ${third} affected --since ${w.first}`));
    assert.match(said, /eine davon war es:\n- [0-9a-f]+ third\n- [0-9a-f]+ second/);
    assert.equal(w.read('out/last-sha'), third);
  });

  test('no result is neither red nor green: tried again, told after three times', t => {
    const w = watcher(t, { broken: true }); w.land('second', 'lander');
    assert.equal(w.look(), ''); assert.equal(w.look(), '');
    assert.match(w.look(), /^== an chief\n.*dreimal kein Ergebnis/);
    assert.equal(w.read('out/last-sha'), w.first);
  });

  test('nothing to test, before the nightly run, switched off, and the nightly run as the last judged state', t => {
    const w = watcher(t), second = w.land('second');
    assert.equal(w.look({ FW_BETROFFEN_UHR: '1:30' }), ''); assert.equal(w.read('asked'), '');
    writeFileSync(w.at('out/aus'), ''); w.look(); assert.equal(w.read('asked'), ''); rmSync(w.at('out/aus'));
    mkdirSync(w.at('history/nightly'), { recursive: true }); writeFileSync(w.at('history/nightly/last-sha'), second);
    w.look(); assert.equal(w.read('asked'), ''); assert.equal(w.read('out/last-sha'), second);
    const third = w.land('third');
    w.look({ NOTHING: '1' }); assert.equal(w.read('out/last-sha'), third); assert.doesNotMatch(w.read('asked'), /late/);
  });

  test('a PDF test that wobbles twice with the same fault is told once a day, and again only with a new run', t => {
    const w = watcher(t), today = new Date(), two = n => String(n).padStart(2, '0');
    const run = (hour, message, name = 'pdf-a.spec.ts') => {
      const dir = w.at('cloud/results', `${two(hour)}aaaaaaa-affected-${today.getFullYear()}${two(today.getMonth() + 1)}${two(today.getDate())}-${two(hour)}00`);
      const test = { file: name, line: 7, title: 'group › fast', pass: 'affected-breadth' };
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ tests: [{ ...test, status: message ? 'failed' : 'passed' }], verdict: { flaky_rerun: message ? [test] : [] } }));
      writeFileSync(path.join(dir, 'playwright-affected-breadth.json'), JSON.stringify({ suites: [{ file: name, suites: [{ title: 'group', specs: [{ file: name, line: 7, title: 'fast', tests: [{ results: [{ status: 'failed', errors: [{ message, location: { file: `/x/${name}`, line: 9 } }] }] }] }] }] }] }));
    };
    const day = hour => ({ FW_BETROFFEN_UHR: `${hour}:00` }), again = () => rmSync(w.at('out/verdacht.json'), { force: true });
    run(1, 'Error: line 12 moved by 8'); run(2, ''); run(3, 'Error: something else'); again();
    assert.equal(w.look(day(9)), '', 'two wobbles, but not the same fault'); again();
    run(4, 'Error: line 40 moved by 152'); run(1, 'Error: x', 'calc.spec.ts'); run(1, 'Error: line 12 moved by 8');
    assert.equal(w.look(day(7)), '', 'not before 8');
    assert.match(w.look(day(9)), /^== an chief\n[^\n]*VERDACHT, kein Befund[^\n]*\n1\. 2 von 4, neu: pdf-a\.spec\.ts › group › fast\n   gescheitert in pdf-a\.spec\.ts:9: line 40 moved by 152\n   Läufe: 04aaaaaaa \(.* 04:00 affected\), 01aaaaaaa/);
    assert.equal(w.look(day(10)), '', 'once a day');
    const tomorrow = () => writeFileSync(w.at('out/verdacht.json'), JSON.stringify({ ...JSON.parse(w.read('out/verdacht.json')), day: 'yesterday' }));
    tomorrow(); assert.equal(w.look(day(9)), '', 'nothing new');
    run(5, 'Error: line 1 moved by 1'); tomorrow();
    assert.match(w.look(day(9)), /1\. 3 von 5, wieder: /);
  });
});
