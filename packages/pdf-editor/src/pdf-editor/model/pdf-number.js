// PDF numbers (ISO 32000-2, 7.3.3) have no exponent. JavaScript uses one below 1e-6,
// and even toFixed switches to it from 1e21 on.
export function pdfNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(`Not a finite PDF number: ${value}`);
  if (Math.abs(number) >= 1e21) return BigInt(number).toString();
  if (Number.isInteger(number)) return String(number);
  const text = number.toFixed(10).replace(/0+$/u, '').replace(/\.$/u, '');
  return text === '-0' ? '0' : text;
}

// Keep each writer's precision (positions, colours, matrices) and the existing rounding of half steps.
export function roundedPdfNumber(value, places) {
  const factor = 10 ** places;
  return pdfNumber(Number.isInteger(value) ? value : Math.round(Number(value) * factor) / factor);
}

// Negligible residues of a quarter turn in single precision, e.g. sin(pi) = -8.74228e-08.
export const pdfCoordinate = value => Math.abs(value) < 1e-7 ? 0 : Number(value);
