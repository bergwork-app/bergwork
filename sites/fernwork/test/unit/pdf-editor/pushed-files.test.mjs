// Which files a push changes (.githooks/pushed-files.sh): what the unit tests before a landing are chosen from. Too many made every
// landing slow, one too few would let a red test through until the watcher finds it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { notMeasured } from '../../support/not-measured.mjs';

const script = path.resolve(import.meta.dirname, '../../../../../.githooks/pushed-files.sh'), NONE = '0'.repeat(40), MAIN = 'refs/heads/main';
const skip = notMeasured({ git: true, files: ['.githooks/pushed-files.sh'] }) || process.platform === 'win32';

/** main with a.txt, b.txt and same.txt, and a branch from it. `files(local, ref, remote)`: the files, or 'everything'. */
function repository(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pushed-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name];
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (changes, message = 'x') => {
    for (const [name, text] of Object.entries(changes)) writeFileSync(path.join(root, name), text);
    git('add', '-A'); git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const files = (...args) => {
    const run = spawnSync('sh', ['-c', '. "$0"; pushed_files "$@"', script, ...args], { cwd: root, env, encoding: 'utf8' });
    return run.status === 0 ? run.stdout.split('\n').filter(Boolean).sort() : 'everything';
  };
  git('init', '-q', '-b', 'main');
  const first = commit({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'same.txt': '1\n' });
  git('checkout', '-q', '-b', 'branch');
  return { git, commit, files, first, root };
}

test('a branch that merged main counts with its own files only', { skip }, t => {
  const { git, commit, files } = repository(t);
  commit({ 'own.txt': 'mine' });
  git('checkout', '-q', 'main');
  const main = commit({ 'a.txt': 'from main\n', 'm.txt': 'from main\n' });
  git('checkout', '-q', 'branch'); git('merge', '-q', '-m', 'merge main', 'main');
  assert.deepEqual(files(git('rev-parse', 'HEAD'), MAIN, main), ['own.txt']);
});

test('a conflict solved in the merge is a change of its own', { skip }, t => {
  const { git, commit, files } = repository(t);
  commit({ 'same.txt': 'branch\n' });
  git('checkout', '-q', 'main');
  const main = commit({ 'same.txt': 'main\n', 'a.txt': 'from main\n' });
  git('checkout', '-q', 'branch');
  assert.throws(() => git('merge', '-q', '-m', 'merge main', 'main'), 'a conflict');
  assert.deepEqual(files(commit({ 'same.txt': 'both\n' }, 'solved'), MAIN, main), ['same.txt']);
});

test('something changed only while merging, in a file neither side touched, counts too', { skip }, t => {
  const { git, commit, files } = repository(t);
  commit({ 'own.txt': 'mine' });
  git('checkout', '-q', 'main');
  const main = commit({ 'a.txt': 'from main\n' });
  git('checkout', '-q', 'branch'); git('merge', '-q', '--no-commit', '--no-ff', 'main');
  assert.deepEqual(files(commit({ 'b.txt': 'in the merge\n' }), MAIN, main), ['b.txt', 'own.txt']);
});

test('several branches bundled into one landing: the files of all of them', { skip }, t => {
  const { git, commit, files, first } = repository(t);
  commit({ 'one.txt': '1' });
  git('checkout', '-q', '-b', 'second', 'main'); commit({ 'two.txt': '2' });
  git('checkout', '-q', '-b', 'bundle', 'main'); git('merge', '-q', '--no-ff', '-m', 'one', 'branch'); git('merge', '-q', '--no-ff', '-m', 'two', 'second');
  assert.deepEqual(files(git('rev-parse', 'HEAD'), MAIN, first), ['one.txt', 'two.txt']);
});

test('both names of a renamed file and a deleted file count', { skip }, t => {
  const { git, files, first } = repository(t);
  git('mv', 'a.txt', 'renamed.txt'); git('rm', '-q', 'b.txt'); git('commit', '-qm', 'x');
  assert.deepEqual(files(git('rev-parse', 'HEAD'), MAIN, first), ['a.txt', 'b.txt', 'renamed.txt']);
});

test('not told for sure means everything: main moved on, or its commit is not here', { skip }, t => {
  const { git, commit, files } = repository(t);
  const own = commit({ 'own.txt': 'mine' });
  git('checkout', '-q', 'main');
  const moved = commit({ 'a.txt': 'from main\n' });
  assert.equal(files(own, MAIN, moved), 'everything');
  assert.equal(files(own, MAIN, 'f'.repeat(40)), 'everything');
  assert.equal(files(own, 'refs/heads/branch', 'f'.repeat(40)), 'everything');
});

test('a branch rewritten or pushed for the first time: the files of its commits', { skip }, t => {
  const { git, commit, files, first } = repository(t);
  const old = commit({ 'old.txt': '1' });
  git('update-ref', 'refs/remotes/origin/main', first);
  git('reset', '-q', '--hard', first);
  const own = commit({ 'own.txt': 'mine' });
  assert.deepEqual(files(own, 'refs/heads/branch', old), ['own.txt']);
  assert.deepEqual(files(own, 'refs/heads/branch', NONE), ['own.txt']);
});
