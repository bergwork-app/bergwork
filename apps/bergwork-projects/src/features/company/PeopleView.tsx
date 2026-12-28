// Unternehmen › Mitarbeiter: Verzeichnis aus Microsoft 365, Detail mit Aufgaben, Projekten, Zeiten.

import { useMemo, useState } from "react";
import { CalendarDays, CheckSquare, Clock, FolderKanban, Mail, MessageSquare, Phone, Search, UserPlus } from "../../ui/icons";
import type { ViewProps } from "../registry";
import type { Person, Project, State } from "../../domain/types";
import { getMode, mutate, uid, useStateOf } from "../../store/store";
import { navigate, openItem, selectItem, usePaneNav } from "../../store/nav";
import { toast } from "../../store/ui";
import { isOpenTask, project } from "../../domain/selectors";
import { firstStart, openActivity, openWork, workTotal } from "../../domain/time";
import { reachOf } from "../../domain/insights";
import { addDays, fmtDuration, fmtTime, startOfDay, startOfWeek } from "../../domain/dates";
import { Avatar, Btn, Dialog, Empty, FormRow, IconBtn, PopupHead, ProjectIcon, ProjectTag, colorVar, projectColor, useMobile, useNow } from "../../ui/primitives";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import "../projects/projects.css";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { copyText } from "../../ui/clipboard";
import { startDrag } from "../../ui/dnd";
import { mergeRefs, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { sendToMenu } from "../dnd/targets";
import { requestCompose } from "../mail/outbox";
import { openAppLink } from "../m365/OpenIn";
import { teamsCall, teamsChatWith } from "../../domain/m365";
import { t as tr } from "../../i18n";
import { dateFormat } from "../../i18n/format";
import { onActivate } from "../../ui/keys";
import "../../i18n/ansichten";
import { employees, notJoined } from "../../domain/einrichtung";
import "../../i18n/einrichtung";

/**
 * Woraus die Ansicht rechnet (Liste und Einzelheiten): Abgleich, Dateien, Mails und Chat wecken sie nicht (#392). Neuer
 * Lesezugriff → hier ergänzen, PeopleView.abos.test.ts meldet fehlende. Was nur mit der Zeit wechselt, kommt über `useNow`.
 */
const BEREICHE = (s: State) => [s.people, s.projects, s.tasks, s.buckets, s.templates, s.events, s.work, s.activities, s.setup, s.graph?.roster, s.graph?.joined];

/** Offene Aufgaben je Person, in einem Durchgang */
function openTasksByPerson(s: State): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of s.tasks) {
    if (t.deleted || !t.assigneeIds.length || !isOpenTask(s, t)) continue;
    for (const id of new Set(t.assigneeIds)) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

export default function PeopleView({ item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate, selectItem, openItem } = usePaneNav();
  const s = useStateOf(BEREICHE);
  const menu = useMenu();
  // Rechtsklick auf einen Mitarbeiter (Outlook-Personenkarte): Mail, Chat, Anruf, Aufgaben, Senden an
  const personEntries = (p: Person): MenuEntry[] => [
    { label: tr("common.details"), onSelect: () => openItem(p.id) },
    "divider",
    !!p.email && { label: tr("common.writeEmail"), icon: <Mail size={16} />, onSelect: () => (requestCompose({ to: [{ name: p.name, email: p.email }] }), navigate({ scope: "personal", tab: "mail", item: null })) },
    p.id !== s.me && { label: tr("people.chatInTeams"), icon: <MessageSquare size={16} />, onSelect: () => openAppLink(teamsChatWith([p.email])) },
    p.id !== s.me && { label: tr("common.callInTeams"), icon: <Phone size={16} />, onSelect: () => openAppLink(teamsCall([p.email])) },
    { label: tr("people.showTasks"), icon: <CheckSquare size={16} />, onSelect: () => navigate({ scope: "company", tab: "tasks" }) },
    "divider",
    { label: tr("people.copyEmailAddress"), onSelect: () => copyText(p.email, tr("people.addressCopied")) },
    sendToMenu({ kind: "contact", items: [{ kind: "contact", id: p.id, title: p.name }] }, { exclude: ["contacts"] }),
  ];
  const now = useNow(30_000);
  const listScroll = useRememberedScroll("people:list");
  const toTop = useListJump();
  const mobile = useMobile();
  const [q, setQ] = useState("");
  const [invite, setInvite] = useState(false);
  const [width, setWidth, reset] = usePaneSize("people-list", 520, 320, 760);
  const selected = s.people.find((p) => p.id === item);
  // Ehemalige: Teamrollen bekannt, aber keine mehr (graph/map.ts) – ausgeblendet, bleiben für alte Einträge erhalten
  // in derselben Einrichtung dieselbe Liste (domain/einrichtung.ts `employees`); Ehemalige ausgeblendet, bleiben für alte Einträge
  const staff = employees(s);
  const formerCount = staff.former;
  const openTasks = useMemo(() => openTasksByPerson(s), [s.tasks, s.buckets, s.projects, s.templates, s.setup]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = staff.list.filter((p) => !q || `${p.name} ${p.title} ${p.email}`.toLowerCase().includes(q.toLowerCase()));

  const listPane = (
    <Pane width={selected && !mobile ? width : undefined} label={tr("common.employees")}>
      <div className="app-toolbar">
        <label className="app-search">
          <Search size={14} />
          <input value={q} placeholder={tr("common.search")} aria-label={tr("people.searchEmployees")} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="app-spacer" />
        {/* Im echten Betrieb kommen Mitarbeiter aus Microsoft 365 – erfundene Adressen erzeugten nur Dubletten */}
        {getMode() === "demo" && (
          <button type="button" className="app-btn" onClick={() => setInvite(true)}>
            <UserPlus size={15} /> {tr("common.add")}
          </button>
        )}
      </div>
      <div className="app-pane-body" ref={mergeRefs(listScroll, toTop.ref)}>
        {!q && s.signedIn && s.people.length <= 1 && (
          // Echter Betrieb: Kollegen kommen aus dem gemeinsamen Team (braucht die IT-Freigabe „Rollen aus dem Team“)
          // und aus Chats, Terminen und Mails mit der Firmendomäne – fehlt beides, sagen, woran es liegt
          <div className="app-callout is-blue" style={{ margin: 12 }}>
            <span data-tip={tr("people.onlyYouTip")}>{tr("people.onlyYouHint")}</span>
          </div>
        )}
        {list.map((p) => {
          const st = status(s, p, now);
          const open = openTasks.get(p.id) ?? 0;
          return (
            <div key={p.id} role="button" tabIndex={0} className={`pe-row${p.id === item ? " is-selected" : ""}`} onClick={() => openItem(p.id)} onKeyDown={onActivate(() => openItem(p.id))} onPointerDown={(e) => startDrag(e, () => ({ kind: "contact", items: [{ kind: "contact", id: p.id, title: p.name }] }))} onContextMenu={(e) => menu.openAt(e, personEntries(p), p.name)}>
              <span className="pe-avatar">
                <Avatar person={p} size={34} title={false} />
                {/* Stempeluhr, nicht Teams-Präsenz: Uhr-Symbol statt Punkt, nur wenn eingestempelt/abwesend (Audit Personen P3) */}
                {st.kind !== "off" && (
                  <span className={`pe-dot is-${st.kind} is-clock`} data-tip={st.kind === "working" ? tr("shell.clockedIn") : st.text}>
                    <Clock size={8} strokeWidth={3} />
                  </span>
                )}
              </span>
              <span className="pe-text">
                <span className="pe-name">
                  {p.name}
                  {p.id === s.me && <span className="app-tag is-quiet">{tr("people.me")}</span>}
                  {notJoined(s, p) && (
                    <span className="app-tag is-quiet" data-tip={tr("einr.people.notJoinedTip")}>
                      {tr("einr.people.notJoined")}
                    </span>
                  )}
                </span>
                <span className="app-secondary app-ellipsis">{p.title}</span>
              </span>
              <span className="pe-status app-secondary app-ellipsis">
                {st.project && <ProjectIcon project={st.project} size={13} />} {st.text}
              </span>
              <span className="pe-open app-num" data-tip={tr("common.openTasks")}>
                <CheckSquare size={13} /> {open}
              </span>
            </div>
          );
        })}
        {!list.length && <Empty>{tr("common.noResults")}</Empty>}
        {formerCount > 0 && <p className="app-muted pe-former">{tr("people.formerHidden", { count: formerCount })}</p>}
        {toTop.button}
      </div>
    </Pane>
  );

  return (
    <Panes>
      {(!mobile || !selected) && listPane}
      {selected && !mobile && <Divider label={tr("people.listWidth")} value={width} min={320} max={760} onChange={setWidth} onReset={reset} />}
      {selected && <PersonDetail s={s} p={selected} now={now} />}
      {invite && <InviteDialog onClose={() => setInvite(false)} />}
      {menu.element}
    </Panes>
  );
}

function status(s: State, p: Person, now: Date): { kind: "working" | "away" | "off"; text: string; project?: Project } {
  const act = openActivity(s, p.id);
  if (act) {
    const proj = project(s, act.projectId);
    return { kind: "working", text: proj ? proj.name : tr("people.working"), project: proj };
  }
  if (openWork(s, p.id)) return { kind: "working", text: tr("shell.clockedIn") };
  const today = s.events.find((e) => e.ownerId === p.id && e.allDay && new Date(e.start) <= now && new Date(e.end) >= now);
  if (today) return { kind: "away", text: today.title };
  return { kind: "off", text: tr("people.notClockedIn") };
}

function PersonDetail({ s, p, now }: { s: State; p: Person; now: Date }) {
  const detailScroll = useRememberedScroll(`person:${p.id}`);
  const week = startOfWeek(now);
  const weekTotal = workTotal(s, week, addDays(week, 7), now, p.id);
  const todayStart = firstStart(s, now, p.id);
  const tasks = s.tasks.filter((t) => !t.deleted && t.assigneeIds.includes(p.id) && isOpenTask(s, t));
  const projects = s.projects.filter((x) => !x.archived && (x.memberIds.includes(p.id) || x.ownerId === p.id));
  const events = s.events.filter((e) => e.ownerId === p.id && new Date(e.end) >= startOfDay(now)).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 5);
  const byProject = new Map<string, number>();
  for (const a of s.activities.filter((x) => x.userId === p.id && new Date(x.start) >= week)) byProject.set(a.projectId, (byProject.get(a.projectId) ?? 0) + ((a.end ? new Date(a.end) : now).getTime() - new Date(a.start).getTime()));
  const st = status(s, p, now);
  // Zeiten anderer nur mit ausdrücklicher Freigabe „je Person“ (docs/ZEITEN-ANALYTICS.md §4)
  const times = p.id === s.me || reachOf(s) === "people";
  return (
    <Pane className="app-peek" label={p.name}>
      <PopupHead
        className="app-peek-head"
        actions={
          <>
            {p.email && (
              // Mail an diese Person (vorher öffnete der Knopf nur den Posteingang, ohne Empfänger – Audit Personen P3)
              <a className="app-icon-btn" href={`mailto:${p.email}`} aria-label="Mail" data-tip={tr("common.writeEmail")} onClick={(e) => { e.preventDefault(); requestCompose({ to: [{ name: p.name, email: p.email }] }); navigate({ scope: "personal", tab: "mail", item: null }); }}>
                <Mail size={16} />
              </a>
            )}
            {p.id !== s.me && !!p.email && <IconBtn label={tr("people.chatInTeams")} icon={<MessageSquare size={16} />} onClick={() => openAppLink(teamsChatWith([p.email]))} />}
            {p.phone && (
              <a className="app-icon-btn" href={`tel:${p.phone}`} aria-label={tr("common.call")} data-tip={tr("common.call")}>
                <Phone size={16} />
              </a>
            )}
          </>
        }
        close={{ onClick: () => selectItem(null) }}
      />
      <div className="app-peek-body" ref={detailScroll}>
        <Avatar person={p} size={56} title={false} />
        <h2 className="app-peek-title">{p.name}</h2>
        <div className="app-props">
          <span className="app-prop-label">{tr("common.position")}</span>
          <span className="app-prop-value">{p.title || <span className="app-muted">{tr("common.empty")}</span>}</span>
          <span className="app-prop-label">Mail</span>
          <span className="app-prop-value">{p.email || <span className="app-muted">{tr("common.empty")}</span>}</span>
          <span className="app-prop-label">{tr("common.phone")}</span>
          <span className="app-prop-value">{p.phone || <span className="app-muted">{tr("common.empty")}</span>}</span>
          <span className="app-prop-label">{tr("common.status")}</span>
          <span className="app-prop-value">
            <span className={`pe-dot is-${st.kind} is-inline`} /> {st.text}
            {todayStart && <span className="app-muted"> {tr("people.since")} {fmtTime(todayStart)}</span>}
          </span>
          {times && (
            <>
              <span className="app-prop-label">
                <Clock size={14} /> {tr("common.thisWeek")}
              </span>
              <span className="app-prop-value app-num">{fmtDuration(weekTotal)}</span>
            </>
          )}
        </div>

        {times && byProject.size > 0 && (
          <>
            <h3 className="tv-h">
              <Clock size={15} /> {tr("people.timeByProject")}
            </h3>
            <div className="pe-bars">
              {[...byProject.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([pid, ms]) => {
                  const proj = project(s, pid);
                  const max = Math.max(...byProject.values());
                  return (
                    <div key={pid} className="pe-bar">
                      <span className="app-ellipsis">
                        {proj && <ProjectIcon project={proj} size={13} />} {proj?.name}
                      </span>
                      <span className="pe-bar-track">
                        <span style={{ width: `${(ms / max) * 100}%`, background: proj ? colorVar(projectColor(proj)) : undefined }} />
                      </span>
                      <span className="app-num app-secondary">{fmtDuration(ms)}</span>
                    </div>
                  );
                })}
            </div>
          </>
        )}

        <h3 className="tv-h">
          <CheckSquare size={15} /> {tr("common.openTasks")} <span className="app-count">{tasks.length}</span>
        </h3>
        {tasks.map((t) => {
          const proj = project(s, t.projectId);
          return (
            <button key={t.id} type="button" className="app-row pe-task" onClick={() => navigate({ projectId: t.projectId, tab: "tasks", item: t.id })}>
              {proj && <ProjectIcon project={proj} size={14} />}
              <span className="app-ellipsis">{t.title}</span>
              <span className="app-muted app-ellipsis">{proj?.name}</span>
            </button>
          );
        })}

        <h3 className="tv-h">
          <FolderKanban size={15} /> {tr("common.projects")}
        </h3>
        <div className="np-buckets">
          {projects.map((x) => (
            <ProjectTag key={x.id} project={x} onClick={() => navigate({ projectId: x.id, scope: "company" })} />
          ))}
        </div>

        <h3 className="tv-h">
          <CalendarDays size={15} /> {tr("people.upcomingEvents")}
        </h3>
        {events.map((e) => (
          <div key={e.id} className="app-row pe-task">
            <span className="app-num app-secondary">{dateFormat({ weekday: "short", day: "numeric", month: "numeric" }).format(new Date(e.start))}</span>
            <span className="app-num app-muted">{e.allDay ? tr("common.allDay") : fmtTime(e.start)}</span>
            <span className="app-ellipsis">{e.title}</span>
          </div>
        ))}
        {!events.length && <span className="app-muted">{tr("common.none")}</span>}
      </div>
    </Pane>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const domain = useStateOf((s) => [s.company.domain]).company.domain;
  const email = `${name.trim().toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").split(/\s+/).join(".")}@${domain}`;
  const add = () => {
    if (!name.trim()) return;
    const id = uid("u");
    mutate(tr("people.employeeAdded"), (d) => {
      const initials = name.trim().split(/\s+/).map((x) => x[0]!.toUpperCase()).slice(0, 2).join("");
      d.people.push({ id, name: name.trim(), initials, email, title: title.trim() || tr("common.employees") });
      d.mailboxes.push({ id: `mb-${id}`, kind: "personal", ownerId: id, name: name.trim(), address: email });
      for (const [n, k] of [[tr("common.inbox"), "inbox"], [tr("common.drafts"), "drafts"], [tr("common.sent"), "sent"], [tr("common.archive"), "archive"], [tr("common.deletedItems"), "trash"], [tr("common.projects"), "projects"]] as const)
        d.mailFolders.push({ id: `mb-${id}:${k}`, mailboxId: `mb-${id}`, parentId: null, name: n, kind: k });
      d.fileRoots.push({ id: `root:personal:${id}`, kind: "personal", ownerId: id, label: tr("common.myFiles") });
      const general = d.channels.find((c) => c.id === "ch-general");
      if (general) general.memberIds.push(id);
    });
    onClose();
    selectItem(id);
    toast(tr("people.added", { name }));
  };
  return (
    <Dialog confirmDiscard
      title={tr("people.addEmployee")}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!name.trim()} onClick={add}>
            {tr("common.add")}
          </Btn>
        </>
      }
    >
      <FormRow label={tr("common.name")}>
        <input className="app-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
      </FormRow>
      <FormRow label={tr("common.position")}>
        <input className="app-input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </FormRow>
      <FormRow label={tr("common.microsoftAccount")}>
        <span className="app-secondary app-ellipsis">{name.trim() ? email : "—"}</span>
      </FormRow>
    </Dialog>
  );
}
