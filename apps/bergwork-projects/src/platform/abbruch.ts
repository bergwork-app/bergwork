// Abbruch einer Nutzeraktion protokollieren (platform/teamlog.ts `abbruch`), aus der Oberfläche heraus. Lädt das
// Team-Protokoll erst, wenn wirklich etwas abgebrochen wird: die Aufrufer liegen teils im Startpfad
// (scripts/bundle-budget.mjs, höchstens 16 Startdateien).

type Opts = { ids?: Record<string, string | null | undefined>; meldung?: boolean; detail?: string };

export function logAbbruch(aktion: string, grund: string, opts: Opts = {}): void {
  // still: Protokoll darf nie stören
  void import("./teamlog").then(({ abbruch }) => abbruch(aktion, grund, opts)).catch(() => undefined);
}
