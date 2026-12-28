import { defineConfig } from 'vitest/config';
import { bergworkResolve } from '../../packages/image-editor/vite.bergwork';

// The desktop host's tests (src-tauri/frontend); the editor's own tests are in packages/image-editor.
export default defineConfig({
  resolve: bergworkResolve,
  test: { environment: 'node', include: ['tests/unit/**/*.test.ts'], setupFiles: ['tests/setup.ts'], testTimeout: 60_000 },
});
