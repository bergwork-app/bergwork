// Updates der Desktop-App (docs/RELEASE.md): beim Start, regelmäßig und beim Zurückkehren ins Fenster still prüfen, ein neueres Paket gleich
// im Hintergrund laden, dann zeigt die Titelleiste „Update bereit – neu starten“. Vor dem Installieren wird alles
// gespeichert; die Rust-Seite (src-tauri/src/update.rs) sichert zusätzlich den Datenordner. Kanal „stable“/„test“
// wählbar (Über berg:work Projects), dort auch der Rückweg auf die vorige Version.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { flushForUpdate, getState } from "../store/store";
import { openDialog, toast } from "../store/ui";
import { currentLang, t } from "../i18n";
import "../i18n/about";
import { reasonText } from "./update-reason";
import { grundText, zeige } from "./hinweis-melden";
import "../i18n/hinweise";
import { settled } from "./filesync";
import { followsMainWindow, platform } from "./index";
import { openAppLink } from "./external-link";
import { appLog, errorText } from "./applog";
import { getUpdateState, readsState, setUpdateState, type UpdateInfo, type UpdateNotice, type UpdateState } from "./update-state";
import { activityReason, getHinweise, startActivity, type ActivityHandle } from "./activity";
import { onOnlineAgain, onWake } from "./wake";

/** Laufendes Prüfen/Laden als sichtbare Arbeit (platform/activity.ts); Fortschritt aus „update-progress“ */
let job: ActivityHandle | null = null;

/** Erste Prüfung nach dem Start (nicht im Startpfad), danach regelmäßig. Der Testkanal prüft oft – im Büro-Test sollen
 *  Korrekturen in Minuten ankommen; die Abfrage ist eine kleine, nie zwischengespeicherte `latest.json`. */
const FIRST_CHECK_MS = 20_000;
/** Bei hängendem Speicher oder Dateiabgleich den Update-Dialog wieder freigeben. */
const SAVE_TIMEOUT_MS = 15_000;
/** Eigene Frist für den Dateiabgleich: kopiert er länger, ist das kein Speicherfehler (#419) */
export const SETTLE_TIMEOUT_MS = 2 * 60_000;
const EVERY_MS = { test: 10 * 60 * 1000, stable: 4 * 60 * 60 * 1000 };
/** Beim Zurückkehren ins Fenster erneut prüfen, wenn die letzte Prüfung so lange her ist */
const ON_FOCUS_AFTER_MS = { test: 2 * 60 * 1000, stable: 60 * 60 * 1000 };
/**
 * Nach einer gescheiterten stillen Prüfung bald noch einmal statt erst im nächsten Takt (#268: im Büro scheiterte sie
 * nach dem Aufwachen an der toten Verbindung, der Rechner schlief vor der nächsten Prüfung wieder ein)
 */
export const RETRY_FAILED_MS = 60_000;
/** Rust (update.rs) bricht ab: von hier (`update_abort`) bzw. selbst nach dem Aufwachen – dann gleich neu prüfen */
const ABORTED = /^(aborted|woke)\b/;

interface Status {
  supported: boolean;
  reason?: string;
  channel: string;
  channelFixed?: boolean;
  skip?: string;
  currentVersion: string;
  ready?: UpdateInfo;
  justUpdated?: UpdateNotice;
}

let started = false;
let lastCheck = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Ausgang einer Prüfung: gefunden (`info`), Fehler (`error`) oder abgebrochen (Aufwachen) */
interface Outcome {
  info: UpdateInfo | null;
  error?: string;
  aborted?: boolean;
}

/** laufende Prüfung (zum Abwarten nach dem Abbrechen bzw. für eine Suche von Hand währenddessen) */
let running: Promise<Outcome> | null = null;
/** die laufende Prüfung ist still (automatisch) */
let runningQuiet = false;

const busy = () => {
  const phase = getUpdateState().phase;
  // eine stille Prüfung neben einem Angebot zeigt sich nicht in der Phase (#405)
  return !!running || phase === "checking" || phase === "downloading";
};

/**
 * Phase während einer Prüfung (#405): Eine stille Prüfung lässt ein bereitliegendes Angebot stehen – sonst zeigte der
 * offene Dialog kurz „Nach Updates suchen …“ und „Jetzt neu starten“ wäre gesperrt. Von Hand bzw. ohne Angebot: „checking“.
 */
export function phaseWaehrendPruefung(quiet: boolean, now: Pick<UpdateState, "phase" | "info">): UpdateState["phase"] {
  return quiet && now.phase === "ready" && now.info ? "ready" : "checking";
}

function retrySoon(ms: number) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void checkForUpdates({ quiet: true }), ms);
}

/**
 * Aufgewacht (#268): die laufende Prüfung bzw. das Laden hängt an einer Verbindung von vor dem Schlaf – abbrechen und
 * gleich neu prüfen; ohne laufende Prüfung nachholen, was im Schlaf fällig war. Gibt 1 zurück, wenn etwas lief.
 */
export function restartAfterWake(): number {
  if (!getUpdateState().supported) return 0;
  if (busy() && running) {
    const was = running;
    // still: nichts mehr zu tun, wenn sie schon endete
    void invoke("update_abort").catch(() => undefined);
    const again = () => void checkForUpdates({ quiet: true });
    void was.then(again, again);
    return 1;
  }
  if (getUpdateState().phase !== "installing" && Date.now() - lastCheck > (testing() ? ON_FOCUS_AFTER_MS.test : ON_FOCUS_AFTER_MS.stable)) void checkForUpdates({ quiet: true });
  return 0;
}

const testing = () => getUpdateState().channel !== "stable";

/** Regelmäßige Prüfung im Takt des Kanals (neu gestellt beim Kanalwechsel) */
function schedule() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => void checkForUpdates({ quiet: true }), testing() ? EVERY_MS.test : EVERY_MS.stable);
}

let status: Promise<void> | null = null;

/**
 * Stand dieser Installation einmal lesen (Version, Kanal, aktualisiert sie sich selbst, warum nicht) – unabhängig vom
 * übrigen Start: Bis 0.1.19 las ihn erst das Ende der Startkette, im Projektfenster nie; „Nach Updates suchen“ meldete
 * so lange „aktualisiert sich nicht selbst“ (Martin, 23.11.2026).
 */
export function loadUpdateStatus(): Promise<void> {
  status ??= invoke<Status>("update_status").then(
    (s) => {
      setUpdateState({ loaded: true, supported: s.supported, reason: s.reason, channel: s.channel, channelFixed: s.channelFixed, skip: s.skip, currentVersion: s.currentVersion, info: s.ready, phase: s.ready ? "ready" : "idle", notice: s.justUpdated });
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "update", `Version ${s.currentVersion}, Kanal ${s.channel}${s.channelFixed ? " (fest)" : ""}, ${s.supported ? "aktualisiert sich selbst" : `aktualisiert sich nicht selbst (${s.reason ?? "?"})`}`);
      if (s.justUpdated) {
        const notice = s.justUpdated;
        toast(t("update.updatedTo", { version: notice.to }), { label: t("update.whatsNew"), run: () => openDialog({ type: "update", notice: true }) });
      }
    },
    (error) => {
      status = null;
      throw error;
    },
  );
  return status;
}

/** Download-Seite von berg:work Projects (bergwork.app) im Browser */
export const DOWNLOAD_PAGE = { de: "https://bergwork.app/de/download/#projects", en: "https://bergwork.app/download/#projects" };
export function openDownloadPage(): void {
  openAppLink(DOWNLOAD_PAGE[currentLang() === "de" ? "de" : "en"]);
}

export async function startUpdates(): Promise<void> {
  if (started) return;
  started = true;
  await loadUpdateStatus();
  await listen<{ downloaded: number; total?: number | null }>("update-progress", (e) => {
    setUpdateState({ phase: "downloading", progress: e.payload });
    job?.progress(e.payload.downloaded, e.payload.total ?? undefined);
  });
  if (!getUpdateState().supported) return;
  setTimeout(() => void checkForUpdates({ quiet: true }), FIRST_CHECK_MS);
  schedule();
  window.addEventListener("focus", () => {
    if (Date.now() - lastCheck > (testing() ? ON_FOCUS_AFTER_MS.test : ON_FOCUS_AFTER_MS.stable)) void checkForUpdates({ quiet: true });
  });
  onWake(restartAfterWake);
  // Verbindung wieder da und die letzte Prüfung scheiterte: gleich noch einmal
  onOnlineAgain(() => {
    if (getUpdateState().phase === "error") void checkForUpdates({ quiet: true });
  });
}

/** Nach Updates suchen und ein neueres gleich laden. `quiet`: automatische Prüfung ohne Meldungen. */
export async function checkForUpdates({ quiet = false } = {}): Promise<UpdateInfo | null> {
  // Stand noch nicht gelesen (Start läuft noch, Projektfenster): jetzt lesen statt „nicht möglich“ zu melden
  if (!getUpdateState().loaded) {
    try {
      await loadUpdateStatus();
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "update", `Stand nicht lesbar: ${errorText(error)}`);
      if (!quiet) toast(t("update.checkFailed", { error: activityReason(error) }));
      return null;
    }
  }
  const now = getUpdateState();
  if (!now.supported) {
    if (!quiet) toast(t("update.notAvailable", { reason: reasonText(now.reason) }), { label: t("update.openDownloads"), run: openDownloadPage });
    return null;
  }
  // Suche von Hand während der stillen Prüfung (#364): an sie anhängen und ihr Ergebnis wie eine Suche von Hand melden
  // an `running` erkannt, nicht an der Phase: eine stille Prüfung neben einem Angebot bleibt bei „ready“ (#405)
  if (!quiet && running && runningQuiet) return attach(running);
  if (running || now.phase === "checking" || now.phase === "downloading" || now.phase === "installing") return now.info ?? null;
  const run = check(quiet);
  running = run;
  runningQuiet = quiet;
  const clear = () => {
    if (running === run) running = null;
  };
  void run.then(clear, clear);
  return run.then((o) => o.info);
}

async function attach(run: Promise<Outcome>): Promise<UpdateInfo | null> {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "update", "Suche von Hand wartet auf die laufende stille Prüfung");
  const o = await run;
  // abgebrochen (Aufwachen) bzw. nichts gefunden, weil die stille Prüfung eine übersprungene Version auslässt (`skip`):
  // selbst von Hand suchen
  if (o.aborted || (!o.info && !o.error && getUpdateState().skip)) return checkForUpdates();
  if (o.info) openDialog({ type: "update" });
  else if (o.error) toast(t("update.checkFailed", { error: grundText(o.error) }), { label: t("hw.aus.erneut"), run: () => void checkForUpdates() });
  else toast(t("update.upToDate", { version: getUpdateState().currentVersion }));
  return o.info;
}

async function check(quiet: boolean): Promise<Outcome> {
  clearTimeout(retryTimer);
  lastCheck = Date.now();
  setUpdateState({ phase: phaseWaehrendPruefung(quiet, getUpdateState()), error: undefined, progress: undefined });
  job = startActivity({ key: "update", kind: "update", bytes: true, logArea: "update", retry: () => void checkForUpdates() });
  try {
    const info = await invoke<UpdateInfo | null>("update_check", { manual: !quiet });
    job.done();
    setUpdateState({ phase: info ? "ready" : "current", info: info ?? undefined, progress: undefined });
    if (!quiet) {
      if (info) openDialog({ type: "update" });
      else toast(t("update.upToDate", { version: getUpdateState().currentVersion }));
    }
    return { info };
  } catch (error) {
    const message = String(error);
    // abgebrochen (Aufwachen): kein Fehler, gleich neu prüfen – von hier (restartAfterWake) bzw. Rust bemerkte es selbst
    if (ABORTED.test(message)) {
      job.cancelled();
      setUpdateState({ phase: getUpdateState().info ? "ready" : "idle", error: undefined, progress: undefined });
      retrySoon(2_000);
      return { info: null, aborted: true };
    }
    // ohne Verbindung keine Störung, sonst bleibt der Fehler in der Liste (früher nur in der Konsole)
    if (typeof navigator !== "undefined" && navigator.onLine === false) job.cancelled();
    else job.fail(message);
    setUpdateState({ phase: getUpdateState().info ? "ready" : "error", error: message, progress: undefined });
    if (quiet) retrySoon(RETRY_FAILED_MS);
    if (!quiet) toast(t("update.checkFailed", { error: grundText(message) }), { label: t("hw.aus.erneut"), run: () => void checkForUpdates() });
    else console.warn("Update", message);
    return { info: null, error: message };
  } finally {
    job?.done();
    job = null;
  }
}

/** Nur das Hauptfenster schreibt. Der Dateiabgleich kann den Stand noch einmal ändern.
 * Die Installation bleibt außerhalb der Frist: eine späte Antwort darf sie nie nachträglich auslösen. */
/** `"abgleich"`: gespeichert, aber der Dateiabgleich läuft nach `SETTLE_TIMEOUT_MS` noch */
export type Gesichert = boolean | "abgleich";

function binnen<T>(p: Promise<T>, ms: number, sonst: T): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const abgelaufen = new Promise<T>((resolve) => {
    timeout = setTimeout(() => resolve(sonst), ms);
  });
  return Promise.race([p, abgelaufen]).finally(() => clearTimeout(timeout));
}

export async function saveBeforeUpdate(): Promise<Gesichert> {
  try {
    (await import("../features/mail/draftJournal")).flushOpenDrafts();
    if (followsMainWindow) return await binnen((await import("../store/fenster-start")).callLeader<Gesichert>("update.save"), 2 * SAVE_TIMEOUT_MS + SETTLE_TIMEOUT_MS, false);
    if (!(await binnen(flushForUpdate(), SAVE_TIMEOUT_MS, false))) return false;
    // Frist nur fürs Speichern. Auf den Dateiabgleich getrennt warten, sonst hieße ein langes Kopieren „Speicherfehler“
    if (!(await binnen(settled().then(() => true), SETTLE_TIMEOUT_MS, false))) return "abgleich";
    return await binnen(flushForUpdate(), SAVE_TIMEOUT_MS, false);
  } catch (error) {
    appLog("warn", "update", errorText(error));
    return false;
  }
}

/** „Erneut versuchen“ wiederholt nur das Speichern. Der Neustart bleibt eine eigene Entscheidung. */
async function canRestart(before?: UpdateState): Promise<boolean> {
  const hint = () => getHinweise().find((h) => h.key === "speichern");
  const prior = hint();
  const gesichert = await saveBeforeUpdate();
  if (gesichert === true) return true;
  if (gesichert === "abgleich") {
    // Gespeichert ist. Das Update bleibt bereit und startet beim nächsten Versuch, nie ohne den Dateiabgleich
    if (before) setUpdateState({ phase: before.phase, error: undefined, progress: undefined });
    toast(t("update.fileSyncRunning"), { label: t("hw.aus.erneut"), run: () => void installUpdate() });
    return false;
  }
  const message = t("hw.save.failed");
  if (before) setUpdateState({ phase: before.phase, error: message, progress: undefined });
  // Beim ersten Fehler zeigt persist den Hinweis schon. Auch bei erneutem Fehlschlag,
  // Zeitüberschreitung oder im Projektfenster muss „Erneut versuchen“ erreichbar sein.
  const current = hint();
  if (!current) toast(message, { label: t("hw.aus.erneut"), run: () => void canRestart() });
  else if (prior) zeige(current);
  return false;
}

/** Alles speichern, dann installieren und neu starten (kehrt bei Erfolg nicht zurück) */
export async function installUpdate(): Promise<void> {
  const before = getUpdateState();
  if (before.phase !== "ready") return;
  setUpdateState({ phase: "installing", error: undefined });
  try {
    if (!(await canRestart(before))) return;
    await invoke("update_install");
  } catch (error) {
    const message = String(error);
    // Ist das Paket noch geladen (z. B. Sicherung fehlgeschlagen), bleibt „Neu starten“ möglich
    const ready = await invoke<Status>("update_status").then((s) => s.ready).catch(() => undefined);
    setUpdateState({ phase: ready ? "ready" : "error", error: message, info: ready });
    toast(t("update.installFailed", { error: grundText(message) }), ready ? { label: t("hw.aus.erneut"), run: () => void installUpdate() } : undefined);
  }
}

/** Kanal umstellen (`stable` | `test`); danach gleich im neuen Kanal suchen. Ein geladenes Update des alten Kanals
 *  verfällt. Auf eine ältere Version geht es so nicht zurück (dafür `rollback`). */
export async function setChannel(channel: "stable" | "test"): Promise<void> {
  const now = getUpdateState();
  if (!now.supported || now.channelFixed || now.channel === channel) return;
  const set = await invoke<string>("update_set_channel", { channel });
  setUpdateState({ channel: set, info: undefined, phase: "idle", error: undefined, progress: undefined });
  schedule();
  void checkForUpdates({ quiet: true });
}

/** Vorige Version des Kanals, wenn sie älter ist als die laufende und den heutigen Datenstand liest (für „Zurück auf …“) */
export async function previousVersion(): Promise<UpdateInfo | null> {
  if (!getUpdateState().supported) return null;
  const info = await invoke<UpdateInfo | null>("update_previous").catch((error) => {
    console.warn("Update", String(error));
    return null;
  });
  return info && readsState(info, getState().version) ? info : null;
}

/** Auf die vorige Version zurück: alles speichern, dann laden, sichern, installieren, neu starten (kehrt bei Erfolg
 *  nicht zurück). Die verlassene Version bietet die automatische Prüfung danach nicht wieder an. */
export async function rollback(): Promise<void> {
  const before = getUpdateState();
  if (!before.supported || before.phase === "checking" || before.phase === "downloading" || before.phase === "installing") return;
  setUpdateState({ phase: "downloading", error: undefined, progress: undefined });
  try {
    if (!(await canRestart(before))) return;
    await invoke("update_rollback");
  } catch (error) {
    // still: Status nur für „Neu starten“ – der Fehler steht schon im Toast
    const ready = await invoke<Status>("update_status").then((s) => s.ready).catch(() => undefined);
    setUpdateState({ phase: ready ? "ready" : "idle", info: ready, error: String(error), progress: undefined });
    throw error;
  }
}
