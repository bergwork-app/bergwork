// Aktivitäten oben rechts (wie Browser-Downloads / OneDrive-Fenster): erscheint, sobald etwas übertragen wird oder eine
// Hintergrundarbeit länger dauert (Abgleich, Projekte einlesen, Warteschlange …; platform/activity.ts) bzw. ein Fehler
// offen ist. Ring zeigt den Gesamtfortschritt, die Liste je Eintrag Stand, Fehlergrund, „Erneut versuchen“ und nach dem
// Herunterladen „Öffnen“ bzw. „Im Ordner zeigen“. Automationen bleiben im ⚡ (shell/AutomationsMenu.tsx). Liegt nicht im
// Startpfad: die Titelleiste lädt es erst, wenn es etwas zu zeigen gibt.
// Jeder Eintrag klappt auf (Klick auf die Zeile): was gerade passiert, woran, seit wann, warum es wartet, letzter Fehler
// (shell/ActivityDetails.tsx, erst beim ersten Aufklappen nachgeladen). Zugeklappt sieht die Liste aus wie zuvor.

import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowDownToLine, ArrowUpFromLine, CheckCircle2, ChevronRight, CloudDownload, Copy, FileSearch, FolderInput, FolderKanban, FolderOpen, HardDrive, Link2, Paperclip, Settings2, RefreshCw, X } from "../ui/icons";
import { announcesDone, cancelTransfer, clearFinished, fraction, isUnseenDone, markTransfersSeen, opensList, removeTransfer, useTransfers, type Transfer } from "../platform/transfers";
import { activityFraction, cancelActivity, clearFinishedActivities, dismissActivity, lastLogReason, openErrors, retryActivity, stalled, useActivities, visibleActivities, type Activity } from "../platform/activity";
import { getSyncProgress } from "../graph/progress";
import "../i18n/auswahl";
import { usePopover } from "../ui/popover";
import { fmtSize } from "../ui/primitives";
import { showToast, toast, toastShown } from "../store/ui";
import { GROUP_MS, androidDownload, downloadNotice } from "./downloadNotice";
import { t } from "../i18n";
import "./transfers.css";
import { userError } from "../ui/errors";
import { useHinweise, type Hinweis } from "../platform/hinweise";
import { grundText } from "../platform/hinweis-melden";
import { HinweisZeile } from "../ui/Hinweis";
import "../i18n/hinweise";
import { dragPathsOut } from "../features/files/dragOut";

const KIND_ICON = { download: ArrowDownToLine, cloud: CloudDownload, attachment: Paperclip, upload: ArrowUpFromLine, copy: Copy, move: FolderInput } as const;

/** Gesamtfortschritt der laufenden Übertragungen mit bekannter Größe (0…1), `null` = unbekannt */
export function overall(list: Transfer[]): number | null {
  const running = list.filter((x) => x.state === "running" && x.total);
  if (!running.length) return null;
  const total = running.reduce((n, x) => n + x.total!, 0);
  return Math.min(1, running.reduce((n, x) => n + Math.min(x.loaded, x.total!), 0) / total);
}

/** Zeile „OneDrive lädt herunter · 3,2 MB von 10 MB · 32 %“ */
export function statusText(x: Transfer): string {
  if (x.state === "error") return t("transfers.failed", { reason: x.error ?? "?" });
  if (x.state === "canceled") return t("auswahl.canceled");
  // Elemente statt Bytes (Größen unbekannt): „2 von 5“
  const n = (v: number) => (x.unit === "items" ? v.toLocaleString() : fmtSize(v));
  if (x.state === "done") return [t("transfers.done"), x.total ? (x.unit === "items" ? t("files.items2", { count: x.total }) : fmtSize(x.total)) : "", x.path ? t("transfers.savedToDownloads") : x.kind === "download" ? t("transfers.savedByBrowser") : ""].filter(Boolean).join(" · ");
  const f = fraction(x);
  const amount = x.total ? (x.unit === "items" ? t("activity.of", { done: n(x.loaded), total: n(x.total) }) : t("transfers.of", { loaded: n(x.loaded), total: n(x.total) })) : x.loaded ? n(x.loaded) : t("transfers.waiting");
  return [t(`transfers.kind.${x.kind}`), amount, f !== null ? `${Math.floor(f * 100)} %` : ""].filter(Boolean).join(" · ");
}

const ACTIVITY_ICON = { sync: RefreshCw, projects: FolderKanban, queue: ArrowUpFromLine, update: ArrowDownToLine, fulltext: FileSearch, index: HardDrive, links: Link2, setup: Settings2 } as const;

/** Name einer Arbeit mit Ort: „Projekte werden eingelesen · Projekte 2026“ */
export const activityName = (a: Activity) => [t(`activity.kind.${a.kind}` as "activity.kind.sync"), a.scope].filter(Boolean).join(" · ");

/** Zeile unter dem Namen: „120 von 340 · 35 %“, Bereich des Abgleichs, Warten, Hängen mit Grund, Fehler */
/** Grund in Alltagssprache („kein Zugriff“, „Microsoft 365 ist überlastet“) statt roher Meldung */
const reasonText = (raw: string | undefined) => grundText(raw ?? "");

export function activityStatus(a: Activity, now = Date.now()): string {
  if (a.state === "error") return t("transfers.failed", { reason: reasonText(a.error) });
  if (a.state === "cancelled") return t("activity.cancelled");
  if (a.state === "done") return [t("transfers.done"), a.total ? (a.bytes ? fmtSize(a.total) : a.total.toLocaleString()) : ""].filter(Boolean).join(" · ");
  if (stalled(a, now)) return [t("activity.stalled", { minutes: Math.max(1, Math.round((now - a.progressAt) / 60_000)) }), lastLogReason(a.logArea) ?? a.note].filter(Boolean).join(" · ");
  const f = activityFraction(a);
  const sync = a.kind === "sync" ? getSyncProgress() : null;
  const step = sync?.step ? (sync.count !== undefined ? t("sync.stepCount", { step: t(`sync.step.${sync.step}` as "sync.step.mail"), count: sync.count.toLocaleString() }) : t(`sync.step.${sync.step}` as "sync.step.mail")) : "";
  const n = (x: number) => (a.bytes ? fmtSize(x) : x.toLocaleString());
  const amount = a.total ? t("activity.of", { done: n(a.done ?? 0), total: n(a.total) }) : a.bytes && a.done ? fmtSize(a.done) : "";
  return [a.waiting, step, amount, f !== null && !a.waiting ? `${Math.floor(f * 100)} %` : "", a.note].filter(Boolean).join(" · ");
}

/** Gesamtfortschritt aller laufenden Einträge mit bekanntem Anteil (0…1), `null` = unbekannt */
function overallAll(transfers: Transfer[], acts: Activity[]): number | null {
  const parts = [...(overall(transfers) !== null ? [overall(transfers)!] : []), ...acts.filter((a) => a.state === "running").map(activityFraction).filter((x): x is number => x !== null)];
  return parts.length ? parts.reduce((n, x) => n + x, 0) / parts.length : null;
}

async function openPath(path: string, reveal: boolean) {
  const { openDownloaded } = await import("../platform/filesync");
  await openDownloaded(path, reveal).catch((e) => toast(userError(e, "downloads")));
}

/**
 * Download fertig: Hinweis unten (shell/downloadNotice.ts). Kurz nacheinander fertige Downloads (eine Aktion wie „Alle
 * herunterladen“) ersetzen den stehenden Hinweis durch einen gemeinsamen; Hinweise mit Rückgängig verdrängt er nie
 * (store/ui.ts `toast` mit `kind: "download"`)
 */
let notice: { id: number; items: Transfer[]; at: number } | null = null;
function announce(x: Transfer) {
  const now = Date.now();
  const join = !androidDownload(x.path) && notice && now - notice.at < GROUP_MS && toastShown(notice.id) ? notice : null;
  const items = join ? [...join.items, x] : [x];
  const n = downloadNotice(items, (path, reveal) => void openPath(path, reveal));
  const id = showToast(n.text, n.action, n.second, { kind: "download", replace: join?.id });
  notice = id ? { id, items, at: now } : null;
}

// Details erst beim Aufklappen laden (ohne React.lazy: die Liste ändert sich synchron, siehe shell/TitleBar.tsx)
let detailsModule: typeof import("./ActivityDetails") | null = null;
export function useDetailsModule(want: boolean): typeof import("./ActivityDetails") | null {
  const [mod, setMod] = useState(detailsModule);
  useEffect(() => {
    if (!want || mod) return;
    let live = true;
    void import("./ActivityDetails").then((m) => {
      detailsModule = m;
      if (live) setMod(m);
    });
    return () => {
      live = false;
    };
  }, [want, mod]);
  return mod;
}

/** Name als Knopf zum Aufklappen; der Pfeil erscheint erst beim Überfahren, Fokus oder aufgeklappt */
export function DiscloseName({ name, open, onToggle }: { name: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="tr-name tr-disclose" aria-expanded={open} title={name} onClick={onToggle}>
      <span className="app-ellipsis">{name}</span>
      <ChevronRight size={13} className="tr-chev" aria-hidden />
    </button>
  );
}

/** Klick auf die Zeile (nicht auf ihre Knöpfe) klappt auf bzw. zu */
export const rowToggle = (toggle: () => void) => (e: { target: EventTarget | null }) => {
  if (!(e.target as HTMLElement | null)?.closest?.("button, a, [role=menu]")) toggle();
};

/** Fortschrittsbalken; ohne bekannte Größe läuft er unbestimmt */
export function TransferBar({ value }: { value: number | null }) {
  return (
    <span className={`tr-bar${value === null ? " is-indeterminate" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value * 100)}>
      <span style={value === null ? undefined : { width: `${Math.round(value * 100)}%` }} />
    </span>
  );
}

function Row({ x, open, onToggle, now }: { x: Transfer; open: boolean; onToggle: () => void; now: number }) {
  const Icon = x.state === "error" ? AlertCircle : x.state === "done" ? CheckCircle2 : KIND_ICON[x.kind];
  const mod = useDetailsModule(open);
  return (
    <li
      className={`tr-row is-${x.state}${open ? " is-open" : ""}`}
      draggable={x.state === "done" && !!x.path}
      onDragStart={x.state === "done" && x.path ? (e) => dragPathsOut(e, [x.path!], [x.name]) : undefined}
    >
      <Icon size={16} className="tr-icon" aria-hidden />
      <div className="tr-main" onClick={rowToggle(onToggle)}>
        <DiscloseName name={x.name} open={open} onToggle={onToggle} />
        {x.state === "running" && <TransferBar value={fraction(x)} />}
        <span className="tr-status">{statusText(x)}</span>
        {open && mod && <mod.TransferDetails x={x} now={now} />}
        {x.state === "done" && x.path && (
          <span className="tr-actions">
            <button type="button" className="app-btn is-ghost" onClick={() => void openPath(x.path!, false)}>{t("transfers.open")}</button>
            <button type="button" className="app-btn is-ghost" onClick={() => void openPath(x.path!, true)}>
              {!androidDownload(x.path) && <FolderOpen size={14} />}
              {androidDownload(x.path) ? t("transfers.share") : t("transfers.showInFolder")}
            </button>
          </span>
        )}
      </div>
      {x.state === "running" && x.cancelable && (
        <button type="button" className="tr-remove" aria-label={t("auswahl.cancelTransfer")} data-tip={t("auswahl.cancelTransfer")} onClick={() => cancelTransfer(x.id)}>
          <X size={14} />
        </button>
      )}
      {x.state !== "running" && (
        <button type="button" className="tr-remove" aria-label={t("transfers.remove")} data-tip={t("transfers.remove")} onClick={() => removeTransfer(x.id)}>
          <X size={14} />
        </button>
      )}
    </li>
  );
}

function ActivityRow({ a, now, open, onToggle, onJump }: { a: Activity; now: number; open: boolean; onToggle: () => void; onJump?: () => void }) {
  const hangs = stalled(a, now);
  const Icon = a.state === "error" || hangs ? AlertCircle : a.state === "done" ? CheckCircle2 : ACTIVITY_ICON[a.kind];
  const state = hangs ? "error" : a.state === "cancelled" ? "done" : a.state;
  const mod = useDetailsModule(open);
  return (
    <li className={`tr-row is-${state}${open ? " is-open" : ""}`} data-activity={a.kind}>
      <Icon size={16} className="tr-icon" aria-hidden />
      <div className="tr-main" onClick={rowToggle(onToggle)}>
        <DiscloseName name={activityName(a)} open={open} onToggle={onToggle} />
        {a.state === "running" && !a.waiting && <TransferBar value={activityFraction(a)} />}
        <span className="tr-status">{activityStatus(a, now)}</span>
        {open && mod && <mod.ActivityDetails a={a} now={now} onJump={onJump} />}
        {((a.canRetry && (a.state === "error" || hangs)) || (a.canCancel && a.state === "running")) && (
          <span className="tr-actions">
            {a.canRetry && (a.state === "error" || hangs) && <button type="button" className="app-btn is-ghost" onClick={() => retryActivity(a.id)}>{t("activity.retry")}</button>}
            {a.canCancel && a.state === "running" && <button type="button" className="app-btn is-ghost" onClick={() => cancelActivity(a.id)}>{t("common.cancel")}</button>}
          </span>
        )}
      </div>
      {a.state !== "running" && (
        <button type="button" className="tr-remove" aria-label={t("transfers.remove")} data-tip={t("transfers.remove")} onClick={() => dismissActivity(a.id)}>
          <X size={14} />
        </button>
      )}
    </li>
  );
}

/** Liste im Klappfenster; solange etwas läuft, jede Sekunde neu (Hängen, Abgleichsbereich) – nur, während sie offen ist */
function Panel({ list, acts, hints, onJump, onClear }: { list: Transfer[]; acts: Activity[]; hints: Hinweis[]; onJump?: () => void; onClear?: () => void }) {
  const [now, setNow] = useState(Date.now);
  const running = acts.some((a) => a.state === "running");
  // aufgeklappte Einträge (je Lauf bzw. Übertragung)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) => () =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // aufgeklappt läuft die Uhr auch für Übertragungen (seit wann)
  const ticking = running || (open.size > 0 && list.some((x) => x.state === "running"));
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);
  // laufende zuerst, dann beendete (die Liste hält nur, was zu sehen war oder fehlschlug)
  const shown = [...visibleActivities(acts, now).filter((a) => a.state === "running"), ...acts.filter((a) => a.state !== "running")];
  const finished = list.some((x) => x.state !== "running") || acts.some((a) => a.state !== "running");
  return (
    <div className="tr-panel">
      <div className="tr-head">
        <strong>{t("activity.title")}</strong>
        {finished && (
          <button type="button" className="app-btn is-ghost" onClick={() => (clearFinished(), clearFinishedActivities(), onClear?.())}>{t("transfers.clear")}</button>
        )}
      </div>
      {hints.length > 0 && (
        <ul className="tr-hints" aria-label={t("hw.title")}>
          {hints.map((h) => (
            <li key={h.id}>
              <HinweisZeile h={h} />
            </li>
          ))}
        </ul>
      )}
      {list.length || shown.length ? (
        <ul className="tr-list">
          {shown.map((a) => <ActivityRow key={a.id} a={a} now={now} open={open.has(a.id)} onToggle={toggle(a.id)} onJump={onJump} />)}
          {list.map((x) => <Row key={x.id} x={x} now={now} open={open.has(x.id)} onToggle={toggle(x.id)} />)}
        </ul>
      ) : hints.length ? null : (
        <p className="app-muted tr-empty">{t("transfers.empty")}</p>
      )}
    </div>
  );
}

/** Symbol in der Titelleiste; nur sichtbar, wenn es Übertragungen gibt, eine Arbeit länger läuft oder ein Fehler offen ist */
/** So lange bleibt der Aktivitäten-Knopf nach der letzten Arbeit stehen (länger als der Abstand zweier Abgleiche) */
export const KEEP_AFTER_MS = 90_000;

/**
 * Knopf zeigen? Ja, solange etwas da ist (Übertragungen, sichtbare Arbeit, Hinweise, offene Liste) – und nach
 * Hintergrundarbeit noch KEEP_AFTER_MS lang, damit er zwischen zwei Abgleichen nicht verschwindet und wiederkommt.
 * „Liste leeren“ beendet das Stehenbleiben sofort (`clearedAt` nach dem Ende der Arbeit).
 */
export function showTransfersButton(o: { wanted: boolean; busyEndedAt: number | null; clearedAt: number | null; now: number }): boolean {
  if (o.wanted) return true;
  if (o.busyEndedAt === null) return false;
  if (o.clearedAt !== null && o.clearedAt >= o.busyEndedAt) return false;
  return o.now - o.busyEndedAt < KEEP_AFTER_MS;
}

export function TransfersButton() {
  const list = useTransfers();
  const pop = usePopover();
  const btn = useRef<HTMLButtonElement>(null);
  const { open } = pop;
  // Wie Edge/Chrome ohne Overlay (#298; Rückmeldung 03.12.2026: das Fenster ging nach jedem Ziehen einer Mail in den
  // Explorer auf und verdeckte die Liste; Wache 18:40: ein schneller Download war danach unsichtbar – Rückmeldung
  // 20.11.: beim Herunterladen ist kein Fortschritt zu sehen): läuft = Ring (ab zwei mit Zähler); fertig = Punkt am Knopf, bis die
  // Liste einmal offen war; ausdrücklicher Download = Hinweis unten mit Dateiname, „Öffnen“, „Im Ordner zeigen“
  // (platform/transfers.ts announcesDone); Fehler einer sichtbaren Übertragung öffnet die Liste (opensList), sonst Klick
  const seen = useRef<{ done: Set<string>; errors: Set<string> } | null>(null);
  useEffect(() => {
    // erst beim ersten Bedarf nachgeladen: Hinweis unten bzw. Öffnen bei Fehler nur für gerade eben (< 3 s) Beendetes; der
    // Punkt „neu fertig“ hängt nicht daran (platform/transfers.ts isUnseenDone, #304)
    const first = !seen.current;
    const known = (seen.current ??= { done: new Set(), errors: new Set() });
    const recent = (x: Transfer) => !first || Date.now() - (x.endedAt ?? x.startedAt) < 3000;
    const fresh: Transfer[] = [];
    let failed = false;
    for (const x of list) {
      if (x.state === "error" && !known.errors.has(x.id)) {
        known.errors.add(x.id);
        if (opensList(x) && recent(x)) failed = true;
      }
      if (x.state === "done" && !known.done.has(x.id)) {
        known.done.add(x.id);
        if (opensList(x) && recent(x)) fresh.push(x);
      }
    }
    for (const x of fresh) if (announcesDone(x)) announce(x);
    if (failed) requestAnimationFrame(() => btn.current && open(btn.current));
  }, [list, open]);
  // Liste einmal offen = angesehen (im Übertragungsmodul gemerkt, platform/transfers.ts)
  useEffect(() => {
    if (pop.isOpen) markTransfersSeen();
  }, [pop.isOpen]);
  const newDone = list.some(isUnseenDone);
  const acts = useActivities();
  const hints = useHinweise();
  const visible = visibleActivities(acts);
  const wanted = !!(list.length || visible.length || hints.length || (pop.isOpen && acts.length));
  // Ruhig statt flackernd (Spur L 26.11.: der Knopf verschwand nach jedem Abgleich und kam beim nächsten wieder): einmal
  // gezeigt, bleibt er noch eine Weile stehen, auch wenn gerade nichts läuft
  // Nur nach Hintergrundarbeit (Abgleich, Aufträge); Übertragungen bleiben ohnehin bis „Liste leeren“ stehen – danach
  // verschwindet der Knopf sofort (showTransfersButton)
  const busyNow = visible.length > 0;
  const [busyEndedAt, setBusyEndedAt] = useState<number | null>(null);
  const [clearedAt, setClearedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (busyNow) return;
    setBusyEndedAt((v) => (v === null && !acts.length ? null : Date.now()));
    const timer = setTimeout(() => tick((n) => n + 1), KEEP_AFTER_MS + 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busyNow]);
  const hadList = useRef(list.length > 0);
  useEffect(() => {
    if (hadList.current && !list.length) setClearedAt(Date.now());
    hadList.current = list.length > 0;
  }, [list.length]);
  const shown = showTransfersButton({ wanted, busyEndedAt, clearedAt, now: Date.now() });
  // Knopf weg (z. B. nach „Liste leeren“): seine Liste ist mit ihm zu. Sonst blieb sie hier als offen gemerkt, und die
  // nächste Arbeit – auch ein kurzer Abgleich, der nie sichtbar wird – holte Knopf und Liste ungefragt zurück (#367)
  useEffect(() => {
    if (!shown && pop.isOpen) pop.close();
  }, [shown, pop]);
  if (!shown) return null;
  const running = list.filter((x) => x.state === "running");
  const busy = visible.filter((a) => a.state === "running");
  const failed = list.some((x) => x.state === "error") || openErrors(acts).length > 0 || busy.some((a) => stalled(a, Date.now())) || hints.some((h) => h.schwere !== "warnung");
  const value = overallAll(list, busy);
  // ein Anzeiger (#304): steht ein Fehler, zeigt der Knopf nur Rot – auch keinen Ring daneben (#306)
  const ringShown = !failed && running.length + busy.length > 0;
  // Symbol: Pfeil nur bei reinen Übertragungen, sonst „läuft“
  const Glyph = busy.length || (!list.length && visible.length) ? RefreshCw : !list.length && hints.length ? AlertCircle : ArrowDownToLine;
  const r = 11;
  const c = 2 * Math.PI * r;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`titlebar-transfers${running.length || busy.length ? " is-running" : ""}${failed ? " has-error" : ""}`}
        aria-label={t("activity.title")}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        data-tip={busy.length ? `${activityName(busy[0]!)} · ${activityStatus(busy[0]!)}` : running.length ? statusText(running[0]!) : hints.length ? hints[0]!.was : t("activity.title")}
        onClick={(e) => (pop.isOpen ? pop.close() : pop.open(e.currentTarget))}
      >
        {ringShown && (
          <svg className="tr-ring" viewBox="0 0 28 28" aria-hidden>
            <circle cx="14" cy="14" r={r} className="tr-ring-track" />
            <circle cx="14" cy="14" r={r} className={`tr-ring-fill${value === null ? " is-indeterminate" : ""}`} strokeDasharray={c} strokeDashoffset={value === null ? c * 0.7 : c * (1 - value)} />
          </svg>
        )}
        <Glyph size={15} />
        {running.length > 1 && <span className="tr-count app-num">{running.length}</span>}
        {/* ein Anzeiger, mit Vorrang (#304, Rückmeldung 03.12.): Fehler (rot) vor „läuft“ (Ring) vor „neu fertig“ (blau). Der
            blaue Punkt fehlt also nur, solange ein Fehler in der Liste steht oder etwas läuft */}
        {failed ? <span className="tr-dot" /> : newDone && !ringShown && <span className="tr-new" />}
      </button>
      {pop.render(
        // „Liste leeren“ beendet das Stehenbleiben auch, wenn nur Aktivitäten (keine Übertragungen) in der Liste waren
        () => <Panel list={list} acts={acts} hints={hints} onJump={pop.close} onClear={() => setClearedAt(Date.now())} />,
        { label: t("activity.title"), className: "tr-popover", align: "end" },
      )}
    </>
  );
}
