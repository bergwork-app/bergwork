import { fileURLToPath } from 'node:url';
import editor from '../../packages/image-editor/playwright.config';

// Exercise the desktop integration in the editor's browser harness, using its Vite server and its Playwright version.
export default {
  ...editor,
  testDir: './tests/e2e',
  webServer: { ...editor.webServer, cwd: fileURLToPath(new URL('../../packages/image-editor/', import.meta.url)) },
};
