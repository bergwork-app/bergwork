import { test, expect } from '@playwright/test';

// Run by test/unit/pdf-editor/known-failures.test.mjs with playwright.known-red-probe.config.ts (not part of the e2e
// suite). A test listed as `kind: red` gets a short timeout that its own test.setTimeout() in the body cannot undo;
// every other test keeps the timeout it asks for. The test that hangs ends by timeout on purpose: the unit test checks
// that it was cut after about 1.5 s and not after the 60 s it asks for.

test('red with an own timeout stays at the entry\'s timeout', async ({}, testInfo) => {
  test.setTimeout(150_000);
  expect(testInfo.timeout).toBe(4000);
  expect(testInfo.annotations.some(annotation => annotation.type === 'known-red')).toBe(true);
});

test('red by prefix: the default of the fixture', async ({}, testInfo) => {
  test.setTimeout(150_000);
  expect(testInfo.timeout).toBe(30_000);
});

test('a red test that hangs ends at its short timeout', async () => {
  test.setTimeout(60_000);
  await new Promise(resolve => setTimeout(resolve, 30_000));
});

test('flaky keeps the timeout of the test', async ({}, testInfo) => {
  test.setTimeout(77_000);
  expect(testInfo.timeout).toBe(77_000);
});

test('a test that is not listed sets its own timeout', async ({}, testInfo) => {
  test.setTimeout(88_000);
  expect(testInfo.timeout).toBe(88_000);
  expect(testInfo.annotations.some(annotation => annotation.type === 'known-red')).toBe(false);
});
