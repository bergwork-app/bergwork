import { defineConfig } from '@playwright/test';

// Probe for the short timeout of known red tests (test/support/playwright-test.ts): no browser, no web server, a list of
// known failures of its own. test/unit/pdf-editor/known-failures.test.mjs runs it; by hand:
//   npx playwright test -c playwright.known-red-probe.config.ts
// The workers inherit the environment of this process, so the fixture and the history reporter read the probe's list.
process.env.FW_KNOWN_FAILURES_FILE = 'test/known-red-probe/known-failures.json';
process.env.FW_TEST_HISTORY = 'off';
delete process.env.FW_KNOWN_RED_TIMEOUT_MS;

export default defineConfig({
  testDir: './test/known-red-probe',
  timeout: 20_000,
  workers: 1,
  reporter: [[process.env.PW_REPORTER ?? 'list']],
  projects: [{ name: 'probe' }],
});
