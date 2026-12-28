import { defineConfig, devices } from '@playwright/test';
import { specSetIgnore } from './test/support/spec-sets.mjs';
import { testServer } from './test/support/test-server.mjs';

const { baseURL: BASE_URL, webServer } = testServer();
// Run against an installed browser instead of Playwright's download, e.g. PW_CHANNEL=msedge.
const CHANNEL = process.env.PW_CHANNEL || undefined;
// Everyday PDF editing, run again with the editor's shipped defaults (snapping and mini toolbar on). The cookie tells
// resetAppState() and the specs' own init scripts not to switch them off. Add a spec here when it covers a flow users
// hit with the defaults; it must pass in both projects.
const DEFAULT_UX_SPECS = new RegExp(`(${[
  'pdf-text-entry-contract', 'pdf-selection-path-isolation', 'pdf-links', 'pdf-text-decoration', 'pdf-rich-text-editing',
  'pdf-glyph-run-editing', 'pdf-native-text-frame', 'pdf-native-layer-actions', 'pdf-annotation-duplicate',
  'pdf-reading-text-markup', 'pdf-text-markup-follows-text', 'pdf-image-transform-undo', 'pdf-text-transform-undo',
  'pdf-structure-page-ops', 'pdf-find-precise', 'pdf-save-confirmation',
].join('|')})\\.spec\\.ts$`);
// Not here on purpose: pdf-transform-history (asserts exact drag deltas, which snapping changes) and
// pdf-editing-safety (locates "Size" by label, which the mini toolbar repeats).

// Specs that must not share the machine with other workers, with the reason for each: test/support/spec-sets.mjs. The
// full run (scripts/weekly/run-weekly.mjs) runs everything else with several workers (PW_SPEC_SET=parallel) and the
// rest afterwards with one (serial = timing + resource). timing: only the specs that assert time budgets (alone on
// the machine); resource: the ones that merely need a worker of their own. Without PW_SPEC_SET every spec runs, as
// before.
const SPEC_SET = process.env.PW_SPEC_SET ?? 'all';
const ignoredBySpecSet = specSetIgnore(SPEC_SET);
const specSetIgnoreList = ignoredBySpecSet ? [ignoredBySpecSet] : [];

export default defineConfig({
  testDir: './test/e2e',
  testIgnore: specSetIgnoreList,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Tests of one file run in order in one worker; files are spread over the workers. Each test has its own browser
  // context, so localStorage, IndexedDB and OPFS do not leak between workers.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // One worker by default (the critical tier and agents on the 16 GB PC); the full run passes --workers.
  workers: Number(process.env.PW_WORKERS ?? 1),
  // skipped-fixtures: names the regression tests that skipped for a missing private PDF at the end of each run.
  // history: one JSON line per test result in ~/Workspace/fw-test-history (docs/testing/STRATEGY.md) and the list of
  // red tests that are new. `--reporter=` on the command line replaces all of these: for shorter output set
  // PW_REPORTER=line (or dot) instead; PLAYWRIGHT_JSON_OUTPUT_NAME=<file> adds the JSON report.
  reporter: [
    [process.env.CI ? 'github' : process.env.PW_REPORTER ?? 'list'],
    ['html', { open: 'never' }],
    ...(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME ? [['json'] as ['json']] : []),
    ['./test/reporters/skipped-fixtures.ts'],
    ['./test/reporters/history.ts'],
  ],
  globalSetup: './test/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    // Both record every test and keep only failures. Keeping a trace costs about a minute per red test (green tests
    // are as fast with it as without, interne Notiz test-suite-speed); the full run, with its many
    // red tests, switches it off (PW_TRACE=off) and reruns the red ones with it. PW_VIDEO=off switches the video off.
    trace: (process.env.PW_TRACE ?? 'retain-on-failure') as 'off' | 'retain-on-failure',
    // Video needs Playwright's own ffmpeg download, which PW_CHANNEL setups may lack.
    video: CHANNEL || process.env.PW_VIDEO === 'off' ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
    // Pointer tests assert exact offsets and locate controls by name: snapping and the mini toolbar (which repeats the
    // Properties controls next to the object) are on by default in the editor, off here unless a test turns them on.
    // XC-7: FW_NATIVE_OVERLAY=data runs the specs with the native objects hit as data (also `?nativeOverlay=data` from
    // the editor helpers; the cookie covers specs that open the page themselves).
    storageState: { cookies: [
      ...(process.env.FW_NATIVE_OVERLAY ? [{ name: 'oo-pdf-native-overlay', value: process.env.FW_NATIVE_OVERLAY,
        domain: new URL(BASE_URL).hostname, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const }] : []),
    ],
    origins: [{ origin: BASE_URL, localStorage: [
      { name: 'oo-pdf-snap', value: 'off' }, { name: 'oo-pdf-mini-toolbar', value: 'off' },
    ] }] }
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], channel: CHANNEL } },
    {
      name: 'default-ux',
      testMatch: DEFAULT_UX_SPECS,
      use: {
        ...devices['Desktop Chrome'], channel: CHANNEL,
        storageState: { cookies: [{ name: 'oo-test-editor-defaults', value: '1', domain: new URL(BASE_URL).hostname,
          path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] },
      },
    },
    {
      name: 'mobile',
      testMatch: /usability-navigation\.spec\.ts|games(-help)?\.spec\.ts|heic-decoding\.spec\.ts/,
      use: { ...devices['Pixel 7'], channel: CHANNEL }
    },
    // Real WebKit with iPhone 13 emulation (touch, Safari engine) for the games and iPhone photo intake.
    { name: 'iphone', testMatch: /games(-help)?\.spec\.ts|heic-decoding\.spec\.ts/, use: { ...devices['iPhone 13'] } },
    {
      name: 'hidpi',
      testMatch: /pdf-performance\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 3, channel: CHANNEL }
    }
  ],
  webServer,
});
