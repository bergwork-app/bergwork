// Gemeinsame Projektwahl (Rückmeldung 22.11.2026; Rückmeldung: größter Hebel): Tippsuche mit der Suchform der App
// (domain/fold.ts: „muehlenhof“, „26014“), höchstens ein Vorschlag aus festen Daten mit sichtbarem „Warum“ (nie
// automatisch), „Zuletzt verwendet“ (store/recent.ts), dann alle Projekte. ↑/↓ wählt, Enter übernimmt.
// Eingesetzt beim Zuordnen von Mails, „Verschieben nach“, „Neu“ in Meine Aufgaben, Termin-Projekt und „Tätigkeit wählen“.
//   ProjectPickList    Liste für ein vorhandenes Popover (Aufgaben, Termin)
//   ProjectPickDialog  eigenes Fenster wie Strg K (store/projectPick.ts); am Handy der Zielwähler (TargetPicker)
// Mit `task` (openTaskPick): Aufgabe anlegen – Zuständige und Bucket als Chips unter der Suche (Rückmeldung 24.11.2026),
// ein Klick auf ein Projekt wählt es nur, Enter bzw. „Anlegen“ legt an.
// Nachgeladen – nicht im Startpfad.

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TargetPicker } from "@bergwork/schliff/touch/TargetPicker";
import { Check, Plus, Search, X } from "./icons";
import type { ID, Project, State } from "../domain/types";
import { compareProjects, isMyEvent } from "../domain/selectors";
import { openActivity } from "../domain/time";
import { projectSuggestion, type SuggestReason } from "../domain/mail-suggest";
import { fold, foldMatches, foldTerms } from "../domain/fold";
import { noteProjectUse, recentProjectIds } from "../store/recent";
import type { PickExtra, PickSuggestion, ProjectPickRequest, TaskPickMode } from "../store/projectPick";
import { getState, useAppState } from "../store/store";
import { initialTaskPick, TaskPickFields, type TaskPickValue } from "../features/tasks/TaskPickFields";
import { taskTarget } from "../domain/task-pick";
import { meldeAusserhalb } from "../features/tasks/assignHint";
import { ProjectIcon, useMobile } from "./primitives";
import { trapTab } from "./focusTrap";
import { t } from "../i18n";
import "../i18n/mobil";
import "../i18n/projektwahl";
import "../i18n/aufgabe-anlegen";
import "./projectPick.css";
import { portalFence } from "./portalFence";
import { aussenFreigeben } from "../domain/aussen-freigabe";

/** „Warum: …“ aus einzelnen Gründen (gleiche Form wie der Vorschlag beim Zuordnen von Mails) */
export const whyText = (reasons: string[]) => t("mobil.whyPrefix", { reasons: reasons.join(", ") });

/** Vorschlag beim Zuordnen einer Mail (domain/mail-suggest.ts: Rolle, Kontakt, frühere Mails des Absenders) */
export function mailSuggestion(s: State, conversationId: ID): PickSuggestion | null {
  const sug = projectSuggestion(s, conversationId);
  return sug ? { id: sug.projectId, why: reasonsWhy(sug.reasons) } : null;
}

export function reasonsWhy(reasons: SuggestReason[]): string {
  return whyText(reasons.map((r) => (r.kind === "role" ? t("mobil.whyRole", { name: r.name, role: r.role ?? "" }) : r.kind === "contact" ? t("mobil.whyContact", { name: r.name }) : t("mobil.whyHistory", { count: r.count ?? 1, name: r.name }))));
}

/**
 * Vorschlag aus dem, was gerade läuft (feste Daten): Projekt der laufenden Tätigkeit, sonst eines eigenen Termins, der
 * jetzt stattfindet. `skipActivity`: Tätigkeit wählen (die laufende ist dort schon das Jetzige).
 */
export function contextSuggestion(s: State, opts: { skipActivity?: boolean } = {}): PickSuggestion | null {
  const act = opts.skipActivity ? undefined : openActivity(s);
  if (act?.projectId) return { id: act.projectId, why: whyText([t("projektwahl.whyRunning")]) };
  const now = Date.now();
  const e = s.events.find((x) => x.projectId && !x.allDay && new Date(x.start).getTime() <= now && now < new Date(x.end).getTime() && isMyEvent(s, x));
  return e?.projectId ? { id: e.projectId, why: whyText([t("projektwahl.whyEventNow", { title: e.title })]) } : null;
}

/** Suchregel des Zielwählers am Handy: dieselbe Suchform wie überall (Name und Nummer) */
export const targetMatch = (x: { label: string; code?: string }, query: string) => foldMatches(foldTerms(query), x.code, x.label);

export interface ProjectPickProps {
  /** Kandidaten; ohne Angabe alle nicht archivierten */
  projects?: Project[];
  current?: ID | null;
  exclude?: ID[];
  suggestion?: PickSuggestion | null;
  onPick: (id: ID) => void;
  clear?: PickExtra;
  create?: PickExtra;
  task?: TaskPickMode;
}

/** Aufgabe anlegen: Ziel aus der Wahl (vor dem Anlegen neu gelesen), danach Hinweis für Zuständige außerhalb des Teams */
function createTask(mode: TaskPickMode, projectId: ID, v: TaskPickValue) {
  noteProjectUse(projectId);
  const target = taskTarget(getState(), projectId, v.bucket, v.assignees);
  const id = mode.onCreate(target);
  if (id) meldeAusserhalb(getState(), id, target.assigneeIds ?? []);
  // außenwirkung: Planner mailt den gewählten Zuständigen (außer mir) – Klick Zuweisen: Person im Aufgaben-Popup
  // ausdrücklich gewählt, Mail am Zuständigen-Chip angekündigt; Freigabe sofort (vor dem Übertragen), nur für diese
  // Aufgabe und diese Personen (#356)
  const me = getState().me;
  const an = (target.assigneeIds ?? []).filter((a) => a !== me);
  if (id && an.length) aussenFreigeben(id, { art: "assign", an });
}

const RECENT = 4;

function candidates(s: State, props: Pick<ProjectPickProps, "projects" | "exclude">): Project[] {
  const out = (props.projects ?? s.projects.filter((p) => !p.archived)).filter((p) => !props.exclude?.includes(p.id));
  return out.sort(compareProjects(s));
}

/** Treffer der Tippsuche: Name/Nummer beginnt mit dem Begriff zuerst, dann zuletzt verwendete, sonst Listenfolge */
export function rankHits(list: Project[], query: string, recent: ID[]): Project[] {
  const terms = foldTerms(query);
  if (!terms.length) return list;
  const scored: [Project, number][] = [];
  for (const p of list) {
    const name = fold(p.name);
    const num = fold(p.number ?? "");
    const hay = `${num}\u0000${name}`;
    if (!terms.every((x) => hay.includes(x))) continue;
    const starts = terms.some((x) => name.startsWith(x) || num.startsWith(x) || name.includes(` ${x}`));
    const r = recent.indexOf(p.id);
    scored.push([p, (starts ? 0 : 100) + (r >= 0 ? r : 50)]);
  }
  return scored.sort((a, b) => a[1] - b[1]).map(([p]) => p);
}

type Row =
  | { key: string; kind: "project"; project: Project; why?: string }
  | { key: string; kind: "extra"; extra: PickExtra; icon: "clear" | "create" }
  | { key: string; kind: "head"; label: string };

function useRows(props: ProjectPickProps, q: string): Row[] {
  return useMemo(() => {
    const s = getState();
    const list = candidates(s, props);
    const byId = new Map(list.map((p) => [p.id, p] as const));
    const recentIds = recentProjectIds();
    const rows: Row[] = [];
    if (q.trim()) {
      for (const p of rankHits(list, q, recentIds)) rows.push({ key: `h${p.id}`, kind: "project", project: p });
    } else {
      const sug = props.suggestion && props.suggestion.id !== props.current ? byId.get(props.suggestion.id) : undefined;
      if (sug) {
        rows.push({ key: "hs", kind: "head", label: t("mobil.pickSuggestion") });
        rows.push({ key: `s${sug.id}`, kind: "project", project: sug, why: props.suggestion!.why });
      }
      if (props.clear) rows.push({ key: "clear", kind: "extra", extra: props.clear, icon: "clear" });
      const recent = recentIds.map((id) => byId.get(id)).filter((p): p is Project => !!p && p.id !== sug?.id).slice(0, RECENT);
      if (recent.length) {
        rows.push({ key: "hr", kind: "head", label: t("mobil.pickRecent") });
        for (const p of recent) rows.push({ key: `r${p.id}`, kind: "project", project: p });
        rows.push({ key: "ha", kind: "head", label: t("mobil.pickAll") });
      }
      for (const p of list) rows.push({ key: `a${p.id}`, kind: "project", project: p });
    }
    if (props.create) rows.push({ key: "create", kind: "extra", extra: props.create, icon: "create" });
    return rows;
  }, [q, props.projects, props.exclude, props.suggestion, props.current, props.clear, props.create]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Liste mit Suchfeld (für ein vorhandenes Popover); `onDone` nach jeder Wahl */
export function ProjectPickList(props: ProjectPickProps & { autoFocus?: boolean; onDone?: () => void; placeholder?: string; onEscape?: () => void }) {
  const [q, setQ] = useState("");
  const rows = useRows(props, q);
  const choosable = rows.map((r, i) => (r.kind === "head" ? -1 : i)).filter((i) => i >= 0);
  // vorgewählt ist das erste Projekt, nicht „Tätigkeit beenden“/„Zuordnung lösen“ davor (Enter sofort soll wählen, nicht lösen);
  // beim Anlegen einer Aufgabe das jetzige Projekt (Mail schon zugeordnet, Kanal des Chats)
  const preset = props.task && props.current && !q ? choosable.findIndex((i) => { const r = rows[i]!; return r.kind === "project" && r.project.id === props.current; }) : -1;
  const firstProject = preset >= 0 ? preset : Math.max(0, choosable.findIndex((i) => rows[i]!.kind === "project"));
  const [cursor, setCursor] = useState(firstProject);
  const s = useAppState();
  const [task, setTask] = useState<TaskPickValue>(() => initialTaskPick(getState(), props.task?.assignees));
  useEffect(() => setCursor(firstProject), [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = choosable[Math.min(cursor, choosable.length - 1)] ?? -1;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-row="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const choose = (r: Row | undefined) => {
    if (!r || r.kind === "head") return;
    props.onDone?.();
    if (r.kind === "extra") return r.extra.run();
    if (props.task) return createTask(props.task, r.project.id, task);
    noteProjectUse(r.project.id);
    props.onPick(r.project.id);
  };
  const cursorRow = rows[at];
  const picked = cursorRow?.kind === "project" ? cursorRow.project : null;
  const search = useRef<HTMLInputElement>(null);
  return (
    <div className="pp">
      <label className="pp-search">
        <Search size={16} />
        <input
          ref={search}
          autoFocus={props.autoFocus ?? true}
          className="app-bare"
          value={q}
          placeholder={props.placeholder ?? t("mobil.pickSearch")}
          aria-label={props.placeholder ?? t("mobil.pickSearch")}
          aria-controls="pp-list"
          aria-activedescendant={at >= 0 ? `pp-row-${at}` : undefined}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(0, Math.min(choosable.length - 1, c + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(rows[at]);
            } else if (e.key === "Escape" && props.onEscape) {
              e.nativeEvent.stopImmediatePropagation();
              e.stopPropagation();
              props.onEscape();
            }
          }}
        />
      </label>
      {props.task && (
        <TaskPickFields
          s={s}
          projectId={picked?.id ?? null}
          value={task}
          onChange={setTask}
          onSubmit={() => picked && choose(cursorRow)}
          lead={picked ? <ProjectLead project={picked} onClick={() => search.current?.focus()} /> : null}
        />
      )}
      <div className="pp-list" id="pp-list" role="listbox" ref={list} aria-label={t("mobil.pickAll")}>
        {rows.map((r, i) => {
          if (r.kind === "head") return <div key={r.key} className="pp-head">{r.label}</div>;
          const on = i === at;
          // Aufgabe anlegen: Klick wählt das Projekt (Bucket folgt; Fokus bleibt in der Suche, Enter legt an), Doppelklick legt an
          const click = props.task && r.kind === "project" ? { onMouseDown: (e: ReactMouseEvent) => e.preventDefault(), onClick: () => setCursor(choosable.indexOf(i)), onDoubleClick: () => choose(r) } : { onClick: () => choose(r) };
          const mark = { id: `pp-row-${i}`, "data-row": i, role: "option", "aria-selected": on, tabIndex: -1, onMouseMove: props.task ? undefined : () => setCursor(choosable.indexOf(i)), ...click } as const;
          if (r.kind === "extra")
            return (
              <button key={r.key} type="button" className={`pp-row is-extra${on ? " is-cursor" : ""}`} {...mark}>
                <span className="pp-icon">{r.icon === "create" ? <Plus size={15} /> : <X size={15} />}</span>
                <span className="pp-name app-ellipsis">{r.extra.label}</span>
              </button>
            );
          const p = r.project;
          return (
            <button key={r.key} type="button" className={`pp-row${on ? " is-cursor" : ""}${r.why ? " is-suggest" : ""}`} {...mark}>
              <span className="pp-icon">
                <ProjectIcon project={p} size={16} />
              </span>
              <span className="pp-text">
                <span className="pp-name app-ellipsis">{p.name}</span>
                {r.why && <span className="pp-why">{r.why}</span>}
              </span>
              {p.number && <span className="pp-num app-num">{p.number}</span>}
              {p.id === props.current && <Check size={15} className="pp-check" aria-hidden />}
            </button>
          );
        })}
        {!rows.some((r) => r.kind === "project") && <div className="pp-none">{t("mobil.pickNone")}</div>}
      </div>
    </div>
  );
}

function requestProps(r: ProjectPickRequest): ProjectPickProps {
  const s = getState();
  const projects = r.projects ? r.projects.map((id) => s.projects.find((p) => p.id === id)).filter((p): p is Project => !!p) : undefined;
  return { projects, current: r.current, exclude: r.exclude, suggestion: r.suggestion === "context" || r.suggestion === "event" ? contextSuggestion(s, { skipActivity: r.suggestion === "event" }) : typeof r.suggestion === "object" ? mailSuggestion(s, r.suggestion.conversation) : (r.suggestion?.() ?? null), onPick: r.onPick, clear: r.clear, create: r.create, task: r.task };
}

/** Projekt der Wahl am Anfang der Chip-Zeile (Klick: zurück in die Suche) */
function ProjectLead({ project, onClick }: { project: Project; onClick: () => void }) {
  return (
    <button type="button" className="tp-lead" tabIndex={-1} onClick={onClick} data-tip={project.number || undefined}>
      <ProjectIcon project={project} size={14} />
      <span className="app-ellipsis">{project.name}</span>
    </button>
  );
}

/** Handy: Chips unter der Suche des Zielwählers; ein Tipp auf ein Projekt legt an (Bucket gleichen Namens bzw. Start) */
function MobileTaskFields({ projectId, value, onChange }: { projectId: ID | null; value: TaskPickValue; onChange: (v: TaskPickValue) => void }): ReactNode {
  const s = useAppState();
  return <TaskPickFields s={s} projectId={projectId} value={value} onChange={onChange} onSubmit={() => undefined} />;
}

/** Eigenes Fenster wie Strg K; am Handy der Zielwähler als Blatt */
export function ProjectPickDialog({ request, onClose }: { request: ProjectPickRequest; onClose: () => void }) {
  const mobile = useMobile();
  const props = useMemo(() => requestProps(request), [request]);
  const [task, setTask] = useState<TaskPickValue>(() => initialTaskPick(getState(), request.task?.assignees));
  if (mobile) {
    const s = getState();
    const targets = candidates(s, props).map((p) => ({ id: p.id, label: p.name, code: p.number || undefined, icon: <ProjectIcon project={p} size={20} /> }));
    return (
      <TargetPicker
        title={request.title}
        subtitle={request.subtitle}
        targets={targets}
        current={props.current ?? null}
        recent={recentProjectIds()}
        suggestion={props.suggestion}
        match={targetMatch}
        onPick={(id) => (props.task ? createTask(props.task, id, task) : (noteProjectUse(id), props.onPick(id)))}
        onClose={onClose}
        extra={props.task ? <MobileTaskFields projectId={props.current ?? props.suggestion?.id ?? null} value={task} onChange={setTask} /> : undefined}
        clear={props.clear}
        create={props.create}
        labels={{ search: t("mobil.pickSearch"), suggestion: t("mobil.pickSuggestion"), assign: props.task ? t("tp.create") : t("mobil.pickAssign"), recent: t("mobil.pickRecent"), all: t("mobil.pickAll"), none: t("mobil.pickNone") }}
      />
    );
  }
  return createPortal(
    <div className="app-dialog-backdrop" {...portalFence} onMouseDown={(e) => (e.stopPropagation(), e.target === e.currentTarget && onClose())}>
      <div
        className="palette pp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        // wie Strg K: Tab bleibt im Fenster (Zeilen sind nicht in der Tab-Folge, ↑/↓ wählt), Esc schließt nur das Fenster
        onKeyDown={(e) => {
          if (trapTab(e.nativeEvent, e.currentTarget)) return;
          if (e.key === "Escape") {
            e.nativeEvent.stopImmediatePropagation();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="pp-title">
          <strong className="app-ellipsis">{request.title}</strong>
          {request.subtitle && <span className="app-muted app-ellipsis">{request.subtitle}</span>}
        </div>
        <ProjectPickList {...props} onDone={onClose} onEscape={onClose} />
      </div>
    </div>,
    document.body,
  );
}
