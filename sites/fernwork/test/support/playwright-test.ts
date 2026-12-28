// `@playwright/test` as the specs see it (tsconfig.json maps the package name here): the same API, but `test` has two
// automatic fixtures. A test listed as `kind: red` in test/known-failures.json gets a short timeout (30 s unless the entry
// says `timeoutMs`), so a known red no longer holds a worker for its own 60-250 s test.setTimeout. It still runs and
// still passes when it is fixed: the history reporter then names it ("green again"), see docs/testing/STRATEGY.md.
// This file imports `playwright/test` (what `@playwright/test` re-exports), not the mapped name.
import { relative, dirname } from 'node:path';
import { test as base } from 'playwright/test';
import { loadKnownFailures, redTimeoutMs, testNameFromTitlePath } from './known-failures.mjs';
import { mitTempo } from './tempo';

export * from 'playwright/test';

let known: ReturnType<typeof loadKnownFailures> | undefined;

export const test = base.extend<{ knownRedTimeout: void; tempoAbschluss: void }>({
  // Time guards that measure the machine's capacity along with the product (./tempo.ts), with a timeout of its own.
  tempoAbschluss: [async ({}, use, testInfo) => { await mitTempo(use, testInfo); }, { auto: true, timeout: 180_000 }],
  knownRedTimeout: [async ({}, use, testInfo) => {
    const site = testInfo.config.configFile ? dirname(testInfo.config.configFile) : process.cwd();
    known ??= loadKnownFailures(site);
    const ms = known.length ? redTimeoutMs(known, {
      file: `test/e2e/${relative(testInfo.config.rootDir, testInfo.file).split('\\').join('/')}`,
      name: testNameFromTitlePath(testInfo.titlePath),
      project: testInfo.project.name,
    }) : undefined;
    if (ms) {
      testInfo.setTimeout(ms);
      testInfo.annotations.push({ type: 'known-red', description: `short timeout ${ms} ms (test/known-failures.json)` });
      // The tests set their own long timeout in the body (test.setTimeout(150_000)), after this fixture: not for a known red.
      testInfo.setTimeout = () => {};
    }
    await use();
  }, { auto: true }],
});
