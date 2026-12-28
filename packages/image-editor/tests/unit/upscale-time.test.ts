import { expect, it } from 'vitest';
import { translator } from '../../src/ui/i18n';
import { upscaleEstimate } from '../../src/ui/upscaleEstimate';

it('estimates remaining time after two tiles, excluding startup and restarting after a provider change', () => {
  const eta = upscaleEstimate(translator('de'));
  expect(eta('loading-model', 1, 200)).toBe('');
  expect(eta('processing', 0.1, 100_000)).toBe('');
  expect(eta('processing', 0.2, 122_500)).toBe('noch etwa 3 Minuten');
  expect(eta('loading-model', 0, 123_000)).toBe('');
  expect(eta('processing', 0.3, 300_000)).toBe('');
  expect(eta('processing', 0.4, 310_000)).toBe('noch etwa 1 Minute');
  expect(eta('processing', 1, 370_000)).toBe('');
  expect(eta('assembling', 0, 380_000)).toBe('');
  const english = upscaleEstimate(translator('en'));
  expect(english('processing', 1 / 3, 0)).toBe('');
  expect(english('processing', 2 / 3, 7_000)).toBe('about 7 seconds left');
});
