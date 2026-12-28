// Tests of our own scripts need the real git and files of the repository. The export on the Oracle machine has neither, on
// purpose (docs/testing/ORACLE.md): there such a test is skipped with this reason, and scripts/test-known.mjs counts it aloud.
// It is never lost: the push hook and the watcher after a landing (scripts/nightly/fernwork-nach-landung.sh) run it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../../..');
export const NOT_MEASURED = 'NOT MEASURED here';

/** For `{ skip }` of a test: the reason when this machine lacks git or one of the files, else false. */
export function notMeasured({ git = false, files = [] }, root = repo) {
  const missing = files.filter(file => !existsSync(path.join(root, file)));
  if (git && !/^git version /.test(spawnSync('git', ['--version'], { encoding: 'utf8' }).stdout ?? '')) missing.unshift('git');
  return missing.length ? `${NOT_MEASURED}: no ${missing.join(', ')}` : false;
}
