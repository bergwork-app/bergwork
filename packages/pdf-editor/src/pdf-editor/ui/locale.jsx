import React, { createContext, useContext, useMemo } from 'react';

/**
 * Number formatting for every field of the editor, set once at the editor's root (not per field). The editor is in
 * English, so numbers show a decimal point; fields still read a typed comma. A translation sets its separator here.
 */
const UiLocaleContext = createContext({ decimalSeparator: '.' });

export function UiLocale({ decimalSeparator = '.', children }) {
  const value = useMemo(() => ({ decimalSeparator: decimalSeparator === ',' ? ',' : '.' }), [decimalSeparator]);
  return <UiLocaleContext.Provider value={value}>{children}</UiLocaleContext.Provider>;
}

export function useUiLocale() {
  return useContext(UiLocaleContext);
}
