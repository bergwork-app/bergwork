// Suche über alles (Strg K) – Projekte, Aufgaben, Mails, Dateien, Kontakte, Notizen, Termine, Befehle.
// Nachgeladen von CommandPalette.tsx (Suche und Index liegen nicht im Startpfad, scripts/bundle-budget.mjs).
//
// #246 (Rückmeldung 27.11.2026: das Suchfenster ist zu einfach für das, was es kann: zu viele Chips, nicht scrollbar,
// unklar, was wo in einer Datei gefunden wurde – „so gut wie möglich ausbauen …
// OHNE ZU CLUTTERN. MUSS SEHR HÜBSCH BLEIBEN“): mehr können, ruhiger wirken (Raycast/Spotlight/Linear). Was nicht
// gebraucht wird, bleibt unsichtbar: Bereich als schlichter Umschalter in der Suchzeile, Arten erst bei Treffern in
// mehreren Arten (mit Anzahl), je Treffer zwei Zeilen (Name; Projekt · Pfad bzw. Fundstelle), rechts höchstens ein
// Merkmal (Datum, Abstand). Rechts die Vorschau des markierten Treffers (nachgeladen, palettePeek.tsx), Aktionen erst
// auf → bzw. Rechtsklick.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../ui/nachladen";
import { createPortal } from "react-dom";
import { openShortcutHelp } from "./ShortcutHelp";
import { CalendarDays, CheckSquare, ChevronDown, Keyboard, Contact2, CornerDownLeft, File, FileSearch, Folder, FolderOpen, MapPin, LogIn, MessageSquare, Mail, NotebookPen, Plus, Search, Settings, User, Zap } from "../ui/icons";
import { getState, mutate } from "../store/store";
import { canOpenTabs, getListFilter, navigate, openInTab, openProject, openProjectInTab } from "../store/nav";
import { openDialog, setPalette } from "../store/ui";
import { clockIn } from "../domain/time";
import { fmtRelative } from "../domain/dates";
import { hasTerms, searchAll, searchTerms } from "../domain/search";
import { ProjectIcon, Segments, useMedia, useMobile } from "../ui/primitives";
import { getNav } from "../store/nav";
import "../i18n/mobil3";
import "./palette-mobile.css";
import "./palette.css";
import type { FileNode, ID, Project, State, TabId } from "../domain/types";
import { tabVisible } from "../domain/modules";
import { timeTrackingEnabled } from "../domain/onboarding";
import type { SearchKind } from "../domain/search";
import type { ContentHit } from "../features/files/contents/engine";
import type { CoordHit, CoordReading } from "../platform/types";
import { t } from "../i18n";
import { kbd } from "../i18n/keys";
import { warmSearch } from "../domain/search";
import { trapTab } from "../ui/focusTrap";
import { noteFileOpen, recentFiles, recentProjectIds } from "../store/recent";
import { rootById, rootLabel } from "../domain/files";
import "../i18n/projektwahl";
import { goTo, looksLikeLocation } from "../features/locate/looks";
import { locate } from "../domain/locate";
import { parseTeamsLink, threadTarget } from "../domain/teams-link";
import { ALL_MAX, FILTER_KINDS, PER_KIND, countLabel, foldGroups, nextFilter } from "./paletteGroups";
import { useMenu, type MenuEntry } from "../ui/menu";
import { copyText } from "../ui/clipboard";
import { spotAt } from "../features/files/contents/ContentsSection";
import "../i18n/suche";
import { peekTyped, takeTyped } from "./paletteTyped";

/** Reiter, den ein Treffer öffnet (ausgeblendet oder nicht genutzt: kein Treffer) */
const KIND_TAB: Record<SearchKind, TabId> = { project: "files", task: "tasks", mail: "mail", file: "files", contact: "contacts", person: "people", note: "notes", event: "calendar" };

const PalettePeek = nachladen("suche-vorschau", () => import("./palettePeek"));

/** Datei aus Strg K geöffnet: „Zuletzt geöffnete Dateien“ */
const noteOpened = (id: string) => {
  const s = getState();
  const node = s.files.find((f) => f.id === id);
  if (node) noteFileOpen(s, node);
};

/** Was die Vorschau rechts zeigt (palettePeek.tsx) */
export type Peek =
  | { type: "file"; nodeId?: ID; rootId?: ID; rel?: string; hit?: ContentHit; coord?: { hit: CoordHit; reading: CoordReading } }
  | { type: "mail" | "task" | "event" | "project" | "contact" | "person" | "note"; id: ID };

/** Zweite Zeile: wo der Treffer liegt bzw. warum er getroffen hat */
interface Sub {
  project?: Project;
  /** Bereich ohne Projekt (Meine Dateien, Downloads, Unternehmen …) */
  area?: string;
  /** Pfad ab Projektordner bzw. Bereich (gekürzt in der Mitte, voll im Tooltip) */
  path?: string;
  /** Fundstelle: markierte Teile (ungerade = Treffer) und Ort („S. 3, Z. 14“) */
  spot?: { parts: string[]; at: string };
  /** freier Text (Absender, Ort, System …) */
  text?: string;
}

export interface Result {
  id: string;
  group: string;
  icon: JSX.Element;
  title: string;
  hint?: string;
  sub?: Sub;
  /** rechts, dezent: Datum oder Abstand */
  meta?: string;
  peek?: Peek;
  run: () => void;
  /** Strg Enter, Strg+Klick, Mittelklick: in neuem Tab (Ort des Treffers, mit Reiter und Auswahl; Konzept 1.4) */
  tab?: (focus: boolean) => void;
  /** Art und Projekt des Treffers (Bereich und Arten filtern danach) */
  kind?: SearchKind;
  projectId?: string | null;
  /** Palette bleibt offen („Alle n“) */
  keep?: boolean;
  /** weitere Aktionen (→, Rechtsklick) */
  actions?: () => MenuEntry[];
}

// ---------------------------------------------------------------- Ort einer Datei

/** Projekt bzw. Bereich und Pfad ab Projektordner aus der Ablage (Ordner → Projekt, nichts aus Namen geraten) */
function placeOf(s: State, rootId: ID | undefined, rel: string | undefined): Pick<Sub, "project" | "area" | "path"> {
  const root = rootId ? rootById(s, rootId) : undefined;
  const folder = (rel ?? "").split("/").filter(Boolean).slice(0, -1).join(" › ");
  const project = root?.kind === "project" && root.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
  return project ? { project, path: folder || undefined } : { area: root ? rootLabel(s, root) : undefined, path: folder || undefined };
}

function placeOfNode(s: State, node: FileNode | undefined): Pick<Sub, "project" | "area" | "path"> {
  if (!node) return {};
  const names: string[] = [];
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  for (let p = node.parentId ? byId.get(node.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) names.unshift(p.name);
  return placeOf(s, node.rootId, [...names, node.name].join("/"));
}

/** „liegt drin“ bzw. „81 m daneben“, „1,2 km daneben“ */
export function distanceLabel(m: number): string {
  if (m <= 0) return t("suche.coordInside");
  if (m < 1000) return t("suche.coordNear", { m: Math.round(m) });
  return t("suche.coordNearKm", { km: (m / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) });
}

/** Textstelle um den ersten Suchbegriff (Mail, Notiz): markierte Teile wie bei Dateiinhalten */
function excerpt(text: string | undefined, words: string[]): string[] | undefined {
  if (!text || !words.length) return undefined;
  const flat = text.replace(/\s+/g, " ");
  const lower = flat.toLowerCase();
  let at = -1;
  let word = "";
  for (const w of words) {
    const i = lower.indexOf(w.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) (at = i), (word = w);
  }
  if (at < 0) return undefined;
  const start = Math.max(0, at - LEAD);
  const end = Math.min(flat.length, at + word.length + 90);
  return [`${start > 0 ? "…" : ""}${flat.slice(start, at)}`, flat.slice(at, at + word.length), `${flat.slice(at + word.length, end)}${end < flat.length ? "…" : ""}`];
}

/** Vortext vor dem Treffer in der Zeile: kurz, sonst schiebt er das Suchwort aus der Zeile */
const LEAD = 14;

/** Fundstelle (ungerade Teile = Treffer) mit kurzem Vortext */
function leadTrim(parts: string[]): string[] {
  const first = parts[0] ?? "";
  return first.length > LEAD ? [`…${first.slice(first.length - LEAD).trimStart()}`, ...parts.slice(1)] : parts;
}

/** Wörter der Eingabe (zum Hervorheben; Koordinaten und Pfade nicht) */
const wordsOf = (q: string) => (/^[\d\s.,;+-]+$/.test(q.trim()) ? [] : q.split(/\s+/).filter((w) => w.length >= 2));

// ---------------------------------------------------------------- Treffer

/**
 * Eingefügter Pfad oder Link (lokal, UNC, SharePoint/OneDrive, Teams, App-Pfad „Projekt\Ordner“): als erster Treffer
 * „Öffnen: …“ über denselben Weg wie Einfügen und Ziehen (features/locate). App-Pfade nur, wenn sie etwas treffen –
 * sonst wäre jede Suche mit „/“ ein Ort.
 */
function locationResult(s: State, q: string): Result | null {
  const raw = q.trim().replace(/^"(.*)"$/, "$1");
  if (!raw || /[\r\n]/.test(raw)) return null;
  const external = looksLikeLocation(raw);
  if (!external && !(/[\\/›]/.test(raw) && raw.split(/[\\/›]+/).filter((x) => x.trim()).length >= 2)) return null;
  const teams = parseTeamsLink(raw);
  let hint: string | undefined;
  if (teams?.kind === "thread") {
    const hit = threadTarget(s, teams);
    hint = hit ? (hit.channel.projectId ? s.projects.find((p) => p.id === hit.channel.projectId)?.name : undefined) ?? hit.channel.name : undefined;
  } else {
    const l = locate(s, teams?.url ?? raw);
    if (!external && (!l || l.kind === "outside" || l.kind === "shareLink")) return null;
    if (l?.kind === "project") hint = s.projects.find((p) => p.id === l.projectId)?.name;
    else if (l?.kind === "root") {
      const root = s.fileRoots.find((r) => r.id === l.rootId);
      hint = root ? rootLabel(s, root) : undefined;
    }
  }
  return { id: "locate", group: t("locate.group"), icon: teams?.kind === "thread" ? <MessageSquare size={16} /> : <FolderOpen size={16} />, title: t("locate.openPath", { path: raw }), sub: hint ? { text: hint } : undefined, run: () => void goTo(raw) };
}

function search(s: State, q: string, perKind = PER_KIND, kinds?: SearchKind[]): Result[] {
  const place = kinds ? null : locationResult(s, q);
  if (place) return [place, ...searchRest(s, q, perKind)];
  return searchRest(s, q, perKind, kinds);
}

/** Aktionen einer Datei (→, Rechtsklick) */
function fileActions(r: Pick<Result, "run" | "tab">, s: State, nodeId: ID | undefined, path: string, projectId: ID | undefined): () => MenuEntry[] {
  return () => {
    const node = nodeId ? s.files.find((f) => f.id === nodeId) : undefined;
    return [
      { label: t("common.open2"), onSelect: () => (setPalette(false), r.run()) },
      r.tab && canOpenTabs() ? { label: t("tabs.open"), onSelect: () => (setPalette(false), r.tab!(true)) } : null,
      node?.parentId ? { label: t("files.openFileLocation"), onSelect: () => (setPalette(false), navigate(projectId ? { projectId, tab: "files", item: node.parentId! } : { scope: "personal", tab: "files", item: node.parentId! })) } : null,
      projectId ? { label: t("suche.showProject"), onSelect: () => (setPalette(false), openProject(projectId)) } : null,
      { label: t("files.copyPath"), onSelect: () => void copyText(path) },
    ].filter(Boolean) as MenuEntry[];
  };
}

function searchRest(s: State, q: string, perKind = PER_KIND, kinds?: SearchKind[]): Result[] {
  const terms = searchTerms(q);
  const needle = terms.join(" ");
  const words = wordsOf(q);
  const hit = (...parts: (string | undefined)[]) => hasTerms(terms, ...parts);
  const out: Result[] = [];
  const actions: Result[] = [
    { id: "a-cset", group: t("shell.commands"), icon: <Settings size={16} />, title: t("common.companySettings"), run: () => openDialog({ type: "company-setup" }) },
    { id: "a-pset", group: t("shell.commands"), icon: <Settings size={16} />, title: t("common.mySettings"), run: () => openDialog({ type: "personal-setup" }) },
    { id: "a-new", group: t("shell.commands"), icon: <Plus size={16} />, title: t("common.newProject"), run: () => openDialog({ type: "new-project" }) },
    ...(timeTrackingEnabled(s) ? [{ id: "a-in", group: t("shell.commands"), icon: <LogIn size={16} />, title: t("shell.clockIn"), run: () => mutate(t("shell.clockedIn"), (d) => clockIn(d), { undoable: false }) }] : []),
    { id: "a-mail", group: t("shell.commands"), icon: <Mail size={16} />, title: t("common.inbox"), run: () => navigate({ scope: "personal", tab: "mail" }) },
    { id: "a-cal", group: t("shell.commands"), icon: <CalendarDays size={16} />, title: t("shell.myCalendar"), run: () => navigate({ scope: "personal", tab: "calendar" }) },
    { id: "a-keys", group: t("shell.commands"), icon: <Keyboard size={16} />, title: t("shell.keyboardShortcuts"), meta: kbd("Mod /"), run: openShortcutHelp },
  ];
  // ohne Eingabe keine Befehle (leerer Zustand: zuletzt geöffnet und eigene Projekte); getippt findet man sie
  if (!kinds && needle) out.push(...actions.filter((a) => hit(a.title) && (a.id !== "a-mail" || tabVisible(s, "mail")) && (a.id !== "a-cal" || tabVisible(s, "calendar"))));
  if (!needle && !kinds) return emptyResults(s);
  // Treffer aus derselben Suche wie die Schnittstelle (domain/search); hier Symbol, Ziel und die zweite Zeile
  const project = (id: string | undefined) => (id ? s.projects.find((p) => p.id === id) : undefined);
  for (const h of searchAll(s, q, needle ? { limit: perKind * 8, perKind, kinds } : { limit: perKind > PER_KIND + 1 ? 60 : 12, kinds })) {
    if (!tabVisible(s, KIND_TAB[h.kind])) continue;
    const open = (tab: TabId) => (h.projectId ? navigate({ projectId: h.projectId, tab, item: h.id }) : navigate({ scope: h.scope ?? "personal", tab, item: h.id }));
    // als Tab: der Ort des Treffers (ganzes Projekt bzw. Bereich, ein Ordner als Ordner-Tab), mit Reiter und Auswahl
    const where = h.kind === "project" ? { scope: getListFilter(), projectId: h.id } : h.projectId ? { scope: "personal" as const, projectId: h.projectId } : { scope: h.kind === "person" ? ("company" as const) : (h.scope ?? "personal"), projectId: null };
    const tab = (focus: boolean) =>
      void (h.kind === "project" ? openProjectInTab(h.id, { scope: getListFilter(), focus }) : h.kind === "file" && h.folder ? openInTab(where, { folder: true, item: h.id, focus }) : openInTab(where, { tab: KIND_TAB[h.kind], item: h.id, focus }));
    const base = { id: h.id, title: h.title, kind: h.kind, projectId: h.kind === "project" ? h.id : h.projectId, tab };
    const proj = project(h.projectId);
    if (h.kind === "project") {
      const p = project(h.id)!;
      out.push({ ...base, group: t("common.projects"), icon: <ProjectIcon project={p} />, sub: p.number ? { text: p.number } : undefined, peek: { type: "project", id: h.id }, run: () => openProject(h.id) });
    } else if (h.kind === "task") out.push({ ...base, group: t("common.tasks"), icon: <CheckSquare size={16} />, sub: { project: proj, area: proj ? undefined : h.hint }, peek: { type: "task", id: h.id }, run: () => open("tasks") });
    else if (h.kind === "mail") {
      const m = s.mails.find((x) => x.id === h.id);
      const parts = excerpt(m?.body, words);
      out.push({ ...base, group: t("shell.emails"), icon: <Mail size={16} />, sub: parts ? { text: h.hint, spot: { parts, at: "" } } : { text: h.hint }, meta: h.at ? fmtRelative(h.at) : undefined, peek: { type: "mail", id: h.id }, run: () => open("mail") });
    } else if (h.kind === "file") {
      const node = s.files.find((f) => f.id === h.id);
      const sub = placeOfNode(s, node);
      const r: Result = { ...base, group: t("common.files"), icon: h.folder ? <Folder size={16} /> : <File size={16} />, sub, peek: h.folder ? undefined : { type: "file", nodeId: h.id }, run: () => (noteOpened(h.id), open("files")) };
      r.actions = fileActions(r, s, h.id, [sub.project?.name ?? sub.area, sub.path, h.title].filter(Boolean).join(" › "), sub.project?.id);
      out.push(r);
    } else if (h.kind === "contact") out.push({ ...base, group: t("common.contacts"), icon: <Contact2 size={16} />, sub: h.hint ? { text: h.hint } : undefined, peek: { type: "contact", id: h.id }, run: () => navigate({ scope: "personal", tab: "contacts", item: h.id }) });
    else if (h.kind === "person") out.push({ ...base, group: t("common.employees"), icon: <User size={16} />, sub: h.hint ? { text: h.hint } : undefined, peek: { type: "person", id: h.id }, run: () => navigate({ scope: "company", tab: "people", item: h.id }) });
    else if (h.kind === "note") out.push({ ...base, group: t("common.notes"), icon: <NotebookPen size={16} />, sub: { project: proj, area: proj ? undefined : h.hint }, peek: { type: "note", id: h.id }, run: () => open("notes") });
    else out.push({ ...base, group: t("common.events"), icon: <CalendarDays size={16} />, sub: { project: proj, text: proj ? undefined : h.hint }, meta: h.at ? fmtRelative(h.at) : undefined, peek: { type: "event", id: h.id }, run: () => navigate({ scope: "personal", tab: "calendar", item: h.id }) });
  }
  return out;
}

const RECENT = 6;

/**
 * Ohne Eingabe (#246): nur „Zuletzt geöffnet“ (wenige, Dateien und Projekte gemischt) und die eigenen Projekte – keine
 * Befehle, keine Arten (VS Code Quick Open, Linear). Befehle findet man getippt.
 */
function emptyResults(s: State): Result[] {
  const recent: Result[] = [];
  const projects: Result[] = [];
  for (const id of recentProjectIds()) {
    const p = s.projects.find((x) => x.id === id);
    if (!p || p.archived) continue;
    projects.push({ id: `recent:${p.id}`, group: t("suche.recent"), icon: <ProjectIcon project={p} />, title: p.name, sub: p.number ? { text: p.number } : undefined, kind: "project", projectId: p.id, peek: { type: "project", id: p.id }, run: () => openProject(p.id), tab: (focus) => void openProjectInTab(p.id, { scope: getListFilter(), focus }) });
    if (projects.length >= RECENT) break;
  }
  const files: Result[] = [];
  if (tabVisible(s, "files")) {
    const list = recentFiles();
    const want = new Set(list.map((f) => f.id));
    const nodes = new Map(s.files.filter((f) => want.has(f.id)).map((f) => [f.id, f] as const));
    for (const f of list) {
      const node = nodes.get(f.id);
      // gelöscht bzw. nicht mehr im Zustand und ohne Index-Pfad: weglassen
      if (node?.trashedAt || (!node && !f.rel)) continue;
      const proj = f.projectId ? s.projects.find((p) => p.id === f.projectId) : undefined;
      if (f.projectId && !proj) continue;
      const place = node ? placeOfNode(s, node) : placeOf(s, f.rootId, f.rel);
      files.push({ id: `recent:${f.id}`, group: t("suche.recent"), icon: <File size={16} />, title: node?.name ?? f.name, sub: place, kind: "file", projectId: f.projectId ?? null, peek: { type: "file", nodeId: node?.id, rootId: f.rootId, rel: f.rel }, run: () => void import("./paletteFiles").then((m) => m.openRecentFile(f)) });
      if (files.length >= RECENT) break;
    }
  }
  // gemischt: Datei, Projekt, Datei … (ohne Zeitstempel ist das die ehrlichste Mischung)
  for (let i = 0; recent.length < RECENT && (i < files.length || i < projects.length); i += 1) {
    if (files[i]) recent.push(files[i]!);
    if (projects[i] && recent.length < RECENT) recent.push(projects[i]!);
  }
  const shown = new Set(recent.map((r) => r.projectId).filter(Boolean));
  const mine = s.projects
    .filter((p) => !p.archived && (p.ownerId === s.me || p.memberIds.includes(s.me)) && !shown.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }))
    .slice(0, 8)
    .map((p): Result => ({ id: `mine:${p.id}`, group: t("suche.myProjects"), icon: <ProjectIcon project={p} />, title: p.name, sub: p.number ? { text: p.number } : undefined, kind: "project", projectId: p.id, peek: { type: "project", id: p.id }, run: () => openProject(p.id), tab: (focus) => void openProjectInTab(p.id, { scope: getListFilter(), focus }) }));
  return [...recent, ...mine];
}

/** Treffer, die sofort gezeichnet werden (Fenster zeigt etwa 10) */
const FIRST = 20;

/** Handy: Reiter → Art, die die Suche vorwählt (sichtbar und abwählbar) */
const TAB_KIND: Partial<Record<TabId, SearchKind>> = { files: "file", mail: "mail", tasks: "task", calendar: "event", contacts: "contact", notes: "note", people: "person" };
const KIND_CHIPS: SearchKind[] = ["file", "mail", "task", "event", "contact", "note"];

// ---------------------------------------------------------------- Darstellung

/** Name mit hervorgehobenen Suchwörtern */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const rx = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  const parts = text.split(rx);
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

/** Pfad in der Mitte gekürzt: Anfang und letzter Ordner bleiben lesbar */
export function midEllipsis(path: string, max = 46): string {
  if (path.length <= max) return path;
  const keep = Math.floor((max - 1) / 2);
  return `${path.slice(0, keep).trimEnd()}…${path.slice(path.length - keep).trimStart()}`;
}

function SubLine({ sub, onProject }: { sub: Sub; onProject: (id: ID) => void }) {
  const bits: ReactNode[] = [];
  if (sub.project)
    bits.push(
      <span
        key="p"
        className="palette-proj"
        data-tip={sub.project.name}
        onClick={(e) => {
          e.stopPropagation();
          onProject(sub.project!.id);
        }}
      >
        <ProjectIcon project={sub.project} size={12} />
        <span className="app-ellipsis">{sub.project.name}</span>
      </span>,
    );
  else if (sub.area) bits.push(<span key="a" className="palette-area">{sub.area}</span>);
  if (sub.spot)
    bits.push(
      <span key="s" className="palette-spot">
        {sub.spot.parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
        {sub.spot.at && <span className="palette-spot-at">{sub.spot.at}</span>}
      </span>,
    );
  else if (sub.path)
    bits.push(
      <span key="d" className="palette-path" title={sub.path}>
        {midEllipsis(sub.path)}
      </span>,
    );
  if (sub.text && !sub.spot) bits.push(<span key="t" className="palette-path">{sub.text}</span>);
  else if (sub.text) bits.unshift(<span key="t" className="palette-from">{sub.text}</span>);
  return (
    <span className="palette-sub">
      {bits.map((b, i) => (
        <span key={i} className="palette-sub-part">
          {i > 0 && <span className="palette-dot" aria-hidden>·</span>}
          {b}
        </span>
      ))}
    </span>
  );
}

export default function Palette() {
  const mobile = useMobile();
  // Vorschau rechts nur mit genügend Breite (Popup ≥ 900 px); darunter weder Vorschau noch Platzhalter
  const wide = useMedia("(min-width: 1000px)") && !mobile;
  const nav = getNav();
  // Handy (Etappe 3): Bereich sichtbar und wählbar – Vorgabe ist der aktuelle Kontext und Reiter
  const [here, setHere] = useState(mobile && !!nav.projectId);
  const [only, setOnly] = useState<SearchKind | null>(mobile ? (TAB_KIND[nav.tab] ?? null) : null);
  // seit Strg K schon Getipptes (shell/paletteTyped.ts)
  const [q, setQ] = useState(peekTyped);
  const [index, setIndex] = useState(0);
  const menu = useMenu();
  // Tippen zuerst zeichnen, Treffer danach (große Datenmengen: die Taste wartet nicht auf die Suche). Gesucht wird erst
  // nach dem nächsten Bild – die Suche ist ein Block, der sonst vor dem Bild mit dem getippten Zeichen liefe; schnelles
  // Tippen sucht nur nach der letzten Eingabe
  const [deferred, setDeferred] = useState(q);
  useEffect(() => {
    if (deferred === q) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => setDeferred(q), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [q, deferred]);
  const words = useMemo(() => wordsOf(deferred), [deferred]);
  const base = useMemo(() => {
    // ohne Filter je Art einer mehr als gezeigt: so weiß die Liste, wo „Alle n“ hingehört
    const found = search(getState(), deferred, only ? ALL_MAX : here ? PER_KIND * 5 : PER_KIND * 4, only ? [only] : undefined);
    // Dateien vor Ordnern (sonst füllen gleichnamige Ordner aus fünf Projekten die Gruppe, die Dateien stehen dahinter)
    const all = [...found.filter((r) => r.kind !== "file" || r.peek), ...found.filter((r) => r.kind === "file" && !r.peek)];
    const sorted = all.sort((a, b) => (a.group === b.group ? 0 : found.findIndex((r) => r.group === a.group) - found.findIndex((r) => r.group === b.group)));
    return only || here ? sorted.filter((r) => (!only || r.kind === only) && (!here || r.projectId === nav.projectId)) : sorted;
  }, [deferred, only, here]); // eslint-disable-line react-hooks/exhaustive-deps
  // Desktop: Dateinamen aus dem Index, Treffer in Dateiinhalten und an Koordinaten, nachgeladen (shell/paletteFiles.ts)
  const withFiles = !only || only === "file";
  const [extra, setExtra] = useState<{ q: string; items: Result[] }>({ q: "", items: [] });
  useEffect(() => {
    const term = deferred.trim();
    if (term.length < 2 || !withFiles) return void setExtra({ q: "", items: [] });
    let live = true;
    const timer = setTimeout(() => {
      void import("./paletteFiles").then(({ paletteFiles, contentsGroup, openHitAt }) =>
        paletteFiles(
          term,
          only === "file" ? 50 : PER_KIND * 4,
          (found) => {
            const s = getState();
            const known = new Set(base.map((r) => r.id));
            const items = found
              .filter((f) => !f.nodeId || !known.has(f.nodeId) || !!f.hit)
              .map((f): Result => {
                const place = f.rootId ? placeOf(s, f.rootId, f.rel) : {};
                const spot = f.hit?.spots[0];
                const sub: Sub | undefined = f.query
                  ? { text: f.hint }
                  : f.coord
                    ? place
                    : spot
                      ? { project: place.project, area: place.area, spot: { parts: leadTrim(spot.parts), at: "" } }
                      : place;
                const r: Result = {
                  id: f.id,
                  group: f.group ?? (f.kind === "content" ? contentsGroup() : t("common.files")),
                  icon: f.kind === "folder" ? <Folder size={16} /> : f.kind === "content" ? <FileSearch size={16} /> : f.kind === "coord" ? <MapPin size={16} /> : <File size={16} />,
                  title: f.title,
                  sub,
                  meta: f.coord ? distanceLabel(f.coord.hit.distance) : spot ? spotAt(f.hit!, spot) || undefined : undefined,
                  peek: f.query || f.kind === "folder" ? undefined : { type: "file", nodeId: f.nodeId, rootId: f.rootId, rel: f.rel, hit: f.hit, coord: f.coord },
                  run: f.query ? () => setQ(f.query!) : f.hit ? () => void openHitAt(f.hit!, 0) : f.run,
                  keep: !!f.query,
                  kind: "file",
                  projectId: place.project?.id ?? null,
                };
                if (!f.query) r.actions = fileActions(r, s, f.nodeId, [place.project?.name ?? place.area, place.path, f.title].filter(Boolean).join(" › "), place.project?.id);
                return r;
              })
              // „Dieses Projekt“: auch Index-Treffer kennen ihr Projekt (Ablage des Projekts)
              .filter((r) => !here || r.keep || r.projectId === nav.projectId);
            setExtra({ q: deferred, items });
          },
          () => !live,
        ),
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [deferred, base, withFiles, only, here]); // eslint-disable-line react-hooks/exhaustive-deps
  const merged = useMemo(() => {
    if (extra.q !== deferred || !extra.items.length) return base;
    // Dateien aus dem Index hinter die Dateien der normalen Suche, Koordinaten und Inhalte ans Ende
    const files = extra.items.filter((r) => r.group === t("common.files"));
    const rest = extra.items.filter((r) => r.group !== t("common.files"));
    // ein Inhaltstreffer ersetzt den Namenstreffer derselben Datei (er sagt mehr: die Fundstelle)
    const withSpot = new Set(rest.flatMap((r) => (r.peek?.type === "file" && r.peek.nodeId ? [r.peek.nodeId] : [])));
    const kept = base.filter((r) => !(r.kind === "file" && withSpot.has(r.id)));
    const lastFile = kept.map((r) => r.group).lastIndexOf(t("common.files"));
    const at = lastFile >= 0 ? lastFile + 1 : kept.length;
    // Koordinaten zuerst, wenn die Eingabe eine ist (wie Karten-Apps: nächste oben)
    const coords = rest.filter((r) => r.id.startsWith("g:"));
    const others = rest.filter((r) => !coords.includes(r));
    return [...coords, ...kept.slice(0, at), ...files, ...kept.slice(at), ...others];
  }, [base, extra, deferred]);
  // Arten mit Treffern (Anzahl), nur wenn es mehr als eine gibt (#246: Filter erst, wenn gebraucht)
  const kinds = useMemo(() => {
    const n = new Map<SearchKind, number>();
    for (const r of merged) if (r.kind && !r.keep && !r.id.startsWith("more:")) n.set(r.kind, (n.get(r.kind) ?? 0) + 1);
    return FILTER_KINDS.filter((k) => n.has(k) && tabVisible(getState(), KIND_TAB[k])).map((k) => ({ kind: k, count: n.get(k)! }));
  }, [merged]);
  const [kindsSeen, setKindsSeen] = useState<typeof kinds>([]);
  // mit Filter bleiben die Arten der ungefilterten Suche stehen (sonst verschwände die Zeile beim ersten Tab)
  useEffect(() => {
    if (!only) setKindsSeen(kinds);
  }, [kinds, only]);
  const kindRow = only ? kindsSeen : kinds;
  const showKinds = !mobile && !!deferred.trim() && kindRow.length > 1;
  // ohne Filter: je Gruppe die ersten 5 und „Alle n“ (filtert auf die Art); mit Filter alles bis ALL_MAX
  const results = useMemo<Result[]>(() => {
    if (only || here || !deferred.trim()) return merged;
    const total = new Map<string, number>();
    for (const r of merged) if (r.kind && !r.id.startsWith("recent:")) total.set(r.group, (total.get(r.group) ?? 0) + 1);
    return foldGroups(merged).rows.map((r) =>
      "more" in r ? { id: `more:${r.group}`, group: r.group, icon: <ChevronDown size={16} />, title: t("suche.allN", { count: countLabel(total.get(r.group) ?? 0) }), keep: true, run: () => setOnly(r.more) } : r,
    );
  }, [merged, only, here, deferred]);
  const groupCount = useMemo(() => {
    const n = new Map<string, number>();
    if (only) for (const r of results) n.set(r.group, (n.get(r.group) ?? 0) + 1);
    return n;
  }, [results, only]);
  useEffect(() => void warmSearch(getState()), []);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setIndex(0), [q, only, here]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const run = (r?: Result, asTab?: { focus: boolean }) => {
    if (!r) return;
    // „Alle n“ filtert nur – Palette bleibt offen, kein Tab
    if (r.keep) return r.run();
    setPalette(false);
    if (asTab && r.tab && canOpenTabs()) r.tab(asTab.focus);
    else r.run();
  };
  // Eingabefeld hat den Fokus: Puffer übernehmen; Enter schon gedrückt, dann den ersten Treffer öffnen
  useLayoutEffect(() => {
    input.current?.focus();
    const typed = takeTyped();
    if (!typed) return;
    if (typed.text !== q) setQ(typed.text);
    if (typed.enter) run(search(getState(), typed.text)[0]);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const openActions = (r: Result | undefined, at?: { clientX: number; clientY: number }) => {
    if (!r?.actions) return false;
    const el = list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    if (at) menu.openAt(at, r.actions, t("suche.actions"));
    else if (el) menu.openBelow(el, r.actions, t("suche.actions"));
    return true;
  };
  // Je Taste zuerst nur die Treffer, die ins Fenster passen; die übrigen kurz danach im Leerlauf (bzw. sofort beim
  // Scrollen oder Weiterblättern mit den Pfeiltasten) – sonst wartet jede Taste auf 60 gezeichnete Zeilen
  const [complete, setComplete] = useState<Result[] | null>(null);
  useEffect(() => {
    if (results.length <= FIRST) return;
    const run = () => setComplete(results);
    if (typeof requestIdleCallback !== "function") return void setTimeout(run, 0);
    const id = requestIdleCallback(run, { timeout: 300 });
    return () => cancelIdleCallback(id);
  }, [results]);
  const showAll = complete === results || index >= FIRST - 4;
  const current = results[index];
  // Vorschau folgt der Markierung mit kurzer Pause (Pfeiltaste halten: nicht jede Datei laden)
  const [peek, setPeek] = useState<{ key: string; peek: Peek } | null>(null);
  useEffect(() => {
    if (!wide) return;
    const next = current?.peek ? { key: current.id, peek: current.peek } : null;
    const timer = setTimeout(() => setPeek(next), peek ? 120 : 0);
    return () => clearTimeout(timer);
  }, [current, wide]); // eslint-disable-line react-hooks/exhaustive-deps
  // Trefferliste nur neu bauen, wenn sich Treffer oder Auswahl ändern (nicht bei jeder Taste im Feld)
  const items = useMemo(() => {
    let lastGroup = "";
    return (showAll ? results : results.slice(0, FIRST)).map((r, i) => {
      const head = r.group !== lastGroup ? r.group : null;
      lastGroup = r.group;
      const more = r.id.startsWith("more:");
      return (
        <div key={`${r.group}-${r.id}`}>
          {head && (
            <div className="palette-group" data-count={groupCount.has(head) ? countLabel(groupCount.get(head)!) : undefined}>
              {head}
            </div>
          )}
          <button
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === index}
            data-index={i}
            className={`palette-item${i === index ? " is-on" : ""}${r.sub && !mobile ? " has-sub" : ""}${more ? " is-more" : ""}`}
            onMouseMove={() => setIndex(i)}
            onClick={(e) => run(r, e.ctrlKey || e.metaKey ? { focus: true } : undefined)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && r.tab && (e.preventDefault(), run(r, { focus: false }))}
            onContextMenu={(e) => {
              if (!r.actions) return;
              e.preventDefault();
              setIndex(i);
              openActions(r, e);
            }}
          >
            <span className="palette-icon">{r.icon}</span>
            <span className="palette-text">
              <span className="palette-title app-ellipsis">
                <Marked text={r.title} words={more ? [] : words} />
              </span>
              {r.sub && <SubLine sub={r.sub} onProject={(id) => (setPalette(false), openProject(id))} />}
            </span>
            {r.meta && <span className="palette-meta">{r.meta}</span>}
            {i === index && !mobile && !r.meta && <CornerDownLeft size={14} className="palette-enter" />}
          </button>
        </div>
      );
    });
  }, [results, index, showAll, mobile, groupCount, words]); // eslint-disable-line react-hooks/exhaustive-deps
  const scope = nav.projectId ? (
    <Segments
      label={t("mobil3.searchScope")}
      value={here ? "here" : "all"}
      onChange={(v) => {
        setHere(v === "here");
        input.current?.focus();
      }}
      options={[
        { value: "here", label: t("mobil3.thisProject") },
        { value: "all", label: t("suche.everywhere") },
      ]}
    />
  ) : null;
  return createPortal(
    <div className="app-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setPalette(false)}>
      <div className={`palette${mobile ? " is-mobile" : ""}${wide ? " is-wide" : ""}`} role="dialog" aria-modal="true" aria-label={t("common.search")} onKeyDown={(e) => trapTab(e.nativeEvent, e.currentTarget)}>
        <label className="palette-input">
          <Search size={18} />
          <input
            ref={input}
            autoFocus
            value={q}
            placeholder={t("shell.projectsEmailsFilesTasksContacts")}
            aria-label={t("shell.searchTerm")}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              const ring = mobile ? KIND_CHIPS : kindRow.map((k) => k.kind);
              const caretAtEnd = e.currentTarget.selectionStart === q.length && e.currentTarget.selectionEnd === q.length;
              // Tab/Umschalt+Tab wechselt die Art (Windows-Suche, Slack), Rücktaste im leeren Feld hebt den Filter auf
              if (e.key === "Tab" && !e.ctrlKey && !e.altKey && ring.length > 1) {
                e.preventDefault();
                e.stopPropagation();
                setOnly((o) => nextFilter(o, ring, e.shiftKey));
                setIndex(0);
              } else if (e.key === "Backspace" && !q && only) {
                e.preventDefault();
                setOnly(null);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "ArrowRight" && caretAtEnd && !e.shiftKey && openActions(current)) {
                // → am Ende der Eingabe: Aktionen des markierten Treffers (Raycast)
                e.preventDefault();
              } else if (e.key === "Enter") run(deferred === q ? results[index] : search(getState(), q)[0], e.ctrlKey || e.metaKey ? { focus: true } : undefined); // Treffer noch nicht nachgezogen: aktuelle Eingabe; Strg Enter: in neuem Tab
              else if (e.key === "Escape") {
                // nur die Palette schließen, nicht zugleich die offene Aufgabe/Mail/den Termin dahinter
                e.nativeEvent.stopImmediatePropagation();
                e.stopPropagation();
                setPalette(false);
              }
            }}
          />
          {!mobile && scope && <span className="palette-scope">{scope}</span>}
          {mobile && (
            <button type="button" className="palette-cancel" onClick={() => setPalette(false)}>
              {t("common.cancel")}
            </button>
          )}
        </label>
        {mobile && (
          <div className="palette-chips" role="group" aria-label={t("mobil3.searchScope")}>
            {nav.projectId && (
              <>
                <button type="button" aria-pressed={here} className={here ? "is-on" : undefined} onClick={() => setHere(true)}>
                  {t("mobil3.thisProject")}
                </button>
                <button type="button" aria-pressed={!here} className={!here ? "is-on" : undefined} onClick={() => setHere(false)}>
                  {t("suche.everywhere")}
                </button>
                <span className="palette-chips-sep" aria-hidden />
              </>
            )}
            <button type="button" aria-pressed={!only} className={!only ? "is-on" : undefined} onClick={() => setOnly(null)}>
              {t("mobil3.allKinds")}
            </button>
            {KIND_CHIPS.filter((k) => tabVisible(getState(), KIND_TAB[k])).map((k) => (
              <button key={k} type="button" aria-pressed={only === k} className={only === k ? "is-on" : undefined} onClick={() => setOnly(only === k ? null : k)}>
                {kindLabel(k)}
              </button>
            ))}
          </div>
        )}
        {showKinds && (
          // Optionsgruppe (ui/roving.ts): ←/→ wählen, die Wahl folgt dem Fokus; mit der Maus gewählt geht der Fokus
          // zurück ins Feld (weitertippen), mit der Tastatur bleibt er in der Zeile
          <div className="palette-kinds" role="radiogroup" aria-label={t("suche.kinds")}>
            <button type="button" role="radio" data-kind="all" aria-checked={!only} tabIndex={!only ? 0 : -1} className={!only ? "is-on" : undefined} onClick={(e) => (setOnly(null), e.detail > 0 && input.current?.focus())}>
              {t("mobil3.allKinds")}
            </button>
            {kindRow.map((k) => (
              <button key={k.kind} type="button" role="radio" data-kind={k.kind} aria-checked={only === k.kind} tabIndex={only === k.kind ? 0 : -1} className={only === k.kind ? "is-on" : undefined} onClick={(e) => (setOnly(k.kind), e.detail > 0 && input.current?.focus())}>
                {kindLabel(k.kind)}
                <span className="palette-kind-n">{countLabel(k.count, PER_KIND * 4)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="palette-body">
          <div className="palette-list" ref={list} role="listbox" aria-label={t("common.search")} onScroll={() => !showAll && setComplete(results)}>
            {items}
            {!results.length && (
              <div className="palette-empty">
                <Zap size={16} /> {t("common.noResults")}
              </div>
            )}
          </div>
          {wide && (
            <div className="palette-peek" aria-live="polite">
              {peek && (
                <PalettePeek key={peek.key} peek={peek.peek} words={words} onClose={() => setPalette(false)} />
              )}
            </div>
          )}
        </div>
        {menu.element}
      </div>
    </div>,
    document.body,
  );
}

const kindLabel = (k: SearchKind): string =>
  ({ file: t("common.files"), mail: t("shell.emails"), task: t("common.tasks"), event: t("common.events"), contact: t("common.contacts"), note: t("common.notes"), person: t("common.employees"), project: t("common.projects") })[k];
