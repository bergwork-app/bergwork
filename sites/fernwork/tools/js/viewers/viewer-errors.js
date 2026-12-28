// Readable messages for files a viewer cannot open. Library internals ("Invalid typed array length: 35053904385",
// "Cannot read properties of undefined (reading 'arguments')", JSZip's "Can't find end of central directory …")
// become one sentence that names the file and the format; messages we wrote ourselves (ViewerFileError) pass through.

export class ViewerFileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ViewerFileError';
  }
}

const INTERNAL_MESSAGE = /undefined|null\b|reading '|properties of|typed array|DataView|offset|bounds|out of range|central directory|jszip|is not a function|is not iterable|unexpected (?:end|token)|array length|call stack|\bNaN\b|wasm|RuntimeError|abort\(|failed to execute/i;

export function viewerFileErrorMessage(error, { fileName = '', format = '' } = {}) {
  const subject = fileName ? `“${fileName}”` : 'this file';
  const message = String(error?.message || '').trim();
  if (error?.name === 'ViewerFileError') return `Could not open ${subject}: ${message}`;
  const internal = !message || INTERNAL_MESSAGE.test(message)
    || ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError'].includes(error?.name);
  if (internal) return `Could not open ${subject}: the file is damaged or is not a valid ${format || 'file of this type'}${format ? ' file' : ''}.`;
  return `Could not open ${subject}: ${message.replace(/\.?$/, '.')}`;
}
