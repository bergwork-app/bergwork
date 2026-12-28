import createPdfium from './pdfium.js';
import { functions } from './functions.js';

// Keep the upstream wrapping contract, using our matching, pinned native build.
export async function init(overrides) {
  const pdfium = await createPdfium(overrides);
  const wrapped = { pdfium };
  for (const [name, [args, result]] of Object.entries(functions)) {
    const call = pdfium.cwrap(name, result, args);
    // cwrap returns the raw export for numeric signatures; keep boolean results.
    wrapped[name] = result === 'boolean' ? (...values) => !!call(...values) : call;
  }
  return wrapped;
}

export { functions };
