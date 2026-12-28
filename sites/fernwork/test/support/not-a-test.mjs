// Import first in a script that lies where `node --test` looks for tests (scripts/test-*.mjs, everything under test/) and starts
// a suite or a browser. `node --test` without files runs all of them: on 2026-12-22 a filter that found nothing did that
// and started a browser on the PC. A test that starts such a script on purpose removes NODE_TEST_CONTEXT for it.
import path from 'node:path';

if (process.env.NODE_TEST_CONTEXT) {
  console.error(`${path.basename(process.argv[1] ?? 'this script')} is no test file: it was started by "node --test", probably with an empty list of files. Nothing ran.`);
  process.exit(1);
}
