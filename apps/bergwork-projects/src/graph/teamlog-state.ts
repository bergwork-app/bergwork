// Team-Protokoll aus dem Zustand (Rückmeldung 23.11.2026: mehr protokollieren, wenn das Protokoll zur Ursache nicht reicht;
// interne Notiz team-protokoll). Drei Teile, alle ohne Namen, Betreffe, Pfade oder Inhalte – nur gekürzte
// Kennungen (platform/teamlog.ts `kurz`), Anzahlen und Gründe:
//
// 1. `[sitzung]` – wer bin ich, welche Einrichtung (Ort, Ursprung, beigetreten?), Hauptablage, Team und Rolle, Module
//    an/aus mit Quelle (Einrichtung/Lizenz/Standard), persönliche Schalter mit Quelle. Einmal vollständig, danach nur
//    Änderungen mit Auslöser (eigene Bedienung, Abgleich, anderes Fenster). So erklärt sich z. B. „Stempeluhr-Leiste
//    weg“: `stempeluhr an(Standard)→aus(eigene)`, Auslöser.
// 2. `[projekte]`/`[bucket]` – abgeleitete Projektgruppe (aktiv/wartet/erledigt) mit Wechsel und Auslöser
//    („Projekt springt nach Erledigt“), doppelte Buckets je Projekt.
// 3. `[datei]`/`[mitglied]`/`[aufgaben]` nach jedem Abgleich – welche geteilten Dateien mit welchem ETag gelesen, was
//    daraus übernommen wurde, welche Pläne lesbar waren, Aufgaben je Projekt. Beim ersten Abgleich der Sitzung der
//    ganze Stand, danach nur Geändertes (große Läufe: eine Zeile je ~150 Einträge, nicht eine je Datei).
//
// `scripts/log-vergleich.mjs` legt zwei Protokolle anhand dieser Zeilen nebeneinander.

// i18n-ignore-start (ganze Datei: Protokolltexte, nicht für Nutzer)
import type { ID, Project, State } from "../domain/types";
import type { ChangeSource } from "../store/store";
import type { DocPull, GraphSnapshot, ProjectsDrivePull } from "./pull";
import { MODULES } from "../domain/modules";
import { companyGroup, isOpenTask, openCountOf, ownTask, personalWhy, timeRunsIn } from "../domain/selectors";
import { whyLog } from "../domain/group-why";
import { openActivity, openWork } from "../domain/time";
import { canManageCompany } from "../domain/onboarding";
import { firstRunOf } from "../domain/firstrun";
import { joinReady } from "../domain/einrichtung";
import { companySetup } from "../domain/workspace";
import { currentAppVersion, newerDoc, type DocFile } from "../domain/doc-format";
import { getUpdateState } from "../platform/update-state";
import { appLog } from "../platform/applog";
import { etagKurz, etagWechsel, kurz, listLines } from "../platform/teamlog";

type Facts = Map<string, string>;
const yn = (b: unknown) => (b ? "ja" : "nein");

/** Ort der Einrichtung aus dem gemerkten Anker (`<driveId>/<itemId>`, `team:<id>`, `root:<driveId>`, `approot`) */
export function ankerOrt(anchor: string | undefined): string {
  if (!anchor) return "–";
  if (anchor.includes("/")) return `hauptablage:${kurz(anchor.split("/")[1])}`;
  if (anchor.startsWith("team:")) return `team:${kurz(anchor.slice(5))}`;
  if (anchor.startsWith("root:")) return `bibliothek:${kurz(anchor.slice(5))}`;
  return anchor === "approot" ? "app-ordner" : kurz(anchor);
}

/** Sitzungsangaben als Schlüssel → Wert (Werte ohne Leerzeichen, für `log-vergleich.mjs`) */
export function sessionFacts(s: State, env: { mode?: string } = {}): Facts {
  const out: Facts = new Map();
  const add = (k: string, v: unknown) => out.set(k, String(v ?? "–").replace(/\s+/g, "_") || "–");
  let upd: { channel?: string; currentVersion?: string } | undefined;
  try {
    upd = getUpdateState();
  } catch {
    upd = undefined;
  }
  add("version", currentAppVersion() || upd?.currentVersion || "entwicklung");
  add("kanal", upd?.channel || "–");
  if (env.mode) add("modus", env.mode);
  const g = s.graph;
  add("mandant", kurz(g?.account?.tenantId));
  add("ich", kurz(s.me));
  const me = s.people.find((p) => p.id === s.me);
  const setup = s.setup;
  const doc = g?.docs?.setup;
  // Einrichtung: gelesen? wo? wessen (Ursprung = Zeitpunkt des Anlegens, auf allen Geräten gleich)?
  add("einrichtung", doc ? kurz(doc.id) : "nicht-gelesen");
  add("einrichtung.ort", ankerOrt(doc?.extra?.anchor));
  add("einrichtung.ursprung", kurz(setup?.origin?.at));
  add("einrichtung.von", kurz(setup?.origin?.id));
  add("einrichtung.von-mir", yn(!!setup?.origin && !!me && (setup.origin.id === me.id || (!!me.email && setup.origin.email?.toLowerCase() === me.email.toLowerCase()))));
  add("einrichtung.abgeschlossen", yn(setup?.completedAt));
  const fr = firstRunOf(s);
  add("erststart", fr ? `${fr.path}:${fr.doneAt ? "fertig" : fr.skippedAt ? "uebersprungen" : "laeuft"}` : "–");
  add("wartet-auf-einrichtung", yn(s.personalSetup?.[s.me]?.waitingSince));
  let offer = false;
  try {
    offer = !!joinReady(s);
  } catch {
    offer = false;
  }
  add("beitritt-angeboten", yn(offer));
  add("verwalter", setup?.steward ? `${kurz(setup.steward.id || setup.steward.email)}(${setup.steward.via})` : "–");
  add("mitverwalter", setup?.coStewards?.length ?? 0);
  add("ich-verwalte", yn(canManageCompany(me, s)));
  // Team und Rolle darin
  add("team", kurz(setup?.teamId));
  add("team.quelle", setup?.teamSource ?? g?.docs?.team?.extra?.source ?? "–");
  add("team.gelesen", kurz(g?.docs?.team?.id));
  const roles = me?.msRoles ?? [];
  add("team.rolle", roles.includes("team-owner") ? "besitzer" : roles.includes("team-member") ? "mitglied" : "unbekannt");
  add("teams", g?.joinedTeams?.length ?? 0);
  // Hauptablage
  const st = companySetup(s).projectsStorage;
  add("hauptablage", st ? `${st.kind}:${kurz(st.driveId)}/${kurz(st.itemId)}` : "–");
  add("hauptablage.tiefe", setup?.projectDepth ?? 0);
  // Module mit Quelle (domain/modules.ts moduleOn: Einrichtung vor Lizenz, sonst an)
  for (const m of MODULES) {
    const own = setup?.modules?.[m];
    const lic = g?.available?.[m];
    add(`modul.${m}`, own !== undefined ? `${own ? "an" : "aus"}(Einrichtung)` : lic !== undefined ? `${lic ? "an" : "aus"}(Lizenz)` : "an(Standard)");
  }
  add("firmenpostfach", yn(s.company?.sharedMailboxId));
  add("projektmails-teilen", setup?.shareProjectMails === undefined ? "an(Standard)" : setup.shareProjectMails ? "an(Einrichtung)" : "aus(Einrichtung)");
  // persönliche Schalter mit Quelle (eigene Einstellung oder Standard, weil nie gespeichert)
  const ps = s.personalSetup?.[s.me];
  add("persoenlich", ps ? (ps.completedAt ? "ja(abgeschlossen)" : "ja(teilweise)") : "nein");
  const timeModule = setup?.modules?.time ?? g?.available?.time ?? true;
  add("stempeluhr", !timeModule ? "aus(Modul)" : ps?.timeTracking === undefined ? "an(Standard)" : ps.timeTracking ? "an(eigene)" : "aus(eigene)");
  add("zeitkalender", ps?.timeCalendar === undefined ? "–" : yn(ps.timeCalendar));
  add("ausgeblendet", ps?.hiddenTabs?.length ? ps.hiddenTabs.join("+") : "–");
  add("zahl", ps?.areaCount ?? "intake(Standard)");
  add("termine-zaehlen", ps?.eventCount ?? "day(Standard)");
  add("ueberordner", ps?.projectFolders?.length ?? 0);
  return out;
}

export const factsText = (f: Facts) => [...f.entries()].map(([k, v]) => `${k}=${v}`).join(" ");

const SOURCE: Record<ChangeSource, string> = { mutate: "eigene-bedienung", undo: "rueckgaengig", redo: "rueckgaengig", external: "abgleich", remote: "anderes-fenster", reset: "neubeginn" };

// ---------------------------------------------------------------- Projektgruppen und doppelte Buckets

interface ProjectStat {
  group: string;
  /** Gruppe unter „Meine“ (Seitenleiste: aktiv, wartet, geplant, erledigt …) */
  mine: string;
  /** Grund der Gruppe unter „Meine“ (`personalWhy`, dieselbe Quelle wie der Tooltip der Projektzeile) */
  mineWhy: string;
  /** Art des Grunds unter „Meine“ (`GroupWhy.why`) */
  mineKind: string;
  /** Zahl an der Projektzeile unter „Meine“ (`openCountOf` persönlich, gesamt); archiviert -1 */
  zahl: number;
  tasks: number;
  open: number;
  /** eigene Aufgaben (zählen für mich) gesamt/offen */
  own: number;
  ownOpen: number;
  /** als gelöscht markierte Aufgaben */
  deleted: number;
  /** eigene Uhr läuft im Projekt */
  clock: boolean;
  buckets: number;
  dup: string;
}

function projectStats(s: State): Map<ID, ProjectStat> {
  const out = new Map<ID, ProjectStat>();
  const tasks = new Map<ID, { n: number; open: number; own: number; ownOpen: number; deleted: number }>();
  for (const t of s.tasks) {
    if (!t.projectId) continue;
    const x = tasks.get(t.projectId) ?? { n: 0, open: 0, own: 0, ownOpen: 0, deleted: 0 };
    tasks.set(t.projectId, x);
    if (t.deleted) {
      x.deleted += 1;
      continue;
    }
    const open = isOpenTask(s, t);
    x.n += 1;
    if (open) x.open += 1;
    if (ownTask(s, t)) {
      x.own += 1;
      if (open) x.ownOpen += 1;
    }
  }
  const buckets = new Map<ID, { id: ID; name: string; graph?: string; unconfirmed?: boolean }[]>();
  for (const b of s.buckets) {
    const list = buckets.get(b.projectId) ?? [];
    list.push({ id: b.id, name: b.name.trim().toLowerCase(), graph: b.graph?.id, unconfirmed: b.unconfirmed });
    buckets.set(b.projectId, list);
  }
  for (const p of s.projects) {
    const list = buckets.get(p.id) ?? [];
    const byName = new Map<string, typeof list>();
    for (const b of list) byName.set(b.name, [...(byName.get(b.name) ?? []), b]);
    const dup = [...byName.values()]
      .filter((x) => x.length > 1)
      .map((x) => x.map((b) => `${kurz(b.id)}${b.graph ? `=${kurz(b.graph)}` : ":lokal"}${b.unconfirmed ? ":vorschlag" : ""}`).join("+"))
      .join(" ");
    const t = tasks.get(p.id) ?? { n: 0, open: 0, own: 0, ownOpen: 0, deleted: 0 };
    const why = p.archived ? null : personalWhy(s, p.id);
    out.set(p.id, { group: p.archived ? "archived" : companyGroup(s, p), mine: why?.group ?? "archived", mineWhy: why ? whyLog(why, kurz) : "", mineKind: why?.why ?? "", zahl: p.archived ? -1 : openCountOf(s, p.id, "personal").total, tasks: t.n, open: t.open, own: t.own, ownOpen: t.ownOpen, deleted: t.deleted, clock: !p.archived && timeRunsIn(s, p.id, s.me), buckets: list.length, dup });
  }
  return out;
}

/** Gründe, aus denen ein Projekt unter „Meine“ oben steht, ohne dass etwas zählt (Zahl 0 ist dann richtig) */
const ACTIVE_WITHOUT_COUNT = new Set(["open", "clock", "start"]);

/**
 * Zahl unter „Meine“ (#267, Rückmeldung 27.11.2026: die Zahl der offenen Punkte am Projekt fehlt):
 * wie viele Projekte im Hauptblock stehen, wie viele davon eine Zahl tragen, und für die ohne Zahl der Grund der Gruppe.
 * „unerwartet“ = Grund zählt eigentlich (eigene Aufgaben, Mails, Termin), Zahl trotzdem 0 – dann rechnen Gruppe und Zahl
 * auseinander; „start“ = Gruppe aus dem Startauszug (Mails noch nicht gelesen). Zusammen mit
 * `[projektleiste] gezeichnet` (shell/Sidebar.tsx) zeigt das, ob die Zahl im Zustand fehlt oder nur in der Leiste.
 */
function mineCountLine(stats: Map<ID, ProjectStat>): { head: string; ids: string[] } {
  let active = 0;
  let counted = 0;
  const missing = new Map<string, number>();
  const ids: string[] = [];
  for (const [id, x] of stats) {
    if (x.mine !== "active") continue;
    active += 1;
    if (x.zahl > 0) {
      counted += 1;
      continue;
    }
    const kind = ACTIVE_WITHOUT_COUNT.has(x.mineKind) ? x.mineKind : `unerwartet:${x.mineKind || "?"}`;
    missing.set(kind, (missing.get(kind) ?? 0) + 1);
    ids.push(`${kurz(id)}:${kind}`);
  }
  const why = [...missing].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  const head = `Zahl unter „Meine“: aktiv ${active}, mit Zahl ${counted}, ohne Zahl ${active - counted}${why ? ` [${why}]` : ""}`;
  return { head, ids };
}

/**
 * Gruppenwechsel mit Grund: Firmen-Gruppe und „Meine“-Gruppe alt→neu, dazu was sich geändert hat (eigene Aufgaben,
 * als gelöscht markiert, Uhr) – so lässt sich „Projekt nach Play unter Erledigt“ aus dem Protokoll belegen.
 */
function groupLine(id: ID, old: ProjectStat, x: ProjectStat): string {
  const why: string[] = [];
  if (old.clock !== x.clock) why.push(`Uhr ${old.clock ? "lief" : "stand"}→${x.clock ? "läuft" : "steht"}`);
  if (old.deleted !== x.deleted) why.push(`als gelöscht markiert ${old.deleted}→${x.deleted}`);
  if (old.own !== x.own || old.ownOpen !== x.ownOpen) why.push(`eigene Aufgaben ${old.own}→${x.own}, davon offen ${old.ownOpen}→${x.ownOpen}`);
  if (old.tasks !== x.tasks || old.open !== x.open) why.push(`Aufgaben ${old.tasks}→${x.tasks}, offen ${old.open}→${x.open}`);
  if (old.buckets !== x.buckets) why.push(`Buckets ${old.buckets}→${x.buckets}`);
  const groups = [old.group !== x.group ? `${old.group}→${x.group}` : "", old.mine !== x.mine ? `meine ${old.mine}→${x.mine} [${old.mineWhy} → ${x.mineWhy}]` : ""].filter(Boolean).join(", ");
  return `${kurz(id)} ${groups} (Grund: ${why.join("; ") || "Termine, Mails oder Tag"}; Aufgaben ${old.tasks}→${x.tasks}, offen ${old.open}→${x.open}, Buckets ${old.buckets}→${x.buckets})`;
}

/** Play, Pause, Stopp, Wechsel, Ein-/Ausstempeln der eigenen Uhr – nur gekürzte Projekt-/Aufgaben-IDs */
function logClock(prev: State, next: State, why: string) {
  const a0 = openActivity(prev);
  const a1 = openActivity(next);
  const w0 = openWork(prev);
  const w1 = openWork(next);
  const what = (a: { projectId: ID; taskId?: ID }) => `Projekt ${kurz(a.projectId)}${a.taskId ? ` Aufgabe ${kurz(a.taskId)}` : ""}`;
  // Arbeitszeit beendet: Pause oder Ausstempeln (steht am geschlossenen Intervall; ohne Dauer ist es entfernt)
  const how = w0 && !w1 ? (next.work.find((w) => w.id === w0.id)?.closedBy ?? (next.timerMemory ? "pause" : "out")) : undefined;
  const closed = how ? (how === "pause" ? "Pause (Arbeitszeit)" : "Ausstempeln") : "";
  let line = "";
  if (!a0 && a1) line = `Play ${what(a1)}`;
  else if (a0 && a1 && (a0.projectId !== a1.projectId || a0.taskId !== a1.taskId)) line = `Wechsel ${what(a0)} → ${what(a1)}`;
  else if (a0 && !a1) line = `${closed || (next.timerMemory ? "Pause" : "Stopp")} ${what(a0)}`;
  else if (!w0 && w1) line = "Einstempeln";
  else if (closed) line = closed;
  if (line) appLog("info", "uhr", `${line} (Auslöser ${why})`);
}

// ---------------------------------------------------------------- Wächter (Sitzung, Gruppen, Buckets)

export interface WatchStore {
  getState(): State;
  onStateChange(listener: (prev: State, next: State, source: ChangeSource) => void): () => void;
  getMode?(): string;
}

/**
 * Beobachtet den Zustand (gebündelt, 2 s nach der letzten relevanten Änderung) und schreibt Sitzungsangaben,
 * Gruppenwechsel und doppelte Buckets ins Protokoll. Liefert die Abmeldung.
 */
export function startTeamWatch(store: WatchStore, delayMs = 2000): () => void {
  let facts: Facts | null = null;
  let stats: Map<ID, ProjectStat> | null = null;
  let lastZahl = "";
  const sources = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    const why = [...sources].join("+") || "start";
    sources.clear();
    try {
      checkAll(store.getState(), why);
    } catch (error) {
      appLog("warn", "sitzung", `Protokoll der Sitzung gescheitert: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  };
  const checkAll = (s: State, why: string) => {
    const next = sessionFacts(s, { mode: store.getMode?.() });
    if (!facts) appLog("info", "sitzung", `Start: ${factsText(next)}`);
    else {
      const changed = [...next.entries()].filter(([k, v]) => facts!.get(k) !== v).map(([k, v]) => `${k} ${facts!.get(k) ?? "–"}→${v}`);
      if (changed.length) appLog("info", "sitzung", `geändert (Auslöser ${why}): ${changed.join(", ")}`);
    }
    facts = next;
    const now = projectStats(s);
    // Zahl unter „Meine“: am Start und bei jeder Änderung von Anzahl oder Gründen (#267)
    const zahl = mineCountLine(now);
    if (zahl.head !== lastZahl) {
      lastZahl = zahl.head;
      listLines("info", "projekte", zahl.head, zahl.ids.length ? zahl.ids : [], 40);
      if (!zahl.ids.length) appLog("info", "projekte", zahl.head);
    }
    if (!stats) {
      const count: Record<string, number> = {};
      for (const x of now.values()) count[x.group] = (count[x.group] ?? 0) + 1;
      appLog("info", "projekte", `Gruppen: ${Object.entries(count).map(([k, n]) => `${k} ${n}`).join(", ") || "keine Projekte"}`);
      listLines("warn", "bucket", "doppelte Buckets (gleicher Name) je Projekt", [...now.entries()].filter(([, x]) => x.dup).map(([id, x]) => `${kurz(id)}:[${x.dup}]`), 40);
    } else {
      const moved: string[] = [];
      const dups: string[] = [];
      for (const [id, x] of now) {
        const old = stats.get(id);
        if (!old) continue;
        if (old.group !== x.group || old.mine !== x.mine) moved.push(groupLine(id, old, x));
        if (old.dup !== x.dup) dups.push(x.dup ? `${kurz(id)}:[${x.dup}]` : `${kurz(id)}:keine-mehr`);
      }
      const added = [...now.keys()].filter((id) => !stats!.has(id));
      const gone = [...stats.keys()].filter((id) => !now.has(id));
      listLines("info", "projekte", `Gruppe geändert (Auslöser ${why})`, moved, 40);
      listLines("warn", "bucket", `doppelte Buckets geändert (Auslöser ${why})`, dups, 40);
      if (added.length || gone.length) appLog("info", "projekte", `${added.length} neu, ${gone.length} weg (Auslöser ${why})${added.length <= 20 && added.length ? `: neu ${added.map(kurz).join(" ")}` : ""}${gone.length <= 20 && gone.length ? `; weg ${gone.map(kurz).join(" ")}` : ""}`);
    }
    stats = now;
  };
  const off = store.onStateChange((prev, next, source) => {
    // Play/Pause/Stopp sofort (nicht gebündelt): der Zeitpunkt gegenüber Abgleich und Übertragungen zählt
    if (prev.activities !== next.activities || prev.work !== next.work)
      try {
        logClock(prev, next, SOURCE[source] ?? source);
      } catch {
        /* Protokoll darf nie stören */
      }
    const relevant = prev.setup !== next.setup || prev.personalSetup !== next.personalSetup || prev.graph !== next.graph || prev.tasks !== next.tasks || prev.buckets !== next.buckets || prev.projects !== next.projects || prev.people !== next.people || prev.company !== next.company || prev.activities !== next.activities || prev.work !== next.work || prev.mails !== next.mails || prev.events !== next.events;
    if (!relevant) return;
    sources.add(SOURCE[source] ?? source);
    timer ??= setTimeout(run, delayMs);
  });
  timer = setTimeout(run, 0);
  return () => {
    off();
    clearTimeout(timer);
    // ausstehende Prüfung gleich erledigen (Tests, Beenden)
    if (timer) run();
  };
}

// ---------------------------------------------------------------- nach jedem Abgleich: Dateien, Mitgliedschaft, Aufgaben

/** Gemerkter Stand eines Abgleichs (je `startGraphSync`): nur Geändertes wird erneut geschrieben */
export interface PullMemo {
  docs: Map<string, string>;
  tasks: Map<string, string>;
  first: boolean;
}

export const pullMemo = (): PullMemo => ({ docs: new Map(), tasks: new Map(), first: true });

const PROJECT_KEYS = ["ownerId", "memberIds", "roles", "variables", "archived", "templateId", "templateVersion", "links", "automations", "automationOverrides", "budget", "costCenter", "number", "icon", "iconColor", "emoji", "attachmentRule", "contactSuggestions", "groupId", "name"] as const;

function changedKeys(a: Project | undefined, b: Project | undefined): string[] {
  if (!a || !b) return a || b ? ["neu"] : [];
  return PROJECT_KEYS.filter((k) => JSON.stringify(a[k as keyof Project]) !== JSON.stringify(b[k as keyof Project]));
}

/** Eine einzelne geteilte Datei (einrichtung.json, einstellungen.json, zeiten.json) */
function singleDoc(seen: PullMemo, file: DocFile, ort: string, pull: DocPull | undefined, before: string | undefined, how: string) {
  if (!pull) return;
  const key = `${file}:${ort}`;
  const tag = etagKurz(pull.item.eTag);
  const known = seen.docs.get(key);
  if (known === tag && !pull.json) return;
  seen.docs.set(key, tag);
  const fmt = pull.json && typeof pull.json === "object" ? (pull.json as { format?: unknown; minApp?: unknown }) : undefined;
  const newer = pull.json ? newerDoc(pull.json, file) : null;
  appLog(newer ? "warn" : "info", "datei", `${file} ${ort} gelesen ETag ${etagWechsel(before, pull.item.eTag)}${pull.json ? `, Inhalt neu (Format ${String(fmt?.format ?? "?")}${fmt?.minApp ? `, minApp ${String(fmt.minApp)}` : ""})` : ", unverändert"}${newer ? `, neuere Fassung: ${newer.unreadable ? "nicht übernommen" : "nur gelesen"}` : pull.json ? `; ${how}` : ""}; zuletzt von ${kurz(pull.item.lastModifiedBy?.user?.id)}`);
}

/**
 * Nach dem Übernehmen eines Abgleichs: was wurde gelesen, mit welchem ETag, was davon übernommen (Schlüssel), welche
 * Pläne/Ordner waren nicht lesbar, Aufgaben je Projekt. `pending` = Einträge mit eigener Änderung unterwegs.
 */
export function logPullFacts(seen: PullMemo, snap: GraphSnapshot, before: State, after: State, pending: Set<ID>): void {
  const first = seen.first;
  seen.first = false;
  // --- Einrichtung und persönliche Dateien
  singleDoc(seen, "einrichtung.json", ankerOrt(snap.setupAnchor), snap.docs.setup, before.graph?.docs?.setup?.etag, pending.has("setup") ? "eigene Änderung wartet – nicht übernommen" : "übernommen"); // i18n-ignore (Dateiname)
  if (snap.setupLost) appLog("warn", "datei", `einrichtung.json am gemerkten Ort ${ankerOrt(before.graph?.docs?.setup?.extra?.anchor)} fehlt: ${snap.setupLost === "file" ? "nur die Datei" : "der Ordner"}`); // i18n-ignore (Dateiname)
  singleDoc(seen, "einstellungen.json", "app-ordner", snap.docs.personal, before.graph?.docs?.personal?.etag, pending.has("personal") ? "eigene Änderung wartet – nicht übernommen" : "übernommen je Feld"); // i18n-ignore (Dateiname)
  singleDoc(seen, "zeiten.json", "app-ordner", snap.docs.time, before.graph?.docs?.time?.etag, "übernommen (abgeschlossene Abschnitte gewinnen)"); // i18n-ignore (Dateiname)
  if (snap.proposals) appLog("info", "datei", `vorschlaege gelesen: ${snap.proposals.length}`);
  // --- Projektdateien je gelesenem Überordner
  const drives: ProjectsDrivePull[] = [snap.projectsDrive, ...(snap.personalDrives ?? [])].filter((d): d is ProjectsDrivePull => !!d);
  const projectOf = (s: State, folderId: string) => s.projects.find((p) => p.graph?.extra?.folderId === folderId);
  for (const d of drives) {
    const where = `ablage ${kurz(d.folderId)}`;
    let withDoc = 0;
    let fresh = 0;
    let waiting = 0;
    let newer = 0;
    const changes: string[] = [];
    const stand: string[] = [];
    for (const folder of d.folders) {
      const meta = d.metas[folder.id];
      if (!meta) continue;
      withDoc += 1;
      const tag = etagKurz(meta.item.eTag);
      const key = `projekt.json:${folder.id}`;
      if (seen.docs.get(key) !== tag) stand.push(`${kurz(folder.id)}@${tag}`);
      seen.docs.set(key, tag);
      if (!meta.json) continue;
      fresh += 1;
      const a = projectOf(before, folder.id);
      const b = projectOf(after, folder.id);
      if (newerDoc(meta.json, "projekt.json")) {
        newer += 1;
        changes.push(`${kurz(folder.id)}@${etagWechsel(a?.graph?.etag, meta.item.eTag)}:neuere-fassung`);
      } else if (b && pending.has(b.id)) {
        waiting += 1;
        changes.push(`${kurz(folder.id)}@${etagWechsel(a?.graph?.etag, meta.item.eTag)}:eigene-aenderung-unterwegs`);
      } else {
        const keys = changedKeys(a, b);
        const bk = (s: State) => (b ? s.buckets.filter((x) => x.projectId === b.id).length : 0);
        if (bk(before) !== bk(after)) keys.push(`buckets${bk(before)}→${bk(after)}`);
        changes.push(`${kurz(folder.id)}@${etagWechsel(a?.graph?.etag, meta.item.eTag)}:${keys.join(",") || "gleich"}`);
      }
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(d.unread?.length ? "warn" : "info", "datei", `projekt.json ${where}: ${d.folders.length} Ordner, ${withDoc} mit Datei, ${fresh} neu gelesen, ${withDoc - fresh} unverändert, ${waiting} mit eigener Änderung unterwegs (nicht übernommen), ${newer} von neuerer Fassung${d.unread?.length ? `; Gruppenordner nicht lesbar: ${d.unread.map(kurz).join(" ")}` : ""}`);
    listLines("info", "datei", `projekt.json ${where} neu gelesen (Ordner@ETag:übernommene Schlüssel)`, changes);
    listLines("info", "datei", `projekt.json ${where} ${first ? "Stand" : "Stand geändert"} (Ordner@ETag)`, stand);
    for (const [file, list] of [
      ["termine.json", d.links],
      ["mails.json", d.mailLinks],
    ] as const) {
      if (!list) continue;
      const entries = Object.entries(list);
      const changed: string[] = [];
      let missing = 0;
      for (const [folderId, raw] of entries) {
        if (!raw.item) {
          missing += 1;
          continue;
        }
        const tag = etagKurz(raw.item.eTag);
        const key = `${file}:${folderId}`;
        if (seen.docs.get(key) !== tag) changed.push(`${kurz(folderId)}@${tag}${raw.json && newerDoc(raw.json, file) ? ":neuere-fassung" : ""}`);
        seen.docs.set(key, tag);
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (first || changed.length) appLog("info", "datei", `${file} ${where}: ${entries.length} gelesen, ${missing} gibt es nicht, ${changed.length} ${first ? "Stand" : "geändert"}`);
      listLines("info", "datei", `${file} ${where} ${first ? "Stand" : "Stand geändert"} (Ordner@ETag)`, changed);
    }
    const mails = Object.entries(d.mails ?? {}).filter(([, m]) => m.index.json);
    if (mails.length) appLog("info", "datei", `index.json ${where}: ${mails.length} geteilte Mail-Listen neu gelesen (${mails.map(([id, m]) => `${kurz(id)}@${etagKurz(m.index.item.eTag)}`).slice(0, 40).join(" ")})`);
  }
  // --- Mitgliedschaft: Team, Pläne, Projekte, deren Plan nicht lesbar war
  const meGraph = after.people.find((p) => p.id === after.me)?.graph?.id;
  const member = snap.members?.find((m) => m.userId === meGraph);
  const team = snap.team ? `Team ${kurz(snap.team.id)} (${snap.team.source ?? "?"})` : "kein gemeinsames Team";
  const membership = !snap.team ? "" : snap.members ? (member ? `, Mitglied ja (${member.roles?.includes("owner") ? "Besitzer" : "Mitglied"}), ${snap.members.length} Mitglieder` : `, Mitglied NEIN laut Mitgliederliste (${snap.members.length} Mitglieder)`) : ", Mitgliederliste nicht gelesen";
  const planIds = new Set((snap.plans ?? []).map((p) => p.plan.id));
  const planTasks = (snap.plans ?? []).reduce((n, p) => n + p.tasks.length, 0);
  const planBuckets = (snap.plans ?? []).reduce((n, p) => n + p.buckets.length, 0);
  // Pläne reihum (graph/pull.ts): je Durchgang wird nur ein Teil gelesen – „nicht lesbar“ ist ein Plan erst, wenn er auch
  // nicht in der Liste der Gruppe steht (plansListed), sonst meldete jede Zeile alle gerade nicht gelesenen (Rückmeldung 26.11.)
  const listed = new Set(snap.plansListed ?? [...planIds]);
  const unreadPlans = snap.plans ? after.projects.filter((p) => !p.archived && p.graph?.extra?.planId && !listed.has(p.graph.extra.planId)) : [];
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(unreadPlans.length ? "warn" : "info", "mitglied", `${team}${membership}; Pläne ${snap.plans ? `${snap.plans.length} von ${listed.size} gelesen (${planBuckets} Buckets, ${planTasks} Aufgaben)` : "nicht gelesen"}; To-Do-Listen ${snap.todo ? snap.todo.length : "nicht gelesen"}${unreadPlans.length ? `; ${unreadPlans.length} Projekte mit Plan, der nicht unter den lesbaren ist (kein Mitglied der Gruppe/anderes Team?)` : ""}${snap.limited.length ? `; eingeschränkt: ${snap.limited.map((x) => x.replace(/:.*/, ":…")).join(", ")}` : ""}`);
  listLines("warn", "mitglied", "Plan nicht lesbar (Projekt→Plan)", unreadPlans.map((p) => `${kurz(p.id)}→${kurz(p.graph!.extra!.planId)}`), 60);
  // --- Aufgaben je Projekt (Gesamt/offen, Herkunft) – „Alle zeigt die Aufgaben von … nicht“ wird vergleichbar
  const perProject = new Map<ID, { n: number; open: number; planner: number; todo: number; local: number }>();
  for (const t of after.tasks) {
    if (t.deleted || !t.projectId) continue;
    const x = perProject.get(t.projectId) ?? { n: 0, open: 0, planner: 0, todo: 0, local: 0 };
    x.n += 1;
    if (isOpenTask(after, t)) x.open += 1;
    if (!t.graph) x.local += 1;
    else if (t.graph.extra?.todoListId) x.todo += 1;
    else x.planner += 1;
    perProject.set(t.projectId, x);
  }
  const taskLines: string[] = [];
  for (const p of after.projects) {
    const x = perProject.get(p.id) ?? { n: 0, open: 0, planner: 0, todo: 0, local: 0 };
    const text = `${x.n}/${x.open}${x.todo ? `,todo${x.todo}` : ""}${x.local ? `,lokal${x.local}` : ""}`;
    if (seen.tasks.get(p.id) !== text) taskLines.push(`${kurz(p.id)}:${text}`);
    seen.tasks.set(p.id, text);
  }
  const all = [...perProject.values()].reduce((a, x) => ({ n: a.n + x.n, open: a.open + x.open, planner: a.planner + x.planner, todo: a.todo + x.todo, local: a.local + x.local }), { n: 0, open: 0, planner: 0, todo: 0, local: 0 });
  const mine = after.tasks.filter((t) => !t.deleted && t.projectId && t.assigneeIds.includes(after.me)).length;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (first || taskLines.length) appLog("info", "aufgaben", `in Projekten ${all.n} (offen ${all.open}; Planner ${all.planner}, To Do ${all.todo}, noch lokal ${all.local}); mir zugewiesen ${mine}, anderen/niemandem ${all.n - mine}`);
  listLines("info", "aufgaben", `${first ? "Stand" : "Stand geändert"} je Projekt (gesamt/offen)`, taskLines);
}
// i18n-ignore-end
