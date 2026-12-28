import { defineConfig, devices } from '@playwright/test';
import { testServer } from './test/support/test-server.mjs';

// Basics matrix with real files. Local by default; PW_BASE_URL=https://fernwork.net checks the live site.
const { baseURL: BASE_URL, webServer } = testServer();
const CHANNEL = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: './test/smoke',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: true,
  workers: Number(process.env.SMOKE_WORKERS ?? 3),
  retries: 1,
  reporter: [['list'], ['json', { outputFile: 'test/artifacts/smoke/results.json' }]],
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
  },
  outputDir: 'test/artifacts/smoke/output',
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: CHANNEL } },
    { name: 'phone', grep: /@phone/, use: { ...devices['Pixel 7'], channel: CHANNEL } },
  ],
  webServer,
});
