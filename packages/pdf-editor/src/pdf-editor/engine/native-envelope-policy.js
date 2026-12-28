const MAX_NATIVE_ENVELOPE_TEXT_UTF16_UNITS = 4096;

const EXCLUDED_FIELDS = Object.freeze([
  'matrix',
  'transform',
  'opacity',
  'opacityChannels',
  'layout',
  'layoutChange',
  // Condensing rewrites the text matrix; the envelope keeps the operand only.
  'fitToSourceWidth',
  // Letters in another font than the line's.
  'characterStyle',
]);

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isFalseOrAbsent(record, key) {
  return !Object.hasOwn(record, key) || record[key] === false;
}

function hasOnlyPairedUtf16(text) {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Pure admission for the narrow native Contents-envelope text replacement.
 * False always means the established worker preflight/apply route remains in
 * force; this function grants no native target, binding, or fidelity proof.
 */
export function isNativeEnvelopeTextReplacementRequest(command, commandCount) {
  if (commandCount !== 1 || !Number.isSafeInteger(commandCount)) return false;
  if (!isPlainRecord(command) || command.type !== 'text.replace') return false;
  const payload = command.payload;
  if (!isPlainRecord(payload) || payload.allowNaturalWidth !== true) return false;
  if (typeof payload.text !== 'string' || payload.text.length < 1 ||
      payload.text.length > MAX_NATIVE_ENVELOPE_TEXT_UTF16_UNITS) return false;
  if (payload.text.includes('\0') || /[\r\n]/u.test(payload.text) || !hasOnlyPairedUtf16(payload.text)) return false;
  for (const flag of ['fontOverride', 'fontSizeOverride', 'colorOverride', 'textBlock', 'textFrame', 'complexText']) {
    if (!isFalseOrAbsent(payload, flag)) return false;
  }
  if (Object.hasOwn(payload, 'richTextDocument') || Object.hasOwn(payload, 'fontResourceHash')) return false;
  if (Object.hasOwn(payload, 'fontResourceHashes')) {
    if (!Array.isArray(payload.fontResourceHashes) || payload.fontResourceHashes.length !== 0) return false;
  }
  if (EXCLUDED_FIELDS.some(field => Object.hasOwn(payload, field))) return false;
  return true;
}

