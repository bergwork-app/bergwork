// Which machine may start a browser (docs/testing/STRATEGY.md, "Wo läuft was"): the PC with the Oracle tools never does.
// It is recognised by those tools, so no machine name stands in the code. Plain Node tests and Rust stay allowed there.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The folder of the Oracle tools (run-queued.sh), '' on every other machine. */
export function oracleTools(env = process.env) {
  const dir = env.FW_CLOUD_DIR || path.join(os.homedir(), 'Workspace', 'fw-cloud');
  return existsSync(path.join(dir, 'run-queued.sh')) ? dir : '';
}

/** Why no browser may start here, '' where it may. */
export const browserForbidden = (env = process.env) => (oracleTools(env)
  ? 'No browser tests on this PC (a kernel crash in a Chromium process, cause open; docs/testing/STRATEGY.md, "Wo läuft was").'
  : '');
