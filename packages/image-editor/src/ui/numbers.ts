/** Decimal numbers in the editor's language: shown with its separator, typed with either. */
import { createContext, useContext } from 'react';
import type { Locale } from './i18n';

/** The language of the editor around a control; one page can hold editors in two languages. */
export const NumberLocale = createContext<Locale>('en');
export const useNumberLocale = (): Locale => useContext(NumberLocale);

/** A number already written with a decimal point ("91.20"), with the language's separator. */
export function decimal(text: string | number, locale: Locale): string {
  return locale === 'de' ? String(text).replace('.', ',') : String(text);
}

/** Null for an empty field or something that is no number. */
export function parseDecimal(text: string): number | null {
  const value = text.trim() === '' ? NaN : Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}
