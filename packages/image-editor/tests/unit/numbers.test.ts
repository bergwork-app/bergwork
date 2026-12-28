import { expect, it } from 'vitest';
import { faceLabel } from '../../src/app/text/controls';
import { formatted } from '../../src/ui/ContextBar';
import { decimal, parseDecimal } from '../../src/ui/numbers';

it('writes decimals in the editor language and reads either separator', () => {
  expect([formatted(456.5, 'de'), formatted(456.5, 'en'), formatted(91.001, 'de'), decimal(-106.7, 'de')]).toEqual(['456,50', '456.50', '91', '-106,7']);
  expect(['91,19', '91.19', ' -3 ', '', '-', '1,2,3'].map(parseDecimal)).toEqual([91.19, 91.19, -3, null, null, null]);
});

it('names the standard font styles in German and leaves a font its own names', () => {
  expect(['Bold', 'Bold Italic', 'Italic', 'Regular', 'SemiBold', 'Black', 'Condensed Bold', 'Book', 'Light Oblique'].map((style) => faceLabel(style, 'de')))
    .toEqual(['Fett', 'Fett kursiv', 'Kursiv', 'Normal', 'Halbfett', 'Ultrafett', 'Condensed Bold', 'Book', 'Light Oblique']);
  expect(faceLabel('Bold Italic', 'en')).toBe('Bold Italic');
});
