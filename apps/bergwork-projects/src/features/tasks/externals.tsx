// Externe Zuständige in der UI: Avatar mit dezentem Extern-Kennzeichen, gemeinsame Personenwahl (intern + Extern),
// Rückfrage beim Wechsel nach „wartet extern“ und die Liste „Aufgaben bei diesem Kontakt“ für die Kontaktseite.

import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Search } from "../../ui/icons";
import type { Contact, ID, Person, State, Task } from "../../domain/types";
import { isCompleted, project, projectTitle, remindsOf } from "../../domain/selectors";
import { toggleAssignee } from "../../domain/tasks";
import { contactLabel, externalCandidates, externalsOf, isPrivateOrg, toggleExternal, wantsExternal } from "../../domain/tasks-external";
import { getState, mutate, useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, Checkbox, ProjectIcon } from "../../ui/primitives";
import { statusIconEl, statusTagClass } from "../../ui/statusIcons";
import type { MenuEntry } from "../../ui/menu";
import { dueState, fmtDue, usePopover } from "./pickers";
import { toggleDone } from "./actions";
import { t as tr } from "../../i18n";

import { DoneCheck } from "./DoneCheck";

import { aussenFreigeben } from "../../domain/aussen-freigabe";
import { MailMark } from "../../ui/mailMark";

// ---------------------------------------------------------------- Darstellung

/** Avatar eines Externen: gestrichelter Ring statt Fläche – auf einen Blick „nicht bei uns“ */
export function ExtAvatar({ contact, size = 22, title = false }: { contact: Pick<Contact, "name" | "organization">; size?: number; title?: boolean }) {
  return (
    <span className="tk-ext-av" style={{ width: size, height: size }} data-tip={title ? tr("tasks.external", { contactLabel: contactLabel(contact) }) : undefined}>
      <Avatar person={{ name: contact.name }} size={size} title={false} />
    </span>
  );
}

/** Zuständige als Stapel: erst intern, dann extern */
export function AssigneeStack({ people, externals, size = 22, max = 3 }: { people: Person[]; externals: Contact[]; size?: number; max?: number }) {
  const all = [...people.map((p) => ({ kind: "p" as const, p })), ...externals.map((c) => ({ kind: "c" as const, c }))];
  const shown = all.slice(0, max);
  return (
    <span className="app-avatar-stack tk-assignees">
      {shown.map((x) => (x.kind === "p" ? <Avatar key={x.p.id} person={x.p} size={size} title={false} /> : <ExtAvatar key={x.c.id} contact={x.c} size={size} />))}
      {all.length > max && (
        <span className="app-avatar is-more" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>
          +{all.length - max}
        </span>
      )}
    </span>
  );
}

export function assigneeTip(people: Person[], externals: Contact[]): string {
  return [...people.map((p) => p.name), ...externals.map((c) => `${contactLabel(c)} – extern`)].join(", ");
}

export function assigneesOf(s: State, t: Task): { people: Person[]; externals: Contact[] } {
  return { people: t.assigneeIds.map((id) => s.people.find((p) => p.id === id)).filter((x): x is Person => !!x), externals: externalsOf(s, t) };
}

// ---------------------------------------------------------------- Auswahl

/** Personenwahl für eine Aufgabe: Team oben, darunter eigener Abschnitt „Extern“ (Kontakte, Projektkontakte zuerst) */
/** Liest den Zustand selbst: das Popover hält die beim Öffnen erzeugte Render-Funktion, Haken müssen trotzdem live sein. */
export function AssigneePicker({ taskId, externalOnly }: { s?: State; taskId: ID; externalOnly?: boolean }) {
  const s = useAppState();
  const [q, setQ] = useState("");
  const t = s.tasks.find((x) => x.id === taskId);
  if (!t) return null;
  const needle = q.trim().toLowerCase();
  const people = externalOnly
    ? []
    : s.people.filter((p) => !needle || `${p.name} ${p.title} ${p.email}`.toLowerCase().includes(needle)).sort((a, b) => (a.id === s.me ? -1 : b.id === s.me ? 1 : 0));
  const ext = externalCandidates(s, t.projectId, t.externalIds ?? []);
  const hit = (c: Contact) => !needle || `${c.name} ${c.organization ?? ""} ${c.jobTitle ?? ""} ${c.emails.join(" ")}`.toLowerCase().includes(needle);
  const projectContacts = ext.project.filter(hit);
  // Ohne Suche: Projektkontakte und bereits Zugewiesene, der Rest erst beim Suchen (sonst endlose Liste)
  const others = ext.others.filter((c) => hit(c) && (needle || (t.externalIds ?? []).includes(c.id) || !projectContacts.length));
  const first = people[0] ? { kind: "p" as const, id: people[0].id } : (projectContacts[0] ?? others[0]) ? { kind: "c" as const, id: (projectContacts[0] ?? others[0])!.id } : null;

  const personRow = (p: Person) => {
    const on = t.assigneeIds.includes(p.id);
    const mail = !on && p.id !== s.me ? tr("tasks.assignMailTip", { name: p.name }) : undefined;
    return (
      <button
        key={p.id}
        type="button"
        className={`tk-pick-row${on ? " is-on" : ""}`}
        // ausdrücklich zugewiesen, Planner-Mail angekündigt (Mail-Zeichen ohne Hover, Tooltip, Screenreader #362): Freigabe (domain/aussen.ts)
        data-tip={mail}
        aria-description={mail}
        onClick={() => {
          // außenwirkung: Planner mailt der gewählten Person – ausdrücklich gewählt; Freigabe vor der Änderung, nur für sie (#356)
          if (!on && p.id !== s.me) aussenFreigeben(t.id, { art: "assign", an: [p.id] });
          mutate(tr("tasks.assignmentChanged"), (d) => toggleAssignee(d, t.id, p.id));
        }}
        aria-pressed={on}
      >
        <Avatar person={p} size={24} title={false} />
        <span className="tk-pick-text">
          <span className="app-ellipsis">{p.id === s.me ? tr("common.me", { name: p.name }) : p.name}</span>
          <span className="app-muted app-ellipsis">{p.title}</span>
        </span>
        {mail && <MailMark />}
        {on && <Check size={15} />}
      </button>
    );
  };
  const contactRow = (c: Contact) => {
    const on = (t.externalIds ?? []).includes(c.id);
    return (
      <button key={c.id} type="button" className={`tk-pick-row${on ? " is-on" : ""}`} onClick={() => mutate(on ? tr("tasks.externalRemoved") : tr("common.assignedExternally"), (d) => toggleExternal(d, t.id, c.id))} aria-pressed={on}>
        <ExtAvatar contact={c} size={24} />
        <span className="tk-pick-text">
          <span className="app-ellipsis">{c.name}</span>
          <span className="app-muted app-ellipsis">{[!isPrivateOrg(c.organization) ? c.organization : null, c.jobTitle].filter(Boolean).join(" · ") || tr("common.contact")}</span>
        </span>
        {on && <Check size={15} />}
      </button>
    );
  };

  return (
    <div className="tk-pick">
      <label className="tk-pick-search">
        <Search size={14} />
        <input
          autoFocus
          className="app-bare"
          placeholder={externalOnly ? tr("common.searchContacts") : tr("tasks.searchPeopleOrContacts")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !first) return;
            if (first.kind === "p") mutate(tr("tasks.assignmentChanged"), (d) => toggleAssignee(d, t.id, first.id));
            else mutate(tr("common.assignedExternally"), (d) => toggleExternal(d, t.id, first.id));
          }}
        />
      </label>
      <div className="tk-pick-list">
        {people.length > 0 && !externalOnly && <div className="tk-pick-group">{tr("common.team")}</div>}
        {people.map(personRow)}
        {(projectContacts.length > 0 || others.length > 0) && <div className="tk-pick-group">{tr("common.external")}</div>}
        {projectContacts.map(contactRow)}
        {projectContacts.length > 0 && others.length > 0 && <div className="tk-pick-sep" />}
        {others.map(contactRow)}
        {!people.length && !projectContacts.length && !others.length && <div className="tk-pick-empty">{tr("tasks.nobodyFound")}</div>}
      </div>
    </div>
  );
}

/** Untermenü „Extern“ für Aufgabenmenüs */
export function externalEntries(s: State, t: Task): MenuEntry[] {
  const ext = externalCandidates(s, t.projectId, t.externalIds ?? []);
  const entry = (c: Contact): MenuEntry => ({
    label: c.name,
    hint: !isPrivateOrg(c.organization) ? c.organization : undefined,
    checked: (t.externalIds ?? []).includes(c.id),
    keepOpen: true,
    onSelect: () => mutate(tr("tasks.assignmentChanged"), (d) => toggleExternal(d, t.id, c.id)),
  });
  const list = [...ext.project.map(entry), ...(ext.project.length && ext.others.length ? (["divider"] as MenuEntry[]) : []), ...ext.others.map(entry)];
  return list.length ? list : [{ label: tr("common.noContacts"), disabled: true }];
}

// ---------------------------------------------------------------- Rückfrage bei „wartet extern“

let pending: ID | null = null;
const listeners = new Set<() => void>();
const setPending = (id: ID | null) => {
  pending = id;
  for (const l of listeners) l();
};

/** Nach einem Statuswechsel aufrufen: liegt die Aufgabe jetzt in „wartet extern“ ohne Externen, wird gefragt bei wem */
export function offerExternal(taskId: ID) {
  if (wantsExternal(getState(), taskId)) setPending(taskId);
}

/** Popover „Bei wem liegt das?“ an der Karte/Zeile der Aufgabe; einmal in der Aufgabenansicht einbinden */
export function ExternalPrompt() {
  const id = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pending,
  );
  const pop = usePopover<ID>();
  const { open, close } = pop;
  useEffect(() => {
    if (!id) return;
    // nach dem Rendern der neuen Spalte an der Karte bzw. Zeile andocken
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-ext-anchor="${CSS.escape(id)}"]`) ?? document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
      const t = getState().tasks.find((x) => x.id === id);
      if (el && t) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        open(el, id, tr("tasks.whoHasIt"), 280);
      } else if (t) toast(tr("tasks.isNowIn", { title: t.title, status: getState().buckets.find((b) => b.id === t.bucketId)?.name ?? "" }), { label: tr("tasks.assignExternally"), run: () => navigate({ projectId: t.projectId, tab: "tasks", item: t.id }) });
      setPending(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [id, open, close]);
  return pop.render((taskId) => <ExternalAsk taskId={taskId} onDone={() => (close(), setPending(null))} />);
}

function ExternalAsk({ taskId, onDone }: { taskId: ID; onDone: () => void }) {
  const s = useAppState();
  const t = s.tasks.find((x) => x.id === taskId);
  if (!t) return null;
  return (
    <div className="tk-ext-ask">
      <div className="tk-ext-ask-head">
        <strong>{tr("tasks.whoHasIt")}</strong>
        <button type="button" className="app-btn is-ghost is-small" onClick={onDone}>
          {(t.externalIds ?? []).length ? tr("common.done") : tr("common.skip")}
        </button>
      </div>
      <AssigneePicker s={s} taskId={taskId} externalOnly />
    </div>
  );
}

// ---------------------------------------------------------------- Kontaktseite

/** „Aufgaben bei diesem Kontakt“ (nur lesend bis auf Erledigt-Haken); leer → nichts anzeigen */
export function ContactTasks({ s, contactId }: { s: State; contactId: ID }) {
  const [showDone, setShowDone] = useState(false);
  const all = s.tasks.filter((t) => !t.deleted && t.externalIds?.includes(contactId));
  if (!all.length) return null;
  const open = all.filter((t) => !isCompleted(s, t)).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  const done = all.filter((t) => isCompleted(s, t));
  const row = (t: Task) => {
    const p = project(s, t.projectId);
    const bucket = s.buckets.find((b) => b.id === t.bucketId);
    const done = isCompleted(s, t);
    const due = dueState(t.due, !remindsOf(s, t));
    return (
      <div key={t.id} className="app-row tk-contact-task" data-task-id={t.id}>
        <DoneCheck s={s} task={t} />
        <button type="button" className="tk-contact-task-title app-ellipsis" onClick={() => navigate({ projectId: t.projectId, tab: "tasks", item: t.id })}>
          {t.title}
        </button>
        {t.due && <span className={`tk-contact-task-due tk-due is-${due} app-num`}>{fmtDue(t.due)}</span>}
        {bucket && (
          <span className={statusTagClass(bucket)}>
            {statusIconEl(bucket, 12, false)}
            <span className="app-ellipsis">{bucket.name}</span>
          </span>
        )}
        {p && (
          <span className="tk-contact-task-project" data-tip={`${projectTitle(p, s)}`}>
            <ProjectIcon project={p} size={14} />
          </span>
        )}
      </div>
    );
  };
  return (
    <section className="ct-section tk-contact-tasks">
      <div className="ct-section-head">
        <h2>{tr("tasks.tasksWithThisContact")}</h2>
        {open.length > 0 && <span className="app-count">{open.length}</span>}
      </div>
      {open.map(row)}
      {!open.length && <div className="ct-hint">{tr("common.nothingOpen")}</div>}
      {done.length > 0 && (
        <button type="button" className="tk-contact-task-more" onClick={() => setShowDone((v) => !v)}>
          {showDone ? tr("tasks.hideCompleted") : tr("tasks.done", { count: done.length })}
        </button>
      )}
      {showDone && done.map(row)}
    </section>
  );
}
