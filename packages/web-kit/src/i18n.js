// One instance per surface. Only the host chooses a language; web pages supply <html lang>.
export function language(tag) {
  return /^de(?:-|$)/i.test(tag ?? '') ? 'de' : 'en';
}

export function createI18n(de, initial = globalThis.document?.documentElement?.lang) {
  let current = language(initial);
  const locale = () => current;
  const listeners = new Set();
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  function setLocale(tag) {
    const next = language(tag);
    if (current === next) return;
    current = next;
    for (const listener of listeners) listener();
  }

  const plurals = { en: new Intl.PluralRules('en'), de: new Intl.PluralRules('de') };
  const fmt = {
    number: (value, options) => Number(value).toLocaleString(current, options),
    date: (value, options) => new Intl.DateTimeFormat(current, options).format(value),
    list: (items, options) => new Intl.ListFormat(current, options).format(items),
    bytes(value) {
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      const i = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024))));
      const digits = i ? 1 : 0;
      return fmt.number(value / 1024 ** i, { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' ' + units[i];
    },
  };
  function t(key, vars) {
    const text = current === 'de' && Object.hasOwn(de, key) ? de[key] : key;
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(vars, name) ? String(vars[name]) : match);
  }
  t.plural = (one, other, n, vars) => t(plurals[current].select(n) === 'one' ? one : other, { ...vars, n: fmt.number(n) });
  return { t, fmt, locale, setLocale, subscribe };
}
