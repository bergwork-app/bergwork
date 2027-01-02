import { test } from '@playwright/test';
import { walkTests } from './support/real-page-walk';

// pdf-real-page-all.spec.ts in WebKit, the engine of the Linux and Mac apps: every file there too, it is slower with many nodes.
test.use({ trace: 'off', video: 'off', browserName: 'webkit', channel: undefined });
walkTests('in WebKit');
