// Planner-Bausteine im Aufgaben-Detail: Priorität, Erinnerung, Wiederholung, Anlagen, Kommentare.

import { useState, type ReactNode } from "react";
import { ArrowDown, Bell, CircleAlert, FileText, Link2, Mail, MessageSquare, Paperclip, Plus, Repeat, Send, Trash2, TriangleAlert, X } from "../../ui/icons";
import type { ID, State, Task } from "../../domain/types";
import { addComment, attachFiles, attachLink, deleteComment, PRIORITIES, priorityLabel, removeAttachment, REPEATS, setPriority, setReminder, setRepeat, type Priority } from "../../domain/tasks-planner";
import { AttachmentHints } from "./attachment-hints";
import { openTodoAttachment } from "./todo-attachment";
import { isImageAttachment } from "../../domain/task-images";
import "../../i18n/aufgaben-anhaenge";
import { fmtDate, fmtRelative, fmtTime } from "../../domain/dates";
import { mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, IconBtn } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntry } from "../../ui/menu";
import { ProjectFilePicker } from "../mail/attachments";
import { openContentLink } from "../locate/looks";
import { LocLinks, hasLink } from "../locate/LocLinks";
import { DateTimeField } from "./datefields";
import { selfReminded } from "../../domain/task-reminders";
import { t as tr } from "../../i18n";

export function PriorityIcon({ priority, size = 14 }: { priority: Task["priority"]; size?: number }) {
  if (priority === "urgent") return <CircleAlert size={size} className="tk-prio is-urgent" aria-label={tr("tasks.urgent")} />;
  if (priority === "important") return <TriangleAlert size={size} className="tk-prio is-important" aria-label={tr("common.important")} />;
  if (priority === "low") return <ArrowDown size={size} className="tk-prio is-low" aria-label={tr("tasks.low")} />;
  return null;
}

export function priorityEntries(t: Task): MenuEntry[] {
  return PRIORITIES.map((p) => ({
    label: p.label,
    icon: <PriorityIcon priority={p.value} size={15} />,
    checked: (t.priority ?? "medium") === p.value ? true : undefined,
    onSelect: () => mutate(tr("tasks.priorityChanged"), (d) => setPriority(d, t.id, p.value)),
  }));
}

/** Kleine Kennzeichen auf Karten und Zeilen: Priorität, Wiederholung, Erinnerung, Anlagen, Kommentare */
export function TaskBadges({ task }: { task: Task }) {
  const items: ReactNode[] = [];
  if (task.priority && task.priority !== "medium") items.push(<span key="p" data-tip={priorityLabel(task.priority)}><PriorityIcon priority={task.priority} /></span>);
  if (task.repeat) items.push(<span key="r" data-tip={REPEATS.find((r) => r.value === task.repeat)?.label}><Repeat size={13} /></span>);
  if (task.reminder && new Date(task.reminder).getTime() > Date.now()) items.push(<span key="b" data-tip={tr("tasks.reminder", { date: fmtDate(task.reminder, { weekday: true }), time: fmtTime(task.reminder) })}><Bell size={13} /></span>);
  if (task.attachments?.length) items.push(<span key="a" className="tk-badge-n" data-tip={tr("badge.attachments", { count: task.attachments.length })}><Paperclip size={13} />{task.attachments.length}</span>);
  if (task.comments?.length) items.push(<span key="c" className="tk-badge-n" data-tip={tr("badge.comments", { count: task.comments.length })}><MessageSquare size={13} />{task.comments.length}</span>);
  return items.length ? <span className="tk-badges">{items}</span> : null;
}

/** Eigenschaftszeilen (im `app-props`-Raster des Details) */
export function PlannerProps({ task, icons }: { task: Task; icons: { priority: ReactNode; reminder: ReactNode; repeat: ReactNode } }) {
  const menu = useMenu();
  return (
    <>
      <span className="app-prop-label">
        {icons.priority} {tr("common.priority")}
      </span>
      <button type="button" className="app-prop-value tk-prop-btn" onClick={(e) => menu.openBelow(e.currentTarget, priorityEntries(task), tr("common.priority"))}>
        <PriorityIcon priority={task.priority} />
        <span className={task.priority ? undefined : "app-muted"}>{priorityLabel(task.priority)}</span>
      </button>

      {/* Planner hat keine Erinnerung: berg:work meldet sie selbst (features/tasks/reminderWatch.ts, Audit Aufgaben #6) */}
      <span className="app-prop-label" data-tip={task.graph && selfReminded(task) ? tr("tasks.selfReminder.hint") : undefined}>
        {icons.reminder} {tr("common.reminder")}
      </span>
      <span className="app-prop-value tk-reminder">
        <DateTimeField bare label={tr("common.reminder")} value={task.reminder} onChange={(iso) => mutate(iso ? tr("tasks.reminderSet") : tr("tasks.reminderRemoved"), (d) => setReminder(d, task.id, iso))} />
      </span>

      <span className="app-prop-label">
        {icons.repeat} {tr("common.repeat")}
      </span>
      <span className="app-prop-value">
        <SelectMenu
          bare
          label={tr("common.recurrence")}
          value={task.repeat ?? ""}
          options={[{ value: "", label: tr("common.never") }, ...REPEATS.map((r) => ({ value: r.value as string, label: r.label }))]}
          onChange={(v) => mutate(tr("tasks.recurrenceChanged"), (d) => setRepeat(d, task.id, (v || undefined) as Task["repeat"]))}
        />
      </span>
      {menu.element}
    </>
  );
}

export function AttachmentsSection({ s, task }: { s: State; task: Task }) {
  const [picker, setPicker] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const menu = useMenu();
  const open = (a: NonNullable<Task["attachments"]>[number]) => {
    const local = a.fileId ? s.files.find((x) => x.id === a.fileId && !x.trashedAt) : undefined;
    // Adresse (Planner-Verweis eines Kollegen, eingefügter SharePoint-Link): erst in berg:work suchen – die Datei liegt
    // meist in einer hier synchronisierten Ablage (Rückmeldung 25.11.: bei Martin öffnete der Browser und lud herunter, bei
    // Florian öffnete dieselbe Anlage direkt); nur was nirgends in berg:work liegt, im Browser
    // Verweis in Planner (`ref`) auch dann, wenn die Anlage eine Datei-ID eines anderen Geräts trägt
    const url = a.url ?? a.ref;
    if (url && !local) return openContentLink(url);
    // nur in To Do (dort angehängt): Inhalt laden und speichern wie jeden Download
    if (!a.fileId && a.todo?.kind === "file") return void openTodoAttachment(task, a);
    if (a.conversationId) {
      const pid = s.conversations[a.conversationId];
      if (!s.mails.some((m) => m.conversationId === a.conversationId)) return toast(tr("common.emailNoLongerExists"));
      return pid ? navigate({ projectId: pid, tab: "mail", item: a.conversationId }) : navigate({ scope: "personal", tab: "mail", item: a.conversationId });
    }
    const f = s.files.find((x) => x.id === a.fileId);
    const root = f && s.fileRoots.find((r) => r.id === f.rootId);
    if (!f || f.trashedAt) return toast(tr("tasks.fileNoLongerExists"));
    if (root?.projectId) navigate({ projectId: root.projectId, tab: "files", item: f.id });
    else navigate({ scope: root?.kind === "company" ? "company" : "personal", tab: "files", item: f.id });
  };
  const addLink = () => {
    if (link === null) return;
    if (link.trim()) {
      let id: ID | undefined;
      mutate(tr("tasks.linkAttached"), (d) => {
        id = attachLink(d, task.id, link);
      });
      if (!id) return toast(tr("tasks.notAValidAddressHttps"));
    }
    setLink(null);
  };
  return (
    <section className="tk-section">
      <h4>
        <Paperclip size={15} /> {tr("tasks.attachments")}
        <span className="tk-spacer" />
        <IconBtn
          small
          label={tr("tasks.addAttachment")}
          icon={<Plus size={14} />}
          onClick={(e) =>
            menu.openBelow(e.currentTarget, [
              { label: tr("tasks.fileFromTheProjectStorage"), icon: <FileText size={16} />, opens: true, onSelect: () => setPicker(true) },
              { label: tr("tasks.link"), icon: <Link2 size={16} />, onSelect: () => setLink("") },
            ])
          }
        />
      </h4>
      {/* Bilder stehen als Vorschaubilder unter der Notiz (#300) */}
      {task.attachments?.some((a) => !isImageAttachment(a)) ? (
        <ul className="tk-atts">
          {task.attachments.filter((a) => !isImageAttachment(a)).map((a) => (
            <li key={a.id}>
              <button type="button" className="tk-att" onClick={() => open(a)}>
                {a.url ? <Link2 size={14} /> : a.conversationId ? <Mail size={14} /> : <FileText size={14} />}
                <span className="app-ellipsis">{a.name}</span>
              </button>
              {a.error && <TriangleAlert size={13} className={`tk-att-error${a.error.wait || a.error.code === "share" ? " is-wait" : ""}`} aria-hidden />}
              <IconBtn small className="tk-hover" label={tr("tasks.removeAttachment")} icon={<X size={13} />} onClick={() => mutate(tr("tasks.attachmentRemoved"), (d) => removeAttachment(d, task.id, a.id))} />
            </li>
          ))}
        </ul>
      ) : null}
      <AttachmentHints task={task} />
      {link !== null && (
        <label className="tk-add-line">
          <Link2 size={14} />
          <input autoFocus className="app-bare" placeholder={tr("tasks.https")} value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => (e.key === "Enter" ? addLink() : e.key === "Escape" && (e.preventDefault(), setLink(null)))} onBlur={addLink} />
        </label>
      )}
      {picker && (
        <ProjectFilePicker
          s={s}
          projectId={task.projectId}
          onClose={() => setPicker(false)}
          onPick={(files) => {
            mutate(tr("tasks.fileAttached"), (d) => attachFiles(d, task.id, files.map((f) => f.id)));
            setPicker(false);
          }}
        />
      )}
      {menu.element}
    </section>
  );
}

export function CommentsSection({ s, task }: { s: State; task: Task }) {
  const [text, setText] = useState("");
  const send = () => {
    if (!text.trim()) return;
    mutate(tr("tasks.comment"), (d) => void addComment(d, task.id, text));
    setText("");
  };
  return (
    <section className="tk-section">
      <h4>
        <MessageSquare size={15} /> {tr("tasks.comments")}
      </h4>
      {task.comments?.length ? (
        <ul className="tk-comments">
          {task.comments.map((c) => {
            const who = s.people.find((p) => p.id === c.by);
            return (
              <li key={c.id}>
                <Avatar person={who} size={22} />
                <div className="tk-comment">
                  <div className="tk-comment-head">
                    <b>{who?.name}</b>
                    <span className="app-muted app-num" data-tip={`${fmtDate(c.at, { weekday: true })} ${fmtTime(c.at)}`}>
                      {fmtRelative(c.at)}
                    </span>
                    {c.by === s.me && <IconBtn small className="tk-hover" label={tr("tasks.deleteComment")} icon={<Trash2 size={13} />} onClick={() => mutate(tr("tasks.commentDeleted"), (d) => void deleteComment(d, task.id, c.id))} />}
                  </div>
                  {/* Links als Verweis bzw. Link (#240); im Eingabefeld darunter bleibt der Rohtext */}
                  <p>{hasLink(c.text) ? <LocLinks text={c.text} /> : c.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="tk-comment-new">
        <textarea
          className="app-input"
          rows={1}
          placeholder={tr("tasks.writeAComment")}
          aria-label={tr("tasks.comment")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <IconBtn label={tr("common.send")} icon={<Send size={15} />} disabled={!text.trim()} onClick={send} />
      </div>
    </section>
  );
}
