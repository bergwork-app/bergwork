import { defineConfig } from '@playwright/test';

// Probe for the `tempo` fixture (test/support/tempo.ts) and what the reports say about it: no browser, no web server.
// test/unit/pdf-editor/tempo.test.mjs runs it with a test history and a quiet value of its own.
process.env.FW_KNOWN_FAILURES_FILE = 'test/tempo-probe/known-failures.json';

export default defineConfig({
  testDir: './test/tempo-probe',
  timeout: 20_000,
  workers: 1,
  reporter: [[process.env.PW_REPORTER ?? 'list'], ['./test/reporters/history.ts'],
    ...(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME ? [['json'] as ['json']] : [])],
  projects: [{ name: 'probe' }],
});
