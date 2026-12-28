import { test, expect } from '@playwright/test';
import { tempo } from '../support/tempo';

// Run by test/unit/pdf-editor/tempo.test.mjs with playwright.tempo-probe.config.ts (not part of the e2e suite), once with
// a quiet value that makes this machine look idle and once with one that makes it look full.

test('within the limit', async () => { tempo.start().unter('open', 10, 100); });

test('over the limit', async () => { tempo.start().unter('open', 1000, 100); });

test('one of two over the limit', async () => {
  const messung = tempo.start();
  messung.unter('open', 10, 100);
  messung.unter('close', 1000, 100);
});

test('over the limit, then red for another reason', async () => {
  tempo.start().unter('open', 1000, 100);
  expect(1, 'the page is wrong').toBe(2);
});

test('red for another reason before the measurement', async () => { expect(1, 'the page is wrong').toBe(2); });
