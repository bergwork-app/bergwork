import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const helper = resolve(fileURLToPath(new URL(
  '../../../../../packages/pdf-editor/pdfium/apply-patch-series.sh', import.meta.url,
)));

// Git hooks export GIT_DIR, GIT_INDEX_FILE and friends: inherited, they point every git call below at the real
// repository instead of the temporary one (a pre-push run re-initialised it as bare and committed "base" there).
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env }).trim();
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'fw-patch-series-test-'));
  const repo = join(root, 'repo');
  const patches = join(root, 'patches');
  mkdirSync(repo);
  mkdirSync(patches);
  git(repo, 'init', '--quiet');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Fernwork Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'config', 'core.eol', 'lf');
  writeFileSync(join(repo, 'state.txt'), 'base\n');
  git(repo, 'add', 'state.txt');
  git(repo, 'commit', '--quiet', '-m', 'base');

  writeFileSync(join(repo, 'state.txt'), 'base\nfirst\n');
  writeFileSync(join(repo, 'transient.txt'), 'created-by-first\n');
  git(repo, 'add', '-N', 'transient.txt');
  const first = join(patches, '01.patch');
  writeFileSync(first, execFileSync('git', ['-C', repo, 'diff', '--binary', '--src-prefix=a/', '--dst-prefix=b/'], { encoding: 'utf8', env }));
  git(repo, 'add', 'state.txt', 'transient.txt');
  writeFileSync(join(repo, 'state.txt'), 'base\nsecond-overlap\n');
  rmSync(join(repo, 'transient.txt'));
  const second = join(patches, '02.patch');
  writeFileSync(second, execFileSync('git', ['-C', repo, 'diff', '--binary', '--src-prefix=a/', '--dst-prefix=b/'], { encoding: 'utf8', env }));
  git(repo, 'read-tree', 'HEAD');
  writeFileSync(join(repo, 'state.txt'), 'base\n');
  return { root, repo, series: [first, second] };
}

function applySeries(repo, series) {
  const bashPath = value => value.replaceAll('\\', '/').replace(
    /^([A-Za-z]):\//,
    (_, drive) => `/mnt/${drive.toLowerCase()}/`,
  );
  return spawnSync('bash', [bashPath(helper), bashPath(repo),
    ...series.map(bashPath)], { encoding: 'utf8', env });
}

function checkSeries(repo, series) {
  const bashPath = value => value.replaceAll('\\', '/').replace(
    /^([A-Za-z]):\//,
    (_, drive) => `/mnt/${drive.toLowerCase()}/`,
  );
  return spawnSync('bash', [bashPath(helper), '--check-only', bashPath(repo),
    ...series.map(bashPath)], { encoding: 'utf8', env });
}

function removeFixture(root) {
  const resolvedRoot = resolve(root);
  const resolvedTemp = `${resolve(tmpdir())}${sep}`;
  assert.ok(resolvedRoot.startsWith(resolvedTemp));
  assert.ok(basename(resolvedRoot).startsWith('fw-patch-series-test-'));
  rmSync(resolvedRoot, { recursive: true, force: true });
}

test('applies fresh base, valid prefix, and fully applied overlapping series', () => {
  for (const startingPrefix of [0, 1, 2]) {
    const item = fixture();
    try {
      if (startingPrefix >= 1) git(item.repo, 'apply', item.series[0]);
      if (startingPrefix >= 2) git(item.repo, 'apply', item.series[1]);
      const result = applySeries(item.repo, item.series);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(join(item.repo, 'state.txt'), 'utf8'),
        'base\nsecond-overlap\n');
      assert.throws(() => readFileSync(join(item.repo, 'transient.txt')),
        /ENOENT/);
      const repeated = applySeries(item.repo, item.series);
      assert.equal(repeated.status, 0, repeated.stderr);
    } finally {
      removeFixture(item.root);
    }
  }
});

test('rejects partial or unknown overlap without changing the live tree', () => {
  const item = fixture();
  try {
    writeFileSync(join(item.repo, 'state.txt'), 'base\nunknown-partial\n');
    const before = readFileSync(join(item.repo, 'state.txt'), 'utf8');
    const result = applySeries(item.repo, item.series);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not exactly one valid ordered patch-series prefix/);
    assert.equal(readFileSync(join(item.repo, 'state.txt'), 'utf8'), before);
  } finally {
    removeFixture(item.root);
  }
});

test('check-only proves a valid prefix without applying and unrelated files survive', () => {
  const item = fixture();
  try {
    git(item.repo, 'apply', item.series[0]);
    writeFileSync(join(item.repo, 'unrelated.txt'), 'keep-me\n');
    const before = readFileSync(join(item.repo, 'state.txt'), 'utf8');
    const result = checkSeries(item.repo, item.series);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(item.repo, 'state.txt'), 'utf8'), before);
    assert.equal(readFileSync(join(item.repo, 'transient.txt'), 'utf8'),
      'created-by-first\n');
    assert.equal(readFileSync(join(item.repo, 'unrelated.txt'), 'utf8'), 'keep-me\n');
  } finally {
    removeFixture(item.root);
  }
});
