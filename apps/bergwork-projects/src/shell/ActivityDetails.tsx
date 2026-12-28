// Aufgeklappte Aktivität (Rückmeldung 24.11.2026: die Aktivitäten ausklappbar machen und dort genauer zeigen, was
// gerade läuft): welcher Schritt läuft, woran (Projekt, Datei), Fortschritt, seit wann, warum es wartet, der letzte
// Fehler mit Ausweg (platform/hinweise.ts) – bei den Aufträgen an Microsoft 365 dazu, wie viele warten, welche hängen
// und warum. Keine eigene Buchführung: gelesen wird aus den Quellen selbst (Register platform/activity.ts, Abgleich
// graph/progress.ts, Warteschlange graph/queue.ts, Microsoft-365-Anfragen graph/http.ts, Übertragungen, Automationen).
// Nachgeladen erst beim ersten Aufklappen; die Liste (shell/Transfers.tsx) zeichnet sie höchstens einmal je Sekunde neu.

import { getSyncProgress, type SyncProgress } from "../graph/progress";
import { graphWait, type GraphWait } from "../graph/http";
import { graphSync } from "../graph/boot";
import type { QueuedOp } from "../graph/queue";
import { itemOf, statusAus, zielVon } from "../graph/auftrag-hinweis";
import { dauer, grundVon, gruppiere, type Auftrag, type AuftragGruppen, type AuftragZiel } from "../graph/auftraege";
import { navigate, openProject } from "../store/nav";
import { Windowed } from "../ui/windowed";
import { lastLogReason, retryActivity, stalled, type Activity } from "../platform/activity";
import { grundAusFehler, grundAusStatus, type Hinweis, type HinweisBereich } from "../platform/hinweise";
import { grundText } from "../platform/hinweis-melden";
import type { Transfer } from "../platform/transfers";
import type { LiveRun } from "../store/automation-activity";
import { getState } from "../store/store";
import { fmtTime } from "../domain/dates";
import type { State } from "../domain/types";
import { auswege } from "../ui/Hinweis";
import { useMenu } from "../ui/menu";
import { MoreHorizontal } from "../ui/icons";
import { t } from "../i18n";
import "../i18n/aktivitaeten";
import "../i18n/hinweise";
import "./activity-details.css";

// ---------------------------------------------------------------- Texte (rein, getestet in activity-details.test.ts)

/** Dauer kurz: „12 s“, „3 min“, „1:05 h“ */
export const ago = dauer;

/** „08:12 · 3 min“ */
export const sinceText = (at: number, now: number) => t("ad.sinceValue", { time: fmtTime(new Date(at)), ago: ago(now - at) });

const AREAS = new Set(["organization", "team", "personal", "setup", "setupRoster", "time", "setupRival", "setupProposals", "mail", "sharedMailbox", "calendar", "timeCalendar", "contacts", "sharedContacts", "channels", "teamMembers", "planner", "todo", "chats", "onenote", "projectsDrive"]);
const UNITS: Record<string, "ad.unit.planner" | "ad.unit.channels" | "ad.unit.onenote" | "ad.unit.todo" | "ad.unit.folders"> = {
  planner: "ad.unit.planner",
  channels: "ad.unit.channels",
  onenote: "ad.unit.onenote",
  todo: "ad.unit.todo",
  projectsDrive: "ad.unit.folders",
};

/** Bereich des Abgleichs in Bürosprache („Planner-Aufgaben“, „Kalender von anna@…“) */
export function areaText(p: Pick<SyncProgress, "step" | "area">): string | undefined {
  if (p.step === "apply" || p.step === "save") return t(`ad.area.${p.step}`);
  const area = p.area ?? "";
  if (area.startsWith("calendar:")) return t("ad.area.calendarOf", { name: area.slice(9) });
  if (area.startsWith("projectFolder:")) return t("ad.area.projectFolder");
  if (area === "setupLost") return t("ad.area.setup");
  if (AREAS.has(area)) return t(`ad.area.${area}` as "ad.area.mail");
  return p.step ? t(`sync.step.${p.step}` as "sync.step.mail") : undefined;
}

/** Fortschritt im Bereich: „3/12 Projekte“, „1.234 Mails“ */
export function syncAmount(p: SyncProgress): string | undefined {
  const unit = UNITS[p.area ?? ""];
  if (p.total && unit) return t("ad.count", { done: Math.min(p.done ?? 0, p.total).toLocaleString(), total: p.total.toLocaleString(), unit: t(unit) });
  if (p.count !== undefined && (p.step === "mail" || p.step === "sharedMail")) return `${p.count.toLocaleString()} ${t("ad.unit.mails")}`;
  if (p.count !== undefined) return p.count.toLocaleString();
  return undefined;
}

/** Wartet etwas auf Microsoft 365? Neuversuch mit Status bzw. eine Antwort, die länger als 5 s ausbleibt */
export function m365Text(w: GraphWait, now: number): string | undefined {
  if (w.retry && w.retry.until > now) {
    const left = ago(w.retry.until - now);
    return w.retry.status ? t("ad.m365.retry", { status: w.retry.status, in: left }) : t("ad.m365.noAnswer", { in: left });
  }
  if (w.open && w.oldest && now - w.oldest >= 5000) return t("ad.m365.answer", { ago: ago(now - w.oldest) });
  return undefined;
}

/** Auftrag in Bürosprache („projekt.json schreiben“, „Kanal anlegen“) */
export function opLabel(kind: string): string {
  const key = `ad.op.${kind}` as "ad.op.other";
  const text = t(key);
  return text === key ? t("ad.op.other") : text;
}

/** Welche Aufträge gehören zu einer Aktivität (Warteschlange, Zuordnungen, Umzug der Einrichtung)? */
export function opFilter(a: Pick<Activity, "kind" | "key">): ((op: QueuedOp) => boolean) | null {
  if (a.kind === "queue") return () => true;
  if (a.kind === "links") return (o) => o.kind === "eventLink.set" || o.kind === "mailLink.set";
  if (a.kind === "setup") return (o) => o.kind === "doc.setup";
  return null;
}

// i18n-ignore (Bereichsschlüssel der Hinweise, kein Text)
const BEREICH: Record<Activity["kind"], HinweisBereich> = { sync: "abgleich", projects: "dateien", queue: "abgleich", update: "update", fulltext: "dateien", index: "dateien", links: "kalender", setup: "einrichtung" };

export interface Fact {
  label: string;
  value: string;
}

export interface Details {
  facts: Fact[];
  /** alle Aufträge an Microsoft 365 dieser Aktivität, gruppiert (graph/auftraege.ts) */
  queue?: AuftragGruppen;
  /** letzter Fehler mit Auswegen */
  hint?: Hinweis;
}

/** Was die aufgeklappte Aktivität zeigt (rein: Quellen werden übergeben) */
export function activityDetails(a: Activity, now: number, src: { sync: SyncProgress; wait: GraphWait; ops: QueuedOp[] | null; recent?: { op: QueuedOp; at: number; result: "done" | "failed"; text?: string }[]; state: State }): Details {
  const facts: Fact[] = [];
  const add = (label: string, value: string | undefined) => value && facts.push({ label, value });
  const filter = src.ops ? opFilter(a) : null;
  const groups = filter ? gruppiere({ ops: src.ops!, recent: src.recent }, src.state, now, filter) : undefined;
  const queue = groups && groups.laeuft.length + groups.wartet.length + groups.fertig.length ? groups : undefined;
  const isSync = a.key === "sync";
  // Schritt (· woran)
  let step: string | undefined;
  let amount: string | undefined;
  if (isSync && a.state === "running") {
    const area = areaText(src.sync);
    step = [area && t("ad.sync", { area }), src.sync.item].filter(Boolean).join(" · ") || undefined;
    amount = syncAmount(src.sync);
  } else if (queue) {
    // die Aufträge stehen darunter (läuft gerade, wartet, fertig): kein eigener Schritt
  } else if (a.kind === "projects") step = a.total ? t("ad.projects.read", { place: a.scope ?? "" }) : t("ad.projects.search");
  else if (a.kind === "index") step = t("ad.index");
  else if (a.kind === "fulltext") step = t("ad.fulltext");
  else if (a.kind === "update") step = t("ad.update");
  else if (a.key.startsWith("check:")) step = t("ad.check");
  if (a.step) step = [a.step, a.item].filter(Boolean).join(" · ");
  add(t("ad.step"), step);
  // Fortschritt nur, wo er mehr sagt als die Zeile darüber („n von m · %“): Teilfortschritt des Abgleichs, Ordner, Dateien
  if (!amount && a.kind === "projects" && a.total) amount = t("ad.count", { done: (a.done ?? 0).toLocaleString(), total: a.total.toLocaleString(), unit: t("ad.unit.folders") });
  else if (!amount && a.kind === "index" && a.done) amount = t("ad.files", { count: a.done });
  add(t("ad.progress"), amount);
  add(t("ad.since"), sinceText(a.startedAt, a.state === "running" ? now : (a.endedAt ?? now)));
  // Warten: bewusst (Grund der Arbeit) bzw. auf Microsoft 365
  if (a.state === "running") add(t("ad.waits"), a.waiting ? (a.waitingAt ? t("ad.waitingFor", { reason: a.waiting, ago: ago(now - a.waitingAt) }) : a.waiting) : isSync || queue || a.key.startsWith("check:") ? m365Text(src.wait, now) : undefined);
  // letzter Fehler: der Lauf selbst, ein hängender Auftrag bzw. die letzte Warnung des Bereichs
  const stuckOp = filter ? src.ops!.filter(filter).find((o) => !o.started && (o.paused || o.attempts > 0) && o.error) : undefined;
  const raw = a.state === "error" ? a.error : stuckOp?.error ?? (stalled(a, now) ? lastLogReason(a.logArea) : undefined) ?? a.note;
  let hint: Hinweis | undefined;
  if (raw) {
    const status = stuckOp ? statusAus(raw) : undefined;
    const g = status ? grundAusStatus(status) : grundAusFehler(raw);
    const z = stuckOp ? zielVon(src.state, stuckOp) : null;
    const item = stuckOp ? itemOf(src.state, stuckOp) : {};
    add(t("ad.error"), stuckOp ? grundVon(raw) : grundText(raw));
    hint = {
      id: `ad:${a.id}`,
      key: a.key,
      bereich: z?.bereich ?? BEREICH[a.kind],
      was: stuckOp ? opLabel(stuckOp.kind) : t(`activity.kind.${a.kind}` as "activity.kind.sync"),
      warum: stuckOp ? grundVon(raw) : grundText(raw),
      wer: g.wer,
      ...(z?.art ? { ziel: { art: z.art, ...item } } : {}),
      ...(a.canRetry ? { erneut: () => retryActivity(a.id) } : {}),
      // i18n-ignore (Protokoll, nicht für Nutzer)
      detail: `${a.key}: ${raw}`,
      seit: a.startedAt,
      at: a.endedAt ?? now,
      anzahl: 1,
    };
  }
  return { facts, queue, hint };
}

/** Übertragung (Download, Upload, Kopieren): Art, Ziel, seit wann, Fehler (Fortschritt steht schon in der Zeile) */
export function transferDetails(x: Transfer, now: number): Details {
  const facts: Fact[] = [];
  const add = (label: string, value: string | undefined) => value && facts.push({ label, value });
  add(t("ad.step"), t(`transfers.kind.${x.kind}` as "transfers.kind.download"));
  add(t("ad.target"), x.path);
  add(t("ad.since"), sinceText(x.startedAt, x.state === "running" ? now : (x.endedAt ?? now)));
  let hint: Hinweis | undefined;
  if (x.state === "error" && x.error) {
    add(t("ad.error"), grundText(x.error));
    hint = { id: `ad:${x.id}`, key: `transfer:${x.id}`, bereich: "dateien", was: x.name, warum: grundText(x.error), wer: grundAusFehler(x.error).wer, ...(x.path ? { ziel: { art: "datei" as const, name: x.name, pfad: x.path } } : {}), detail: `${x.kind}: ${x.error}`, seit: x.startedAt, at: x.endedAt ?? now, anzahl: 1 };
  }
  return { facts, hint };
}

/** Laufende Automation: worum, zuletzt getan, seit wann (Fortschritt beim Nachholen steht schon in der Zeile) */
export function liveRunDetails(x: LiveRun, now: number): Details {
  const facts: Fact[] = [];
  const add = (label: string, value: string | undefined) => value && facts.push({ label, value });
  add(t("ad.automation"), x.subject);
  add(t("ad.step"), x.step);
  add(t("ad.since"), sinceText(x.startedAt, now));
  return { facts };
}

// ---------------------------------------------------------------- Anzeige

function Auswege({ h, skipRetry }: { h: Hinweis; skipRetry?: boolean }) {
  const menu = useMenu();
  const all = auswege(h).filter((a) => !(skipRetry && a.key === "erneut"));
  const shown = all.slice(0, 2);
  const rest = all.slice(2);
  if (!all.length) return null;
  return (
    <span className="tr-actions ad-actions">
      {shown.map((a) => (
        <button key={a.key} type="button" className="app-btn is-ghost" onClick={() => void a.run()}>
          {a.label}
        </button>
      ))}
      {rest.length > 0 && (
        <button type="button" className="app-icon-btn ad-more" aria-haspopup="menu" aria-label={t("hw.aus.mehr")} data-tip={t("hw.aus.mehr")} onClick={(e) => menu.openBelow(e.currentTarget, rest.map((a) => ({ label: a.label, onSelect: () => void a.run() })), t("hw.aus.mehr"))}>
          <MoreHorizontal size={14} />
        </button>
      )}
      {menu.element}
    </span>
  );
}

/** Sprung zum Objekt eines Auftrags (Projekt + Reiter + Eintrag bzw. Bereich) */
export function springe(z: AuftragZiel) {
  if (z.projectId) openProject(z.projectId, { tab: z.tab, item: z.item ?? null });
  else navigate({ scope: z.scope ?? "personal", projectId: null, tab: z.tab, item: z.item ?? null });
}

type Zeile = { head: string; extra?: string } | Auftrag;

/** Alle Aufträge gruppiert: läuft gerade, wartet (Hängendes zuerst), fertig in den letzten Minuten; lange Listen scrollen */
function Auftraege({ g, now, onJump }: { g: AuftragGruppen; now: number; onJump?: () => void }) {
  const rows: Zeile[] = [];
  if (g.laeuft.length) rows.push({ head: t("ad.g.running") }, ...g.laeuft);
  if (g.wartet.length) rows.push({ head: t("ad.g.waiting"), extra: [t("ad.q.summary", { count: g.wartet.length }), g.haengen ? t("ad.g.stuck", { count: g.haengen }) : ""].filter(Boolean).join(" · ") }, ...g.wartet);
  if (g.fertig.length) rows.push({ head: t("ad.g.done") }, ...g.fertig);
  const render = (i: number) => {
    const r = rows[i]!;
    if ("head" in r)
      return (
        <li key={`h${r.head}`} className="ad-group">
          <span>{r.head}</span>
          {r.extra && <span>{r.extra}</span>}
        </li>
      );
    const jump = r.ziel;
    const body = (
      <>
        <span className="ad-op-name">
          <span className="app-ellipsis">{r.was}</span>
          <span className="ad-op-action">{r.aktion}</span>
        </span>
        <span className="ad-op-to app-ellipsis">{r.wohin}</span>
        <span className="ad-op-state">{[r.text, sinceText(r.seit, now)].join(" · ")}</span>
      </>
    );
    return (
      <li key={r.id} className={`ad-op is-${r.stand}${r.haengt ? " is-stuck" : ""}`}>
        {jump ? (
          <button type="button" className="ad-op-jump" title={r.was} onClick={() => (springe(jump), onJump?.())}>
            {body}
          </button>
        ) : (
          <div className="ad-op-jump is-static">{body}</div>
        )}
      </li>
    );
  };
  return (
    <div className="ad-queue">
      <ul className="ad-ops" aria-label={t("ad.orders")}>
        <Windowed count={rows.length} render={render} estimate={54} />
      </ul>
    </div>
  );
}

function DetailView({ d, skipRetry, now = Date.now(), onJump }: { d: Details; skipRetry?: boolean; now?: number; onJump?: () => void }) {
  return (
    // Klicks in den Details klappen die Zeile nicht zu (Sprünge, Auswege, Bildlauf)
    <div className="ad" onClick={(e) => e.stopPropagation()}>
      {d.facts.length > 0 && (
        <dl className="ad-facts">
          {d.facts.map((f) => (
            <div key={f.label} className="ad-fact">
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {d.hint && <Auswege h={d.hint} skipRetry={skipRetry} />}
      {d.queue && <Auftraege g={d.queue} now={now} onJump={onJump} />}
    </div>
  );
}

/** Aufgeklappte Aktivität; liest die Quellen bei jedem Zeichnen (die Liste zeichnet höchstens einmal je Sekunde) */
export function ActivityDetails({ a, now, onJump }: { a: Activity; now: number; onJump?: () => void }) {
  const q = graphSync()?.queue;
  const d = activityDetails(a, now, { sync: getSyncProgress(), wait: graphWait(), ops: q?.ops ?? null, recent: q?.recent, state: getState() });
  return <DetailView d={d} now={now} onJump={onJump} skipRetry={a.canRetry && (a.state === "error" || stalled(a, now))} />;
}

export function TransferDetails({ x, now }: { x: Transfer; now: number }) {
  return <DetailView d={transferDetails(x, now)} />;
}

export function LiveRunDetails({ x, now }: { x: LiveRun; now: number }) {
  return <DetailView d={liveRunDetails(x, now)} />;
}
