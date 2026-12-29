import React, { createContext, useContext, useMemo } from 'react';

/**
 * Number formatting for every field of the editor, set once at the editor's root (not per field). The UI language
 * selects the displayed separator. Fields still accept both separators when typing.
 */
const UiLocaleContext = createContext({ decimalSeparator: '.' });

export function UiLocale({ decimalSeparator = '.', children }) {
  const value = useMemo(() => ({ decimalSeparator: decimalSeparator === ',' ? ',' : '.' }), [decimalSeparator]);
  return <UiLocaleContext.Provider value={value}>{children}</UiLocaleContext.Provider>;
}

export function useUiLocale() {
  return useContext(UiLocaleContext);
}
