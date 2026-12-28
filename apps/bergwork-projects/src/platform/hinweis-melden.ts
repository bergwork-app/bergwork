// Melden ohne die Oberfläche zu laden (Plattform, Abgleich, Start): Grund und wer es beheben kann aus dem Fehler, Text aus
// dem Katalog; mit `laut` zusätzlich als Toast mit den Auswegen (gezeigt von der App-Hülle, shell/ViewHints.tsx).
// Lädt keine Oberfläche und keine Startpfad-Module dynamisch nach (sonst zerfällt der Startpfad in mehr Dateien).

import { behoben, fehlerKurz, grundAusFehler, laut, melde, type Hinweis, type HinweisAktion, type HinweisBereich, type HinweisInit } from "./hinweise";
import type { FileRoot } from "../domain/types";
import { kurz } from "./applog";
import { t } from "../i18n";
import "../i18n/hinweise";
import "../i18n/laufwerke";

export type FehlerInit = Omit<HinweisInit, "warum" | "wer" | "detail" | "bereich"> & { bereich: HinweisBereich; warum?: string; wer?: HinweisInit["wer"]; laut?: boolean };

/** Unvorhergesehener Fehler als Hinweis; technische Einzelheiten nur ins Protokoll */
export function meldeFehler(error: unknown, init: FehlerInit): Hinweis {
  const g = grundAusFehler(error);
  const { laut, ...rest } = init;
  const h = melde({ ...rest, warum: rest.warum ?? t(`hw.warum.${g.grund}` as "hw.warum.unknown"), wer: rest.wer ?? g.wer, vonSelbst: rest.vonSelbst ?? g.vonSelbst, detail: fehlerKurz(error) });
  if (laut) zeige(h);
  return h;
}

/** Melden und als Toast zeigen */
export function meldeLaut(init: HinweisInit): Hinweis {
  const h = melde(init);
  zeige(h);
  return h;
}

/** Vorhandenen Hinweis als Toast zeigen */
export const zeige = (h: Hinweis) => laut(h);

/** Zustand auf dem Gerät nicht gespeichert (platform/persist.ts); „Erneut versuchen“ speichert den ganzen Stand */
export function meldeSpeichern(error: unknown, toast: boolean, retry: () => unknown) {
  meldeFehler(error, { key: "speichern", bereich: "speicher", was: t("hw.save.failed"), erneut: retry, aktionen: [{ id: "protokoll" }], laut: toast });
}

export const speichernBehoben = () => behoben("speichern");

export type StartTeil = "dateien" | "automationen" | "update" | "schnittstelle" | "entwuerfe" | "fenster" | "microsoft" | "downloads";

/**
 * Teil der App beim Start nicht angelaufen (platform/session.ts, main.tsx): früher nur Konsole – der Dateiabgleich oder
 * die Automationen standen still, ohne dass es jemand sah. „Erneut versuchen“ lädt die Oberfläche neu.
 */
export function meldeStart(teil: StartTeil, error: unknown) {
  // i18n-ignore (Konsole/Protokoll)
  console.error(`Start: ${teil}`, error);
  meldeFehler(error, { key: `start:${teil}`, bereich: "app", was: t("hw.start.failed", { teil: t(`hw.teil.${teil}` as "hw.teil.dateien") }), wer: "app", erneut: () => location.reload() });
}

/** Link bzw. Microsoft-Programm ließ sich nicht öffnen: Hinweis mit „Erneut versuchen“, Link in den Bericht */
export function meldeOeffnen(url: string, error: unknown, retry: () => unknown) {
  meldeFehler(error, { key: "oeffnen:link", bereich: "app", was: t("hw.open.failed"), erneut: retry, laut: true });
}

/**
 * Plattenvorgänge gescheitert (platform/filesync.ts): Grund statt roher Systemmeldung („os error 32“), Einzelheiten ins
 * Protokoll. Umbenennen/Verschieben/Löschen (`art`): Windows meldet „Zugriff verweigert“ (os error 5) auch, wenn
 * nur eine Datei im Ordner offen ist (Rückmeldung 25.11.: Plan offen, Ordner umbenennen → „kein Zugriff“) – dann „geöffnet“.
 * Seit #173 wiederholt Rust gesperrte Vorgänge einige Sekunden selbst und nennt das sperrende Programm (`lockedBy`,
 * Windows Restart Manager): „Nicht umbenannt – geöffnet in Adobe Acrobat“; „Erneut versuchen“ (`erneut`) versucht die
 * gescheiterten Vorgänge noch einmal.
 */
export function meldeDateivorgaenge(errors: string[], art?: "rename" | "move" | "trash", lock?: { locked?: boolean; lockedBy?: string[]; erneut?: () => unknown }) {
  const g0 = grundAusFehler(errors[0]);
  const g = art && (lock?.locked || (g0.grund === "denied" && /os error 5\b/i.test(errors[0] ?? ""))) ? { ...g0, grund: "inUse" as const, wer: "du" as const } : g0;
  const names = lock?.lockedBy?.filter(Boolean) ?? [];
  meldeLaut({
    key: `dateien:vorgang:${g.grund}`,
    bereich: "dateien",
    was: art && errors.length === 1 ? t(`hw.files.${art}NotDone` as "hw.files.renameNotDone") : t("hw.files.notDone", { count: errors.length }),
    warum: g.grund === "inUse" && names.length ? t("hw.warum.inUseBy", { app: names.slice(0, 2).join(", ") }) : t(`hw.warum.${g.grund}` as "hw.warum.unknown"),
    wer: g.wer,
    erneut: lock?.erneut,
    // i18n-ignore (Protokoll)
    detail: errors.slice(0, 5).join(" | "),
  });
}

/** „Erneut versuchen“ hat alle gescheiterten Plattenvorgänge erledigt */
export const dateivorgaengeBehoben = () => behoben("dateien:vorgang:*");

/**
 * Ordner einer Ablage auf der Platte nicht da (umbenannt, verschoben, Laufwerk/NAS nicht verbunden): früher nur
 * Konsole, der Dateien-Reiter blieb leer. „Erneut versuchen“ liest neu ein; die persönliche Ablage führt zu den
 * Einstellungen. Die Unternehmensablage (Sync der Hauptablage) meldet die Einrichtung selbst.
 */
export function meldeOrdnerFehlt(root: Pick<FileRoot, "id" | "kind" | "label">, retry: () => unknown, warum?: string) {
  // zuerst in die Ansicht „Ablagen“ auf genau diese Ablage (#335): dort Ordner zuordnen, online lesen, neu einlesen
  const aktionen: HinweisAktion[] = [ablagenAusweg(root.id), ...(root.kind === "personal" ? [{ id: "personalSetup" as const, arg: "onedrive" }] : [])];
  // Protokoll ohne den Namen der Ablage (nur Kurz-ID)
  melde({ key: `ordner:${root.id}`, bereich: "dateien", was: t("hw.folder.missing", { name: root.label }), protokoll: t("hw.folder.missing", { name: kurz(root.id) }), warum: warum ?? t("hw.warum.notFound"), wer: "du", erneut: retry, aktionen });
}

/** „Teil der App nicht gestartet: Dateiabgleich“ – nur, wenn die Ablagen nicht angemeldet werden konnten (#235) */
export const dateiabgleichText = () => t("hw.start.failed", { teil: t("hw.teil.dateien") });

/** Fehler in einem Auftrag des laufenden Dateiabgleichs (Einlesen, Übernehmen …): der Abgleich läuft weiter */
export const dateiabgleichFehlerText = () => t("hw.files.syncError");

/** Hintergrundbetrieb bzw. Autostart ließ sich nicht einrichten (features/automations/engine.ts) */
export function meldeHintergrund(error: unknown, retry: () => unknown) {
  // i18n-ignore (Schwere, kein Text)
  meldeFehler(error, { key: "automation:hintergrund", bereich: "automation", was: t("hw.bg.failed"), erneut: retry, schwere: "warnung" });
}

/** Grund eines Fehlers in Alltagssprache; Unbekanntes bleibt, wenn es kurz und lesbar ist */
export function grundText(error: unknown): string {
  const g = grundAusFehler(error);
  if (g.grund !== "unknown") return t(`hw.warum.${g.grund}` as "hw.warum.unknown");
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return raw && raw.length <= 120 && !/Error|\/|\{|\bat\s/.test(raw) ? raw : t("hw.warum.unknown");
}

/** Grund, wenn der Ordner nicht gelöscht ist (#398) */
export const grundFehlt = (grund?: "laufwerk" | "zugriff"): string | undefined => (grund ? t(grund === "laufwerk" ? "drives.notConnected" : "hw.warum.denied") : undefined);

export const ordnerBehoben = (rootId: string) => behoben(`ordner:${rootId}`);

/** Ausweg „In Ablagen zeigen“ auf eine Ablage (`main` = Hauptablage); für Hinweise zu Ablage-Ordnern (#335, #334) */
export const ablagenAusweg = (ablageId: string): HinweisAktion => ({ id: "ablagen", arg: ablageId });

/** Downloads-Ordner nicht erkannt (platform/downloads-folder.ts): „Ordner wählen“ bzw. erneut erkennen */
export function meldeDownloads(error: unknown, retry: () => unknown, choose: () => unknown) {
  // i18n-ignore (Schwere „warnung“, kein Text)
  meldeFehler(error ?? new Error("not found"), { key: "downloads", bereich: "dateien", was: t("hw.downloads.missing"), erneut: retry, aktionen: [{ label: t("hw.aus.ordnerWaehlen"), run: choose }], schwere: "warnung" });
}

/** Eigenes Fenster ließ sich nicht öffnen (platform/fenster.ts); es geht im Hauptfenster weiter */
export function meldeFenster(error: unknown, retry: () => unknown) {
  meldeFehler(error, { key: "fenster", bereich: "app", was: t("hw.fenster.failed"), erneut: retry, laut: true });
}

/** Ziehen nach Windows (Explorer, Desktop, Outlook) gescheitert (features/files/dragOut.ts) */
export function meldeHinausziehen(error: unknown) {
  // Datei nicht auf dem PC und nicht ladbar („not-loaded“, features/files/dragOut.ts) bzw. Windows fand keinen der
  // Pfade („no files“, src-tauri/src/dragout.rs): bis 0.1.94 „unerwarteter Fehler“ (Rückmeldung 21.12.2026)
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const fehlt = text === "not-loaded" || text === "no files";
  const offline = fehlt && typeof navigator !== "undefined" && navigator.onLine === false;
  meldeFehler(error, { key: "hinausziehen", bereich: "dateien", was: t("hw.dragOut.failed"), laut: true, ...(fehlt ? { warum: t(offline ? "hw.warum.offline" : "hw.dragOut.notOnPc"), wer: "du" as const } : {}) });
}

/** Gespeicherter Stand bzw. Journal beim Start nicht lesbar (platform/index.ts) */
export function meldeStandNichtLesbar(error: unknown) {
  meldeFehler(error, { key: "speicher:start", bereich: "speicher", was: t("hw.state.unreadable"), wer: "app", aktionen: [{ id: "protokoll" }], laut: true });
}
