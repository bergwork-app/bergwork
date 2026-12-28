import { test } from '@playwright/test';
import { matrixPart } from './support/matrix-parts';

// Every usable file of the corpus, about 25 minutes with four workers. Only when asked for by name (`run-queued.sh <sha> spec
// test/e2e/pdf-matrix-all.spec.ts`): scripts/nightly/fernwork-matrix.sh does it every night and compares with the night before.
test.use({ trace: 'off', video: 'off' });
test.describe('every file of the corpus', { tag: '@weekly' }, () => {
  test.skip(!['all', undefined].includes(process.env.PW_SPEC_SET), 'runs by itself at night: scripts/nightly/fernwork-matrix.sh');
  for (let part = 1; part <= 12; part += 1) test(`alles, part ${part} of 12`, { tag: '@private-slow' }, ({ browserName }, info) => matrixPart('alles', part, 12, browserName, info));
});
