import { expect, it } from 'vitest';
import { formatted } from '../../src/ui/ContextBar';

it('shows decimal commas in German tool fields and no decimals on whole values', () => {
  expect(formatted(46.8, 'de')).toBe('46,80');
  expect(formatted(-2.75, 'de')).toBe('-2,75');
  expect(formatted(46.8, 'en')).toBe('46.80');
  expect(formatted(8000, 'de')).toBe('8000');
});
