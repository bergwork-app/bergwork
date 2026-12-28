// Error codes of the Image CLI and MCP server and their exit codes (same scheme as the PDF CLI).
export class CliError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** 0 done · 1 failed · 2 usage (bad arguments, output exists) · 3 not applied (refused) · 4 input · 5 setup. */
export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, notApplied: 3, input: 4, setup: 5 });

const BY_CODE = {
  'bad-argument': EXIT.usage, 'output-exists': EXIT.usage, refused: EXIT.notApplied, unsupported: EXIT.notApplied,
  'input-unreadable': EXIT.input, 'not-image': EXIT.input, 'setup-missing': EXIT.setup,
};

export const exitCodeFor = (code) => BY_CODE[code] ?? EXIT.failed;

export function errorPayload(error) {
  if (error instanceof CliError) return { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) };
  return { code: 'internal', message: String(error?.stack || error?.message || error) };
}
