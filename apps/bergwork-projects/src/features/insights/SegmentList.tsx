// Zugrunde liegende Zeitsegmente einer Auswahl (Balken, Gruppe, Kennzahl): bearbeitbar wie im Kalender –
// Zeit, Projekt/Aufgabe, Leistung, abrechenbar, Abrechnungsstatus. Rechtsklick und „…“ zeigen dasselbe Menü,
// Mehrfachauswahl wirkt auf alle. Fremde Segmente: nur Abrechnungsangaben (Zeiten ändert die Person selbst).

import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { ActivityInterval, ID, State } from "../../domain/types";
import { ArrowLeft, CalendarDays, Check, CircleDollarSign, Download, ExternalLink, FolderKanban, MoreHorizontal, Pencil, Receipt, RotateCcw, Tag, Trash2, X } from "../../ui/icons";
import { mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { openAppLink } from "../../platform/external-link";
import { billingSetup, isBillable, isBilled, markBilled, markOpen, serviceType, setSegmentBillable, setSegmentService, setSegmentTitle } from "../../domain/billing";
import { setActivityTarget } from "../../domain/calendar";
import { activityOverlaps, deleteActivity, doubleCounted, moveActivity } from "../../domain/time";
import { warnOverlap } from "../calendar/commands";
import { addDays, dayKey, fmtDate, fmtDuration, fmtTime, fromDayKey, hhmm, shiftClock } from "../../domain/dates";
import { projectTitle } from "../../domain/selectors";
import { Avatar, Btn, Checkbox, Dialog, FormRow, IconBtn, PopupHead, InlineText, ProjectIcon, Tag as TagChip } from "../../ui/primitives";
import { LeerText } from "../../ui/Loading";
import { MenuButton, useMenu, type MenuEntry } from "../../ui/menu";
import { exportSegments, type ExportFormat } from "./export";
import { DateField, TimeField } from "../tasks/datefields";
import { t as tr } from "../../i18n";
import "../../i18n/einstellungen";
import { DetailBack } from "../../ui/detail";
import "../../i18n/ansichten";

const dur = (a: ActivityInterval, now: Date) => (a.end ? new Date(a.end).getTime() : now.getTime()) - new Date(a.start).getTime();

/**
 * `meetings`: Zeit aus Projektterminen (domain/termin-zeit.ts) – nicht in `s.activities`, nur lesen; geändert wird der
 * Termin im Kalender.
 */
export function SegmentList(props: { s: State; title: string; ids: ID[]; meetings?: ActivityInterval[]; hidden: number; now: Date; onClose: () => void; mobile: boolean; highlight?: ID | null; projectId?: ID | null }) {
  const { s, now } = props;
  const list = useMemo(() => {
    const ids = new Set(props.ids);
    return [...s.activities, ...(props.meetings ?? [])].filter((a) => ids.has(a.id)).sort((a, b) => b.start.localeCompare(a.start));
  }, [s.activities, props.ids, props.meetings]);
  const [sel, setSel] = useState<Set<ID>>(new Set());
  const [editing, setEditing] = useState<ActivityInterval | null>(null);
  const [invoiceFor, setInvoiceFor] = useState<ID[] | null>(null);
  const menu = useMenu();
  const total = list.reduce((n, a) => n + dur(a, now), 0);
  // Überschneidungen (#208): gegen alle Tätigkeiten derselben Personen, nicht nur die gelisteten (anderes Projekt zählt mit)
  const overlaps = useMemo(() => {
    if (!list.some((a) => !a.eventId)) return new Map<ID, number>();
    const users = new Set(list.map((a) => a.userId));
    const lo = Math.min(...list.map((a) => new Date(a.start).getTime()));
    const hi = Math.max(...list.map((a) => (a.end ? new Date(a.end) : now).getTime()));
    return activityOverlaps(s.activities.filter((a) => users.has(a.userId) && new Date(a.start).getTime() < hi && (a.end ? new Date(a.end) : now).getTime() > lo), now);
  }, [s.activities, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const doubled = useMemo(() => doubleCounted(list, now), [list]); // eslint-disable-line react-hooks/exhaustive-deps
  // Alle aus einem Projekt (Projektkontext oder Projektbalken): Projektname nicht in jeder Zeile wiederholen
  const sameProject = list.length && list.every((a) => a.projectId === list[0]!.projectId) ? list[0]!.projectId : props.projectId;
  const days = useMemo(() => {
    const m = new Map<string, ActivityInterval[]>();
    for (const a of list) m.set(dayKey(a.start), [...(m.get(dayKey(a.start)) ?? []), a]);
    return [...m.entries()];
  }, [list]);
  const selected = list.filter((a) => sel.has(a.id));
  const toggle = (id: ID, on: boolean) => setSel((x) => {
    const n = new Set(x);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  });

  const entries = (targets: ActivityInterval[]): MenuEntry[] => {
    // Termin: nur im Kalender zeigen bzw. in Outlook öffnen
    const meeting = targets.length === 1 && targets[0]!.eventId ? targets[0]! : undefined;
    if (meeting) {
      const ev = s.events.find((e) => e.id === meeting.eventId || e.id === meeting.eventId!.split("@")[0]);
      return [
        { label: tr("common.showInCalendar"), icon: <CalendarDays size={16} />, onSelect: () => navigate({ scope: "personal", projectId: null, tab: "calendar", item: meeting.eventId! }) },
        !!ev?.graph?.webUrl && { label: tr("common.openInOutlook"), icon: <ExternalLink size={16} />, opens: true, onSelect: () => openAppLink(ev.graph!.webUrl!) },
      ];
    }
    targets = targets.filter((a) => !a.eventId);
    const ids = targets.map((a) => a.id);
    const own = targets.every((a) => a.userId === s.me);
    // Stunden der Kollegen aus dem Projektordner (graph/hours-share.ts): nur lesen, auch Leistung und Abrechnung nicht
    const editable = targets.every((a) => !a.sharedFile);
    const single = targets.length === 1 ? targets[0]! : undefined;
    const svcs = billingSetup(s).serviceTypes.filter((x) => !x.archived);
    const n = targets.length > 1 ? ` (${targets.length})` : "";
    return [
      !!single && own && !!single.end && { label: tr("insights.editTime"), icon: <Pencil size={16} />, onSelect: () => setEditing(single) },
      own && {
        label: tr("common.assignProject"),
        icon: <FolderKanban size={16} />,
        items: s.projects
          .filter((p) => !p.archived)
          .map((p) => {
            const tasks = s.tasks.filter((t) => t.projectId === p.id && !t.deleted);
            const assign = (taskId?: ID) => {
              mutate(tr("insights.segmentAssigned"), (d) => {
                for (const id of ids) setActivityTarget(d, id, p.id, taskId);
              });
              toast(`${targets.length > 1 ? tr("insights.segments2", { count: targets.length }) : tr("insights.segment")} → ${p.name}`);
            };
            return {
              label: projectTitle(p, s),
              checked: targets.every((a) => a.projectId === p.id) || undefined,
              items: [{ label: tr("common.noTask"), onSelect: () => assign() }, "divider" as const, ...tasks.slice(0, 30).map((t) => ({ label: t.title, checked: (single?.taskId === t.id) || undefined, onSelect: () => assign(t.id) }))],
            };
          }),
      },
      editable && {
        label: tr("insights.service"),
        icon: <Tag size={16} />,
        items: [
          { label: tr("common.none"), checked: targets.every((a) => !a.serviceTypeId) || undefined, onSelect: () => mutate(tr("insights.serviceRemoved"), (d) => setSegmentService(d, ids, undefined)) },
          ...(svcs.length ? (["divider"] as const) : []),
          ...svcs.map((x) => ({ label: x.name, hint: x.code, checked: targets.every((a) => a.serviceTypeId === x.id) || undefined, onSelect: () => mutate(tr("insights.serviceSet"), (d) => setSegmentService(d, ids, x.id)) })),
        ],
      },
      editable && {
        label: tr("insights.billable"),
        icon: <CircleDollarSign size={16} />,
        items: [
          { label: tr("insights.yes"), checked: targets.every((a) => a.billable === true) || undefined, onSelect: () => mutate(tr("insights.billable"), (d) => setSegmentBillable(d, ids, true)) },
          { label: tr("insights.no"), checked: targets.every((a) => a.billable === false) || undefined, onSelect: () => mutate(tr("insights.notBillable"), (d) => setSegmentBillable(d, ids, false)) },
          { label: tr("insights.defaultServiceProject"), checked: targets.every((a) => a.billable === undefined) || undefined, onSelect: () => mutate(tr("insights.billableDefault"), (d) => setSegmentBillable(d, ids, undefined)) },
        ],
      },
      editable && targets.some((a) => !isBilled(a) && a.end && a.projectId) && { label: tr("insights.markAsBilled", { n }), icon: <Receipt size={16} />, onSelect: () => setInvoiceFor(ids) },
      editable && targets.some(isBilled) && { label: tr("insights.openAgain", { n }), icon: <RotateCcw size={16} />, onSelect: () => mutate(tr("insights.billingReverted"), (d) => markOpen(d, ids)) },
      "divider",
      single && own && { label: tr("common.showInCalendar"), icon: <CalendarDays size={16} />, onSelect: () => navigate({ scope: "personal", projectId: null, tab: "calendar", item: single.id }) },
      !!single?.graph?.webUrl && { label: tr("common.openInOutlook"), icon: <ExternalLink size={16} />, opens: true, onSelect: () => openAppLink(single.graph!.webUrl!) },
      own && targets.every((a) => a.end) && "divider",
      own &&
        targets.every((a) => a.end) && {
          label: tr("insights.delete", { n }),
          icon: <Trash2 size={16} />,
          danger: true,
          onSelect: () => {
            mutate(targets.length > 1 ? tr("insights.segmentsDeleted") : tr("insights.segmentDeleted"), (d) => {
              for (const id of ids) deleteActivity(d, id);
            });
            setSel(new Set());
            toast(targets.length > 1 ? tr("insights.segmentsDeleted2", { count: targets.length }) : tr("insights.segmentDeleted"));
          },
        },
    ];
  };

  const rowMenu = (e: ReactMouseEvent, a: ActivityInterval) => {
    const targets = sel.has(a.id) && sel.size > 1 ? selected : [a];
    menu.openAt(e, entries(targets), tr("insights.segment"));
  };

  const exportAs = (format: ExportFormat) => {
    const rows = exportSegments(s, selected.length ? selected : list, format, { from: list.length ? new Date(list.at(-1)!.start) : now, to: list.length ? addDays(new Date(list[0]!.start), 1) : now, name: props.title });
    toast(tr("insights.segmentsExported2", { count: rows }));
  };

  return (
    <div className="ins-seg">
      <PopupHead
        className="app-pane-head ins-seg-head"
        back={props.mobile && <DetailBack icon={<ArrowLeft size={16} />} onBack={props.onClose} />}
        title={<h3 className="app-ellipsis">{props.title}</h3>}
        actions={
          <>
            <span className="app-secondary app-num">{fmtDuration(total)}</span>
            {doubled > 0 && <TagChip color="orange">{tr("insights.doubleCounted", { hours: fmtDuration(doubled) })}</TagChip>}
            <MenuButton label={tr("insights.export")} entries={() => [{ label: "CSV (Excel)", onSelect: () => exportAs("csv") }, { label: tr("insights.excelWorkbookXlsx"), onSelect: () => exportAs("xlsx") }, { label: tr("insights.jsonInvoicingSoftware"), onSelect: () => exportAs("json") }]}>
              <Download size={16} />
            </MenuButton>
          </>
        }
        close={props.mobile ? undefined : { onClick: props.onClose }}
      />
      {selected.length > 0 && (
        <div className="ins-seg-bulk">
          <span className="app-num">{selected.length} {tr("insights.selected")}</span>
          <span className="app-spacer" />
          <Btn variant="ghost" onClick={(e) => menu.openBelow(e.currentTarget, entries(selected), tr("insights.selection"))}>
            {tr("common.edit")}
          </Btn>
          <IconBtn label={tr("common.clearSelection")} icon={<X size={16} />} onClick={() => setSel(new Set())} />
        </div>
      )}
      <div className="app-pane-body ins-seg-body">
        {days.map(([day, items]) => (
          <section key={day}>
            <div className="ins-seg-day">
              <span>{fmtDate(fromDayKey(day), { weekday: true, year: true })}</span>
              <span className="app-num">{fmtDuration(items.reduce((n, a) => n + dur(a, now), 0))}</span>
            </div>
            {items.map((a) => (
              <SegmentRow key={a.id} s={s} a={a} now={now} overlap={overlaps.get(a.id)} hideProject={!!sameProject && a.projectId === sameProject} selected={sel.has(a.id)} highlight={props.highlight === a.id} onSelect={(on) => toggle(a.id, on)} onMenu={(e) => rowMenu(e, a)} onEdit={() => a.userId === s.me && a.end && !a.eventId && setEditing(a)} />
            ))}
          </section>
        ))}
        {props.hidden > 0 && <div className="ins-seg-hidden app-muted">+ {props.hidden} {tr("insights.otherPeopleSSegmentsTotals")}</div>}
        {!list.length && !props.hidden && (
          <div className="ins-seg-hidden app-muted">
            <LeerText>{tr("insights.noSegments")}</LeerText>
          </div>
        )}
      </div>
      {menu.element}
      {editing && <EditTimeDialog a={editing} onClose={() => setEditing(null)} />}
      {invoiceFor && <InvoiceDialog s={s} ids={invoiceFor} onClose={() => setInvoiceFor(null)} onDone={() => setSel(new Set())} />}
    </div>
  );
}

function SegmentRow(props: { s: State; a: ActivityInterval; now: Date; overlap?: number; hideProject?: boolean; selected: boolean; highlight: boolean; onSelect: (on: boolean) => void; onMenu: (e: ReactMouseEvent) => void; onEdit: () => void }) {
  const { s, a } = props;
  const p = s.projects.find((x) => x.id === a.projectId);
  const task = a.taskId ? s.tasks.find((t) => t.id === a.taskId) : undefined;
  const svc = serviceType(s, a.serviceTypeId);
  const meeting = !!a.eventId;
  const own = a.userId === s.me;
  const person = own ? undefined : s.people.find((x) => x.id === a.userId);
  const billable = isBillable(s, a);
  return (
    <div className={`ins-seg-row${props.selected ? " is-selected" : ""}${props.highlight ? " is-highlight" : ""}${meeting ? " is-event" : ""}`} onContextMenu={props.onMenu} onDoubleClick={props.onEdit} data-segment={a.id}>
      {meeting ? <CalendarDays size={16} className="ins-seg-event" aria-label={tr("common.event")} /> : <Checkbox checked={props.selected} onChange={props.onSelect} label={tr("common.select")} />}
      <span className="ins-seg-what">
        <span className="ins-seg-time app-num">
          <span>
            {fmtTime(a.start)}–{a.end ? fmtTime(a.end) : tr("common.running")}
          </span>
          <span className="app-muted">{fmtDuration(dur(a, props.now))}</span>
          {person && (
            <span className="ins-seg-person app-secondary">
              <Avatar person={person} size={16} /> {person.name}
            </span>
          )}
        </span>
        <span className="ins-seg-line">
          {p && !props.hideProject ? <ProjectIcon project={p} size={14} /> : null}
          {(!props.hideProject || !p) && <span className={`app-ellipsis${p ? "" : " ins-unassigned"}`}>{p ? p.name : tr("common.unassigned")}</span>}
          {task ? <span className={`app-ellipsis${props.hideProject ? "" : " app-secondary"}`}>{props.hideProject ? task.title : `· ${task.title}`}</span> : props.hideProject && p ? <span className="app-secondary">{tr("common.noTask")}</span> : null}
        </span>
        {own && !meeting ? (
          <InlineText value={a.title ?? ""} placeholder={tr("common.note")} ariaLabel={tr("insights.segmentNote")} onChange={(v) => mutate(tr("common.noteChanged"), (d) => setSegmentTitle(d, a.id, v))} className="ins-seg-title" />
        ) : a.title ? (
          <span className="ins-seg-title app-secondary app-ellipsis">{a.title}</span>
        ) : null}
      </span>
      <span className="ins-seg-tags">
        {svc && <TagChip>{svc.name}</TagChip>}
        {!billable && a.projectId && <TagChip color="grey">{tr("insights.internal")}</TagChip>}
        {isBilled(a) && (
          <TagChip color="blue" tip={a.billing?.at ? tr("insights.billed2", { date: fmtDate(a.billing.at, { year: true }) }) : tr("insights.billed")}>
            <Check size={12} /> {a.billing?.invoice ?? "abgerechnet"}
          </TagChip>
        )}
        {a.source === "outlook" && <TagChip color="grey">Outlook</TagChip>}
        {!!props.overlap && <TagChip color="orange" tip={tr("insights.overlapFor", { hours: fmtDuration(props.overlap) })}>{tr("insights.overlap")}</TagChip>}
        {a.graph?.conflict && <TagChip color="orange" tip={a.graph.conflict.text}>{tr("insights.conflict")}</TagChip>}
      </span>
      <IconBtn label={tr("common.actions")} small icon={<MoreHorizontal size={16} />} onClick={(e) => props.onMenu(e)} />
    </div>
  );
}

function EditTimeDialog({ a, onClose }: { a: ActivityInterval; onClose: () => void }) {
  const [day, setDay] = useState(dayKey(a.start));
  const [from, setFrom] = useState(hhmm(a.start));
  const [to, setTo] = useState(hhmm(a.end ?? a.start));
  const save = () => {
    const at = (t: string) => {
      const d = fromDayKey(day);
      const [h, m] = t.split(":").map(Number);
      d.setHours(h ?? 0, m ?? 0, 0, 0);
      return d;
    };
    let reason = "";
    let overlap = false;
    mutate(tr("insights.segmentMoved"), (d) => {
      const r = moveActivity(d, a.id, at(from), at(to), { extendWork: true });
      if (!r.ok) reason = r.reason;
      else overlap = !!r.overlap;
    });
    if (reason) return toast(reason);
    if (overlap) warnOverlap({ ok: true, overlap });
    onClose();
  };
  return (
    <Dialog confirmDiscard
      title={tr("insights.editTime2")}
      width={400}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" onClick={save}>
            {tr("common.save")}
          </Btn>
        </>
      }
    >
      <FormRow label={tr("common.day")}>
        <DateField label={tr("common.day")} value={day} onChange={(k) => k && setDay(k)} />
      </FormRow>
      <FormRow label={tr("common.from")}>
        <TimeField label={tr("common.from")} value={from} onChange={(t) => (setTo(shiftClock(from, to, t)), setFrom(t))} />
      </FormRow>
      <FormRow label={tr("common.to")}>
        <TimeField label={tr("common.to")} value={to} onChange={setTo} />
      </FormRow>
    </Dialog>
  );
}

function InvoiceDialog({ s, ids, onClose, onDone }: { s: State; ids: ID[]; onClose: () => void; onDone: () => void }) {
  const [invoice, setInvoice] = useState("");
  const picked = new Set(ids);
  const count = s.activities.filter((a) => picked.has(a.id) && a.end && a.projectId && !isBilled(a)).length;
  const save = () => {
    let n = 0;
    mutate(tr("insights.markedAsBilled"), (d) => {
      n = markBilled(d, ids, invoice);
    });
    toast(tr("insights.segmentsBilled", { count: n, value: invoice.trim() ? ` (${invoice.trim()})` : "" }));
    onDone();
    onClose();
  };
  return (
    <Dialog
      title={tr("insights.markAsBilled2")}
      width={420}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!count} onClick={save}>
            {tr("insights.markSegmentsCount", { count })}
          </Btn>
        </>
      }
    >
      <FormRow label={tr("insights.invoiceNumber")}>
        <input className="app-input" autoFocus value={invoice} placeholder={tr("insights.eGInv2026120")} onChange={(e) => setInvoice(e.target.value)} onKeyDown={(e) => e.key === "Enter" && count && save()} />
      </FormRow>
    </Dialog>
  );
}
