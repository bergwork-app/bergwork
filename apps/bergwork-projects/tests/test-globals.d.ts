// Testzugang über die App (#254, src/testing/module-loader.ts): Module der laufenden App, im Entwicklungsserver wie im
// gebauten Stand. Nur unter Testautomatisierung eingehängt (main.tsx, `navigator.webdriver`).
declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Module verschiedener Form, je Prüfung genutzt
    __bergworkMod(name: string): Promise<any>;
  }
}
export {};
