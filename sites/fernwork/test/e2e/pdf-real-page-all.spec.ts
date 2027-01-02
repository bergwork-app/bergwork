import { test } from '@playwright/test';
import { walkTests } from './support/real-page-walk';

// Every usable file of the corpus in the real page (support/real-page-walk.ts). Only when asked for by name, like
// pdf-matrix-all.spec.ts: `run-queued.sh <sha> spec test/e2e/pdf-real-page-all.spec.ts`.
test.use({ trace: 'off', video: 'off' });
walkTests('in Chromium');
