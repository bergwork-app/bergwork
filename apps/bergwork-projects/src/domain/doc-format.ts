// Geteilte Bergwork-Dateien und App-Fassungen im Team (Rückmeldung 23.11.2026: was gilt, wenn Teammitglieder
// verschiedene Stände haben; interne Notiz team-staende).
//
// Üblicher Weg (Office-Kompatibilitätsmodus, Delta-Lake `minReaderVersion`/`minWriterVersion`, Teams-Mindestversion):
// - `format`: Bauart der Datei. Ist sie höher, als diese App kennt, versteht sie den Inhalt nicht sicher → nicht
//   übernehmen und nie schreiben.
// - `minApp`: älteste App-Fassung, die die Datei schreiben darf. Lesen geht weiter, Schreiben nicht.
// Beides setzt erst eine spätere Fassung (0.1.20 schreibt keins von beiden höher als 0.1.19 es kennt: 0.1.19 würde
// unbekannte oberste Schlüssel beim nächsten Schreiben verlieren).
// Beim Schreiben liest jede Fassung die Datei vorher und führt je Eintrag zusammen: unbekannte Felder bleiben
// (graph/exec.ts `writeDoc`).

/** Höchste Bauart je Datei, die diese App liest und schreibt */
export const DOC_FORMATS = {
  "projekt.json": 1,
  "einrichtung.json": 1,
  "einstellungen.json": 2,
  "zeiten.json": 1,
  "termine.json": 1,
  "mails.json": 1,
  "projekt-team.json": 1,
  "index.json": 1,
  "wegweiser.json": 1,
  "ansichten.json": 1,
  "chat.json": 1,
  "ablagen.json": 1,
} as const;

export type DocFile = keyof typeof DOC_FORMATS;

let appVersion = "";

/** Fassung dieser App (Tauri `app_info`); leer = Entwicklung/Vorschau, dann gilt nur `format` */
export function setAppVersion(v: string | undefined) {
  appVersion = v ?? "";
}

/** Desktop: `platform/tauri.ts` legt die Fassung global ab (ohne diesen Baustein in den Startpfad zu ziehen) */
export const currentAppVersion = () => appVersion || (globalThis as { __bergworkAppVersion?: string }).__bergworkAppVersion || "";

/** „0.1.20“ gegen „0.1.9“ numerisch; Zusätze nach „-“ zählen nicht */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split("-")[0]!.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Dateiname aus einem Graph-Pfad (`…:/.bergwork/projekt.json`, `…/einstellungen.json`) */
export function docFileOf(path: string): DocFile | undefined {
  const name = path.replace(/:\/content$/, "").split(/[/:]/).filter(Boolean).at(-1) ?? "";
  return name in DOC_FORMATS ? (name as DocFile) : undefined;
}

export interface NewerDoc {
  file: DocFile;
  /** Datei braucht diese App-Fassung (bzw. eine neuere Bauart, dann fehlt sie) */
  minApp?: string;
  /** Bauart höher als bekannt: Inhalt nicht übernehmen */
  unreadable?: true;
}

/**
 * Datei von einer neueren App-Fassung, die diese nicht schreiben darf? `null` = alles gut (auch bei kaputtem oder
 * fehlendem Inhalt – darüber entscheiden die Leser selbst).
 */
export function newerDoc(doc: unknown, file: DocFile | undefined): NewerDoc | null {
  if (!file || !doc || typeof doc !== "object") return null;
  const d = doc as { format?: unknown; minApp?: unknown };
  const minApp = typeof d.minApp === "string" && d.minApp ? d.minApp : undefined;
  if (typeof d.format === "number" && d.format > DOC_FORMATS[file]) return { file, unreadable: true, ...(minApp ? { minApp } : {}) };
  const own = currentAppVersion();
  if (minApp && own && compareVersions(minApp, own) > 0) return { file, minApp };
  return null;
}
