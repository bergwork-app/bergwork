// Testzugang über die App (#254): Prüfungen (tests/*.spec.ts, Büro-Tag) holen Module über die App selbst statt über
// Quelldateien des Entwicklungsservers (`import("/projects/src/store/store.ts")`). So laufen sie auch gegen den
// gebauten Stand (`vite preview`) – genau die Bündelung, die vorher keine Prüfung sah – und treffen immer dieselbe
// Modul-Instanz wie die App. Eingehängt nur unter Testautomatisierung (`navigator.webdriver`, main.tsx).
//
// Neue Module für Prüfungen hier eintragen (feste Pfade: der Bündler muss sie kennen).

// i18n-ignore-start (Modulpfade, kein Text)
const MODULES = {
  "store/store": () => import("../store/store"),
  "store/lesestand": () => import("../store/lesestand"),
  "store/projektvorschau": () => import("../store/projektvorschau"),
  "store/laden": () => import("../store/laden"),
  "store/projectPick": () => import("../store/projectPick"),
  "store/ui": () => import("../store/ui"),
  "graph/boot": () => import("../graph/boot"),
  "graph/ablage": () => import("../graph/ablage"),
  "domain/einrichtung": () => import("../domain/einrichtung"),
  "domain/selectors": () => import("../domain/selectors"),
  // Kennungswechsel einer Unterhaltung wie im Abgleich (#421)
  "domain/kennung-umzug": () => import("../domain/kennung-umzug"),
  "domain/billing": () => import("../domain/billing"),
  "domain/time": () => import("../domain/time"),
  "platform/transfers": () => import("../platform/transfers"),
  "platform/activity": () => import("../platform/activity"),
  platform: () => import("../platform"),
  "domain/tasks": () => import("../domain/tasks"),
  "domain/workspace": () => import("../domain/workspace"),
  // Projekt ohne Mail anlegen (#411: „Ältere Mails laden“ bei leerer Projektliste)
  "domain/templates": () => import("../domain/templates"),
  "domain/onboarding": () => import("../domain/onboarding"),
  "ui/dnd": () => import("../ui/dnd"),
  "platform/applog": () => import("../platform/applog"),
  "features/files/copyPath": () => import("../features/files/copyPath"),
  // Überblick (#343): Anfragen bzw. Geräteberichte als Mock einspielen
  "graph/anfragen": () => import("../graph/anfragen"),
  // Projektordner fehlt (#353): Hinweis wie aus der Warteschlange
  "graph/auftrag-hinweis": () => import("../graph/auftrag-hinweis"),
  // OneDrive neu eingehängt (#355): Sync-Einträge neu lesen, Hauptablage selbst wählen
  "platform/filesync": () => import("../platform/filesync"),
  "platform/sync-scopes": () => import("../platform/sync-scopes"),
  // Überblick-Zahl (#359): Pausen des Abgleichs einspielen
  "features/m365/sammeln": () => import("../features/m365/sammeln"),
  // Update-Knopf (#363): Stand „geladen“ wie nach der Prüfung einspielen
  "platform/update-state": () => import("../platform/update-state"),
  // Suche von Hand während der stillen Prüfung (#364): stille Prüfung wie der Zeitgeber starten
  "platform/update": () => import("../platform/update"),
  // Punktwolke nur online (#366): Schwelle und Stückgröße, Platzhalter-Pfad wie vom Dateiabgleich
  "features/preview/punktwolke-holen": () => import("../features/preview/punktwolke-holen"),
  "platform/filesync-here": () => import("../platform/filesync-here"),
  // Automationen nach einem älteren Stand (#402): Zeitplan sofort prüfen statt auf den Zeitgeber zu warten
  "features/automations/engine": () => import("../features/automations/engine"),
} as const;
// i18n-ignore-end

export type TestModule = keyof typeof MODULES;

/** Modul der App für eine Prüfung; unbekannter Name: Fehler mit der Liste der bekannten */
export function load(name: string): Promise<unknown> {
  const get = MODULES[name as TestModule];
  if (!get) return Promise.reject(new Error(`Testmodul „${name}“ unbekannt (src/testing/module-loader.ts): ${Object.keys(MODULES).join(", ")}`)); // i18n-ignore (nur Prüfungen)
  return get();
}
