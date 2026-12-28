import { test } from '@playwright/test';
import { matrixPart } from './support/matrix-parts';

// The small set of the matrix: the office documents and one file per program. The whole corpus: pdf-matrix-all.spec.ts.
test.use({ trace: 'off', video: 'off' });
test.describe('everyday operations on PDFs from many programs keep the picture', () => {
  for (let part = 1; part <= 3; part += 1) test(`klein, part ${part} of 3`, { tag: '@private-slow' }, ({ browserName }, info) => matrixPart('klein', part, 3, browserName, info));
});
