// Was berg:work gerade im Hintergrund macht (Rückmeldung 23.11.2026: immer zeigen, was im Hintergrund läuft). Ein Register für alle Arbeiten: Abgleich, Projekte einlesen, Warteschlange, Update,
// Inhaltssuche … Jede meldet sich an (`startActivity`/`runActivity`), meldet Fortschritt und meldet sich ab – auch bei
// Fehler und Ausnahme. Angezeigt wird es im selben Symbol wie die Übertragungen (shell/Transfers.tsx), Automationen
// bleiben im ⚡ (store/automation-activity.ts). Klein und ohne Abhängigkeiten außer dem Protokoll: liegt im Startpfad.

import { useSyncExternalStore } from "react";
import { appLog, recentLog } from "./applog";
import { noteAlive, onWake } from "./wake";
import { meldeGroesse } from "./groessen";
import type { StorageLocation } from "../domain/types";

export type ActivityKind = "sync" | "projects" | "queue" | "update" | "fulltext" | "index" | "links" | "setup";

export interface Activity {
  /** ein Lauf (eindeutig) */
  id: string;
  /** dieselbe Arbeit über mehrere Läufe (z. B. „projects:main“): ein neuer Lauf löst den Fehler des alten ab */
  key: string;
  kind: ActivityKind;
  /** Bereich/Ort, z. B. der Name der Hauptablage */
  scope?: string;
  /** erledigt / gesamt; ohne `total` unbestimmt */
  done?: number;
  total?: number;
  /** `done`/`total` sind Bytes (Anzeige als Größe) */
  bytes?: boolean;
  /** wartet bewusst (keine Verbindung, Akku …): kein Hängen */
  waiting?: string;
  /** seit wann es wartet */
  waitingAt?: number;
  /** was gerade läuft („Kanal prüfen“) und woran (Projekt, Datei): Details beim Aufklappen (shell/ActivityDetails.tsx) */
  step?: string;
  item?: string;
  /** letzter Hinweis der Arbeit selbst (z. B. Fehler eines Versuchs, der wiederholt wird) */
  note?: string;
  state: "running" | "done" | "error" | "cancelled";
  startedAt: number;
  /** letzter Fortschritt (hängt es?) */
  progressAt: number;
  endedAt?: number;
  error?: string;
  /** nach so vielen ms ohne Fortschritt gilt der Lauf als hängend */
  stallMs: number;
  /** Protokollbereich, aus dem der Grund beim Hängen kommt */
  logArea?: string;
  /** schon einmal angezeigt (lief länger als `showAfter`) – nur solche bleiben nach dem Ende in der Liste */
  shown?: boolean;
  showAfter: number;
  canRetry?: boolean;
  canCancel?: boolean;
}

export interface ActivityInit {
  key: string;
  kind: ActivityKind;
  scope?: string;
  total?: number;
  bytes?: boolean;
  /** erst nach so vielen ms sichtbar (kurze Läufe blinken nicht auf), Standard 1,5 s */
  showAfter?: number;
  /** Standard 2 min */
  stallMs?: number;
  logArea?: string;
  retry?: () => void;
  cancel?: () => void;
}

export interface ActivityHandle {
  readonly id: string;
  progress(done?: number, total?: number): void;
  /** wartet bewusst (Grund) bzw. `undefined` = läuft wieder */
  wait(reason: string | undefined): void;
  /** Hinweis am Eintrag (letzter Fehlversuch …), `undefined` = keiner */
  note(text: string | undefined): void;
  /** Schritt und Projekt/Datei (nur beim Aufklappen zu sehen; gedrosselt wie der Fortschritt) */
  step(text: string | undefined, item?: string): void;
  done(): void;
  fail(error: unknown): void;
  cancelled(): void;
}

const SHOW_AFTER = 1500;
const STALL_MS = 120_000;
const KEEP = 20;
const EMIT_MS = 250;
const WATCH_MS = 5000;
const OPEN_KEY = "bw.activity.open";

let list: Activity[] = [];
const listeners = new Set<() => void>();
const actions = new Map<string, { retry?: () => void; cancel?: () => void }>();
let emitTimer: ReturnType<typeof setTimeout> | undefined;
let watchTimer: ReturnType<typeof setInterval> | undefined;
const stalledLogged = new Set<string>();
let seq = 0;
// Größen im Protokoll (platform/groessen.ts, #331)
meldeGroesse("aktivitaet.liste", () => list.length);
meldeGroesse("aktivitaet.aktionen", () => actions.size);
meldeGroesse("hinweise", () => hwList.length);

function emitNow() {
  clearTimeout(emitTimer);
  emitTimer = undefined;
  list = [...list];
  for (const l of [...listeners]) l();
}
const emitSoon = () => void (emitTimer ??= setTimeout(emitNow, EMIT_MS));

function patch(id: string, change: Partial<Activity>, now = false) {
  const i = list.findIndex((a) => a.id === id);
  if (i < 0) return;
  list[i] = { ...list[i]!, ...change };
  if (now) emitNow();
  else emitSoon();
}

/** Ort für die Anzeige (`scope`): letzter Ordner des Pfads bzw. Bibliothek */
export const storageShort = (loc: StorageLocation) => loc.path.split("/").filter(Boolean).pop() || loc.library || loc.site || loc.url;

/** Text eines Fehlers (ohne Stapel) */
export function activityReason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
  return (text ?? "").replace(/^Error:\s*/, "").split("\n")[0]!.slice(0, 300) || "?";
}

/** Laufende Arbeiten merken (nach Neustart: was wurde unterbrochen?) – nur bei Start/Ende, nie je Fortschritt */
function remember() {
  try {
    const open = list.filter((a) => a.state === "running" && a.kind !== "sync").map((a) => ({ key: a.key, kind: a.kind, scope: a.scope, startedAt: a.startedAt }));
    if (open.length) localStorage.setItem(OPEN_KEY, JSON.stringify(open));
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    /* ohne Speicher: nur kein Hinweis nach Neustart */
  }
}

function trim() {
  // schnelle Läufe ohne Fehler, die nie zu sehen waren, nicht aufheben
  list = list.filter((a) => a.state === "running" || a.state === "error" || a.shown);
  const finished = list.filter((a) => a.state !== "running");
  if (finished.length <= KEEP) return tidyActions();
  const drop = new Set(finished.slice(KEEP).map((a) => a.id));
  list = list.filter((a) => !drop.has(a.id));
  tidyActions();
}

/**
 * Rückrufe („Erneut versuchen“, „Abbrechen“) nur für Einträge, die noch in der Liste stehen (#331): Fehlschläge blieben
 * hier für immer, auch nachdem `trim` sie aus der Liste genommen hatte – mit allem, was ihr Rückruf festhält.
 */
function tidyActions() {
  if (!actions.size) return;
  const ids = new Set(list.map((a) => a.id));
  for (const id of [...actions.keys()]) if (!ids.has(id)) actions.delete(id);
}

const isStalled = (a: Activity, now: number) => a.state === "running" && !a.waiting && now - a.progressAt > a.stallMs;

/** Letzte Warnung/Fehlerzeile eines Protokollbereichs (Grund beim Hängen) */
export function lastLogReason(area: string | undefined): string | undefined {
  if (!area) return undefined;
  const lines = recentLog();
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (/ (warn|error) /.test(line) && line.includes(`[${area}]`)) return line.replace(/^\+-?[\d.]+s (warn|error) \[[^\]]+\] /, "").split("\n")[0]!.slice(0, 200);
  }
  return undefined;
}

/**
 * Aufgewacht (#268): Laufendes setzt neu an (graph/http.ts, platform/update.ts) – die Schlafzeit ist kein Hängen. Im Büro
 * stand nach dem Aufwachen „sync ohne Fortschritt seit 16618 s“, obwohl der Rechner geschlafen hatte.
 */
let wakeHooked = false;
function hookWake() {
  if (wakeHooked) return;
  wakeHooked = true;
  onWake(() => {
    const now = Date.now();
    for (const a of list) if (a.state === "running") patch(a.id, { progressAt: now });
    stalledLogged.clear();
  });
}

/** Wächter: solange etwas läuft, alle 5 s nachsehen, ob es sichtbar werden muss oder hängt */
function watch() {
  hookWake();
  if (watchTimer) return;
  watchTimer = setInterval(() => {
    // erst aufs Aufwachen prüfen: sonst zählte die Schlafzeit als „ohne Fortschritt“
    noteAlive();
    const now = Date.now();
    let changed = false;
    for (const a of [...list]) {
      if (a.state !== "running") continue;
      if (!a.shown && now - a.startedAt >= a.showAfter) {
        patch(a.id, { shown: true });
        changed = true;
      }
      if (isStalled(a, now) && !stalledLogged.has(a.id)) {
        stalledLogged.add(a.id);
        changed = true;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "aktivitaet", `${a.key} ohne Fortschritt seit ${Math.round((now - a.progressAt) / 1000)} s${a.total ? ` (${a.done ?? 0}/${a.total})` : ""}${lastLogReason(a.logArea) ? ` – zuletzt: ${lastLogReason(a.logArea)}` : ""}`);
      }
    }
    if (changed) emitNow();
    if (!list.some((a) => a.state === "running")) {
      clearInterval(watchTimer);
      watchTimer = undefined;
    }
  }, WATCH_MS);
}

/** Neue Arbeit anmelden. Ein noch laufender Lauf derselben Arbeit (`key`) wird übernommen statt verdoppelt. */
export function startActivity(init: ActivityInit): ActivityHandle {
  const now = Date.now();
  const running = list.find((a) => a.key === init.key && a.state === "running");
  let id: string;
  if (running) {
    id = running.id;
    patch(id, { total: init.total ?? running.total, scope: init.scope ?? running.scope });
  } else {
    seq += 1;
    id = `ac${now.toString(36)}${seq}`;
    const a: Activity = {
      id,
      key: init.key,
      kind: init.kind,
      scope: init.scope,
      total: init.total && init.total > 0 ? init.total : undefined,
      ...(init.bytes ? { bytes: true } : {}),
      state: "running",
      startedAt: now,
      progressAt: now,
      stallMs: init.stallMs ?? STALL_MS,
      logArea: init.logArea,
      showAfter: init.showAfter ?? SHOW_AFTER,
      shown: (init.showAfter ?? SHOW_AFTER) <= 0 || undefined,
      canRetry: !!init.retry || undefined,
      canCancel: !!init.cancel || undefined,
    };
    // Fehler früherer Läufe derselben Arbeit bleiben in der Liste, zählen aber nicht mehr als offen; erfolgreich
    // beendete ersetzt der neue Lauf (sonst stünde je längerem Abgleich eine weitere Zeile „Fertig“ da)
    list = [a, ...list.filter((x) => x.key !== init.key || x.state === "error")];
    trim();
    remember();
    emitNow();
    // nach `showAfter` sichtbar machen, ohne je Fortschritt neu zu zeichnen
    if (!a.shown) setTimeout(() => {
      const cur = list.find((x) => x.id === id);
      if (cur?.state === "running" && !cur.shown) patch(id, { shown: true }, true);
    }, a.showAfter);
    watch();
  }
  actions.set(id, { retry: init.retry, cancel: init.cancel });
  let finished = false;
  const end = (state: Activity["state"], error?: string) => {
    if (finished) return;
    finished = true;
    const cur = list.find((a) => a.id === id);
    if (!cur) return;
    const took = Date.now() - cur.startedAt;
    // ein gelungener Lauf nach einem Fehler bleibt sichtbar: er löst den Fehler ab (openErrors), nichts verschwindet still
    const shown = cur.shown || took >= cur.showAfter || (state === "done" && list.some((a) => a.key === cur.key && a.state === "error"));
    patch(id, { state, endedAt: Date.now(), ...(error ? { error } : {}), ...(shown ? { shown: true } : {}), ...(state === "done" && cur.total ? { done: cur.total } : {}) });
    if (state !== "error") actions.delete(id);
    else actions.set(id, { retry: actions.get(id)?.retry });
    stalledLogged.delete(id);
    trim();
    remember();
    emitNow();
    // ins Protokoll: Fehler und Abbruch immer, sonst nur, was lange genug lief, um sichtbar zu sein
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (state === "error") appLog("warn", "aktivitaet", `${cur.key} fehlgeschlagen nach ${took} ms: ${error}`);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    else if (state === "cancelled") appLog("info", "aktivitaet", `${cur.key} abgebrochen nach ${took} ms`);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    else if (shown) appLog("info", "aktivitaet", `${cur.key} fertig in ${took} ms${cur.total ? ` (${cur.total})` : ""}`);
  };
  return {
    id,
    progress(done, total) {
      if (finished) return;
      // sofort melden, sobald die Gesamtzahl bekannt ist (aus „unbestimmt“ wird „n von m“), sonst gedrosselt
      const first = !!total && total > 0 && !list.find((a) => a.id === id)?.total;
      patch(id, { progressAt: Date.now(), ...(done !== undefined ? { done: Math.max(0, done) } : {}), ...(total && total > 0 ? { total } : {}) }, first);
    },
    wait(reason) {
      if (finished || list.find((a) => a.id === id)?.waiting === reason) return;
      patch(id, { waiting: reason, waitingAt: reason ? Date.now() : undefined, progressAt: Date.now() }, true);
    },
    note(text) {
      if (finished || list.find((a) => a.id === id)?.note === text) return;
      patch(id, { note: text });
    },
    step(text, item) {
      const cur = list.find((a) => a.id === id);
      if (finished || (cur?.step === text && cur?.item === item)) return;
      patch(id, { step: text, item, progressAt: Date.now() });
    },
    done: () => end("done"),
    fail: (error) => end("error", activityReason(error)),
    cancelled: () => end("cancelled"),
  };
}

/** `run` als Arbeit: meldet sich in jedem Fall ab (Fehler werden weitergeworfen) */
export async function runActivity<T>(init: ActivityInit, run: (h: ActivityHandle) => Promise<T>): Promise<T> {
  const h = startActivity(init);
  try {
    const value = await run(h);
    h.done();
    return value;
  } catch (error) {
    h.fail(error);
    throw error;
  }
}

export const getActivities = () => list;

/** Fortschritt einer laufenden Arbeit über ihren Schlüssel melden (wer den Lauf nicht selbst hält, z. B. graph/progress) */
export function touchActivity(key: string) {
  const cur = list.find((a) => a.key === key && a.state === "running");
  if (cur) patch(cur.id, { progressAt: Date.now() });
}

/** Erneut versuchen (nur wo die Arbeit es anbietet) */
export function retryActivity(id: string) {
  const retry = actions.get(id)?.retry;
  if (!retry) return;
  dismissActivity(id);
  retry();
}

/** Abbrechen (nur wo die Arbeit es sicher anbietet) */
export function cancelActivity(id: string) {
  actions.get(id)?.cancel?.();
}

/** Beendeten Eintrag aus der Liste nehmen */
export function dismissActivity(id: string) {
  list = list.filter((a) => a.id !== id || a.state === "running");
  actions.delete(id);
  emitNow();
}

export function clearFinishedActivities() {
  for (const a of list) if (a.state !== "running") actions.delete(a.id);
  list = list.filter((a) => a.state === "running");
  emitNow();
}

/** Offener Fehler: der letzte Lauf einer Arbeit ist fehlgeschlagen (ein späterer erfolgreicher Lauf löst ihn ab) */
export function openErrors(all: Activity[]): Activity[] {
  const latest = new Map<string, Activity>();
  for (const a of all) if (!latest.has(a.key)) latest.set(a.key, a);
  return [...latest.values()].filter((a) => a.state === "error");
}

/** Was das Symbol zeigt: Laufendes (nach `showAfter` bzw. hängend) und offene Fehler */
export function visibleActivities(all: Activity[], now = Date.now()): Activity[] {
  const errors = new Set(openErrors(all).map((a) => a.id));
  return all.filter((a) => (a.state === "running" && (a.shown || isStalled(a, now))) || errors.has(a.id));
}

export const stalled = isStalled;

/** Anteil 0…1, `null` = unbekannt */
export function activityFraction(a: Pick<Activity, "done" | "total" | "state">): number | null {
  if (a.state === "done") return 1;
  if (!a.total) return null;
  return Math.min(1, Math.max(0, (a.done ?? 0) / a.total));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Änderungen beobachten (Tests, Diagnose) */
export const onActivities = subscribe;

export function useActivities(): Activity[] {
  return useSyncExternalStore(subscribe, getActivities, getActivities);
}

/** Läuft gerade eine Arbeit dieser Art (Hinweis am Ort, z. B. „Projekte werden eingelesen …“)? */
export function useActivityRunning(kind: ActivityKind): boolean {
  const pick = () => list.some((a) => a.kind === kind && a.state === "running");
  return useSyncExternalStore(subscribe, pick, pick);
}

/** Gibt es etwas zu zeigen (Symbol in der Titelleiste)? Nur ein Wahrheitswert: kein Neuzeichnen je Fortschritt */
export function useActivityWanted(): boolean {
  const pick = () => visibleActivities(list).length > 0;
  return useSyncExternalStore(subscribe, pick, pick);
}

/** Beim letzten Beenden noch offen (einmal beim Start gelesen, dann vergessen) */
export function interruptedLastTime(): { key: string; kind: ActivityKind; scope?: string; startedAt: number }[] {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    localStorage.removeItem(OPEN_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** Nur für Tests */
export function resetActivities() {
  clearTimeout(emitTimer);
  emitTimer = undefined;
  clearInterval(watchTimer);
  watchTimer = undefined;
  list = [];
  actions.clear();
  stalledLogged.clear();
  seq = 0;
  wakeHooked = false;
}

// ================================================================ Hinweise (platform/hinweise.ts)
// Der gemeinsame Hinweis-Typ liegt hier im selben Modul wie die Aktivitäten: beide stehen im Startpfad und werden in
// der Aktivitätsanzeige gezeigt; ein eigenes Modul wäre eine weitere Datei im Startpfad (scripts/bundle-budget.mjs).
// Eingebunden wird er über platform/hinweise.ts.

/** Wer es beheben kann */
export type HinweisWer = "du" | "verwalter" | "it" | "teambesitzer" | "kollege" | "microsoft" | "app";

/** Wo es klemmt (Bericht, Protokoll, Gruppierung) */
export type HinweisBereich = "mail" | "kalender" | "aufgaben" | "chat" | "dateien" | "notizen" | "kontakte" | "abgleich" | "speicher" | "anmeldung" | "update" | "automation" | "ki" | "einrichtung" | "app";

/** Art des betroffenen Elements: bestimmt den Ausweg „In Microsoft öffnen“ (Outlook, Planner, Teams …) */
export type ZielArt = "mail" | "termin" | "aufgabe" | "todo" | "chat" | "kanal" | "datei" | "ordner" | "notiz" | "kontakt" | "projekt";

export interface HinweisZiel {
  art: ZielArt;
  /** Name für Bericht und Protokoll (nie Inhalte) */
  name?: string;
  /** Adresse des Elements in Microsoft 365 (webLink); ohne sie öffnet der Ausweg die App im Web */
  webUrl?: string;
  /** lokaler Pfad (Explorer) */
  pfad?: string;
}

/**
 * Standard-Auswege (ohne Funktion beschreibbar, z. B. von graph/ oder einem anderen Fenster aus); ui/Hinweis.tsx führt
 * sie aus. Eigene Auswege bringen `run` mit.
 */
export type StandardAusweg = "anmelden" | "zugriff" | "firmenteam" | "ablage" | "update" | "protokoll" | "neuLaden" | "teams" | "personalSetup" | "ablagen";

export interface HinweisAktion {
  /** Standard-Ausweg oder eigener (dann mit `label` und `run`) */
  id?: StandardAusweg;
  /** erst fragen (Titel der Rückfrage), z. B. vor „Änderung verwerfen“ */
  frage?: string;
  /** zum Standard-Ausweg: Abschnitt („personalSetup“: z. B. „onedrive“; „ablagen“: Ablage, auf die die Ansicht springt) */
  arg?: string;
  label?: string;
  /** Tooltip am Knopf, z. B. wer die Nachricht bekommt (Außenwirkung, domain/aussen.ts) */
  tip?: string;
  run?: () => unknown;
}

export interface HinweisInit {
  /** gleiche Sache = gleicher Schlüssel: ein neuer Hinweis ersetzt den alten und zählt mit (`anzahl`) */
  key: string;
  bereich: HinweisBereich;
  /** was nicht ging, kurz („Aufgabe nicht in Planner gespeichert“) */
  was: string;
  /** warum, kurz („kein Zugriff“); ohne: unbekannt */
  warum?: string;
  wer?: HinweisWer;
  ziel?: HinweisZiel;
  /** „Erneut versuchen“ */
  erneut?: () => unknown;
  /** besondere Auswege dieses Falls (vor den allgemeinen) */
  aktionen?: HinweisAktion[];
  /** technische Einzelheiten: nur Protokoll und Bericht */
  detail?: string;
  /**
   * Text fürs Protokoll statt `was`, wenn `was` Namen nennt (Projekt, Ordner): mit Kurz-ID (`kurz`), das Protokoll geht
   * per ZIP raus (Rückmeldung 26.11.2026). Die Oberfläche zeigt weiter `was`.
   */
  protokoll?: string;
  /** Text fürs Protokoll statt `warum`, wenn `warum` Namen nennt (wie `protokoll`) */
  protokollWarum?: string;
  /** wird von selbst weiter versucht (Hinweis verschwindet mit `behoben`) */
  vonSelbst?: boolean;
  /** Standard „fehler“; „warnung“ = läuft eingeschränkt weiter */
  schwere?: "fehler" | "warnung";
  /** betroffene Einträge (lokale IDs): Marke direkt an der Aufgabe, Mail, am Termin (ui/Hinweis.tsx EintragHinweis) */
  refs?: string[];
  /**
   * Lage hinter dem Hinweis (#368): vom Nutzer ausgeblendet, bleibt er aus, solange Schlüssel und Lage gleich sind – auch
   * wenn er mit anderem Text erneut gemeldet wird. Neue Lage bzw. `behoben` dazwischen: er darf wiederkommen. Ohne
   * Lage kommt ein ausgeblendeter Hinweis mit der nächsten Meldung wieder.
   */
  lage?: string;
}

export interface Hinweis extends HinweisInit {
  id: string;
  /** erstes Auftreten */
  seit: number;
  /** letztes Auftreten */
  at: number;
  anzahl: number;
}

const HW_MAX = 30;
/** Protokoll: erstes Auftreten und dann jedes zehnte (wiederkehrende Fehler fluten es nicht) */
const HW_LOG_EVERY = 10;

let hwList: Hinweis[] = [];
/** ausgeblendet: Schlüssel → Lage (#368) */
const hwAus = new Map<string, string>();
const hwListeners = new Set<() => void>();
let hwSeq = 0;

function hwEmit() {
  hwList = [...hwList];
  for (const l of [...hwListeners]) l();
}

/** Hinweis melden (bzw. den gleichen erneut: zählt mit, rückt nach oben) */
export function melde(init: HinweisInit, stand?: { anzahl?: number; seit?: number }): Hinweis {
  const now = Date.now();
  const before = hwList.find((h) => h.key === init.key);
  // ausgeblendet und dieselbe Lage (#368): bleibt aus, nur das Protokoll erfährt es
  const aus = hwAus.get(init.key);
  if (aus !== undefined && init.lage !== undefined && aus === init.lage && !before) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "hinweis", `${init.bereich}/${init.key}: ausgeblendet, Lage unverändert`);
    return { schwere: "fehler", ...init, id: "", seit: now, at: now, anzahl: 0 };
  }
  hwAus.delete(init.key);
  hwSeq += 1;
  // `stand`: Zählerstand vorgeben (wiederhergestellt nach Neustart, je Auftrag statt je Meldung gezählt)
  const anzahl = stand?.anzahl ?? (before?.anzahl ?? 0) + 1;
  const h: Hinweis = { schwere: "fehler", ...init, id: before?.id ?? `hw${now.toString(36)}${hwSeq}`, seit: stand?.seit ?? before?.seit ?? now, at: now, anzahl };
  hwList = [h, ...hwList.filter((x) => x.key !== init.key)].slice(0, HW_MAX);
  if (h.anzahl !== before?.anzahl && (h.anzahl === 1 || h.anzahl % HW_LOG_EVERY === 0))
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(h.schwere === "warnung" ? "info" : "warn", "hinweis", `${h.bereich}/${h.key}${h.anzahl > 1 ? ` ×${h.anzahl}` : ""}: ${h.protokoll ?? h.was}${(h.protokollWarum ?? h.warum) ? ` – ${h.protokollWarum ?? h.warum}` : ""}${h.wer ? ` [${h.wer}]` : ""}${h.detail ? ` | ${h.detail}` : ""}`);
  hwEmit();
  return h;
}

/** Es geht wieder: Hinweis(e) mit diesem Schlüssel bzw. (mit `*` am Ende) diesem Anfang verschwinden */
export function behoben(key: string): void {
  const prefix = key.endsWith("*") ? key.slice(0, -1) : null;
  const keep = hwList.filter((h) => (prefix !== null ? !h.key.startsWith(prefix) : h.key !== key));
  // Lage erledigt: kommt sie wieder, ist es eine neue (#368)
  for (const k of [...hwAus.keys()]) if (prefix !== null ? k.startsWith(prefix) : k === key) hwAus.delete(k);
  if (keep.length === hwList.length) return;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "hinweis", `behoben: ${key}`);
  hwList = keep;
  hwEmit();
}

/** Vom Nutzer ausgeblendet: mit Lage bis sich die Lage ändert (#368), sonst bis zur nächsten Meldung */
export function ausblenden(id: string): void {
  const h = hwList.find((x) => x.id === id);
  if (!h) return;
  if (h.lage !== undefined) hwAus.set(h.key, h.lage);
  hwList = hwList.filter((x) => x.id !== id);
  hwEmit();
}

export const getHinweise = (): Hinweis[] => hwList;

function hwSubscribe(l: () => void) {
  hwListeners.add(l);
  return () => void hwListeners.delete(l);
}

/** Änderungen beobachten (Tests, Dienste) */
export const onHinweise = hwSubscribe;

export function useHinweise(): Hinweis[] {
  return useSyncExternalStore(hwSubscribe, getHinweise, getHinweise);
}

/** Hinweise eines Bereichs bzw. Schlüssel-Anfangs (Anzeige an der Stelle, an der es klemmt) */
export function useHinweiseFuer(match: (h: Hinweis) => boolean): Hinweis[] {
  const all = useHinweise();
  return all.filter(match);
}

/**
 * Hinweis zu genau diesem Eintrag (Marke am Eintrag, ui/Hinweis.tsx `EintragHinweis`): liefert dasselbe Objekt, solange
 * es sich nicht ändert – Zeilen ohne Hinweis zeichnen bei anderen Hinweisen nicht neu
 */
export function useHinweisZu(id: string | readonly string[]): Hinweis | undefined {
  // mehrere Einträge (alle Nachrichten einer Unterhaltung, #412): der erste Hinweis, der einen davon nennt – ein Abo
  const pick = () => (typeof id === "string" ? hwList.find((x) => x.refs?.includes(id)) : hwList.find((x) => x.refs?.some((r) => id.includes(r))));
  return useSyncExternalStore(hwSubscribe, pick, pick);
}

/** Gibt es etwas zu zeigen (Titelleiste)? Nur ein Wahrheitswert: kein Neuzeichnen je Zählerstand */
export function useHinweisDa(): boolean {
  const pick = () => hwList.length > 0;
  return useSyncExternalStore(hwSubscribe, pick, pick);
}

// ---------------------------------------------------------------- Gründe aus Fehlern

export type Grund = "offline" | "denied" | "gone" | "clash" | "locked" | "busy" | "signin" | "rejected" | "tooBig" | "diskFull" | "inUse" | "notFound" | "unknown";

/** Grund und wer es beheben kann aus einem HTTP-Status (Microsoft Graph) */
export function grundAusStatus(status: number | undefined): { grund: Grund; wer: HinweisWer; vonSelbst?: boolean } {
  if (!status) return { grund: "offline", wer: "du", vonSelbst: true };
  if (status === 401) return { grund: "signin", wer: "du" };
  if (status === 403) return { grund: "denied", wer: "it" };
  if (status === 404 || status === 410) return { grund: "gone", wer: "du" };
  if (status === 409 || status === 412) return { grund: "clash", wer: "du" };
  if (status === 413) return { grund: "tooBig", wer: "du" };
  if (status === 423) return { grund: "locked", wer: "kollege", vonSelbst: true };
  if (status === 429 || status === 503 || status === 504 || status === 502) return { grund: "busy", wer: "microsoft", vonSelbst: true };
  if (status >= 500) return { grund: "busy", wer: "microsoft", vonSelbst: true };
  return { grund: "rejected", wer: "app" };
}

/** Grund aus einem beliebigen Fehler (Systemfehler, HTTP-Status im Text, Netz) – für Unvorhergesehenes */
export function grundAusFehler(error: unknown): { grund: Grund; wer: HinweisWer; vonSelbst?: boolean } {
  const e = error as { status?: unknown } | null;
  if (e && typeof e === "object" && typeof e.status === "number") return grundAusStatus(e.status);
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : String(error ?? "");
  const os = /os error (\d+)/i.exec(text)?.[1];
  if (os === "112" || os === "28" || /ENOSPC|not enough space|nicht genügend speicher|disk full|quota/i.test(text)) return { grund: "diskFull", wer: "du" };
  if (os === "32" || os === "33" || /EBUSY|being used by another process|von einem anderen Prozess verwendet/i.test(text)) return { grund: "inUse", wer: "du" };
  if (os === "5" || os === "13" || /EACCES|EPERM|access is denied|permission denied|zugriff verweigert/i.test(text)) return { grund: "denied", wer: "du" };
  if (os === "2" || os === "3" || /ENOENT|cannot find|could not be found|nicht gefunden|nicht finden|no such file/i.test(text) || (error instanceof Error && error.name === "NotFoundError")) return { grund: "notFound", wer: "du" };
  if (/failed to fetch|networkerror|network error|offline|timed out|ETIMEDOUT|ECONNRE|dns/i.test(text)) return { grund: "offline", wer: "du", vonSelbst: true };
  const http = /\b(401|403|404|409|410|412|413|423|429|5\d\d)\b/.exec(text)?.[1];
  if (http) return grundAusStatus(Number(http));
  return { grund: "unknown", wer: "app" };
}

/** Kurzer Fehlertext fürs Protokoll (ohne Stapel) */
export function fehlerKurz(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === "string" ? error : (() => {
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  })();
  return (text ?? "").split("\n")[0]!.slice(0, 300);
}

// ---------------------------------------------------------------- Kurz zeigen (Toast)

const lautListeners = new Set<(h: Hinweis) => void>();
const lautPending: Hinweis[] = [];

/**
 * Hinweis zusätzlich kurz als Toast zeigen. Plattform und Abgleich laden dafür keine Oberfläche: die App-Hülle
 * (shell/ViewHints.tsx `HinweisToasts`) hört zu und zeigt ihn; was davor kommt, wartet hier.
 */
export function laut(h: Hinweis): void {
  // ausgeblendet, Lage unverändert (#368): auch kein Toast
  if (!h.id) return;
  if (lautListeners.size) for (const l of [...lautListeners]) l(h);
  else lautPending.push(h);
}

export function onLaut(l: (h: Hinweis) => void): () => void {
  lautListeners.add(l);
  for (const h of lautPending.splice(0)) l(h);
  return () => void lautListeners.delete(l);
}

/** Nur für Tests */
export function resetHinweise() {
  hwList = [];
  hwAus.clear();
  hwSeq = 0;
  lautPending.length = 0;
  hwEmit();
}
