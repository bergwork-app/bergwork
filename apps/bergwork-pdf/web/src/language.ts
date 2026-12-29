// The app owns the preference. The separately bundled editor gets the resolved language.
import { useSyncExternalStore } from 'react';
// @ts-expect-error plain ES module
import { language } from '../../../../packages/web-kit/src/i18n.js';

type Choice = 'system' | 'de' | 'en';
const key = 'bergwork.pdf.language';
const listeners = new Set<() => void>();
function read(): Choice {
  try {
    const value = localStorage.getItem(key);
    if (value === 'de' || value === 'en') return value;
  } catch { /* the choice still works for this window */ }
  return 'system';
}
export let choice = read();
export let locale: 'de' | 'en';
function apply(next: Choice) {
  choice = next;
  locale = choice === 'system' ? language(navigator.languages?.[0] || navigator.language) : choice;
  document.documentElement.lang = locale;
  for (const listener of listeners) listener();
}
apply(choice);
window.addEventListener('languagechange', () => apply(choice));
window.addEventListener('storage', event => {
  if (event.key === key || event.key == null) apply(read());
});

export function chooseLanguage(next: Choice) {
  try { localStorage.setItem(key, next); } catch { /* session only */ }
  apply(next);
}
export function onLanguageChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useLanguage() {
  useSyncExternalStore(onLanguageChange, () => choice + locale);
  return locale;
}
