// Bausteine des Chats: Emoji-Auswahl, Verweiskarten (Aufgabe, Datei, Mail …), Bild- und Dateikarten,
// Dialoge (Weiterleiten, Speichern unter, Neuer Chat, Umbenennen).

import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Calendar, CheckCircle2, Circle, Contact as ContactIcon, Download, Folder, FolderDown, Forward, Hash, Mail, NotebookText, Search, Users, X } from "../../ui/icons";
import type { Attachment, ChatChannel, ID, Person, State } from "../../domain/types";
import type { ChatRef } from "../../domain/chat-refs";
import { resolveAnyLink } from "../../domain/object-link-resolve";
import "../../i18n/links";
import { channelTitle, lastActivity, myChannels, myChats } from "../../domain/chat";
import { projectTitle } from "../../domain/selectors";
import { fmtDate, fmtTime } from "../../domain/dates";
import { stripPrefix } from "../../domain/mail-actions";
import { COMPANY_ROOT, createFolder, personalRootId, projectRootId, projectRoots, type Target } from "../../domain/files";
import { getBlob } from "../../domain/blobs";
import { getState, mutate, useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { Avatar, Btn, Checkbox, Dialog, IconBtn, ProjectIcon, colorSoft, fmtSize, projectColor } from "../../ui/primitives";
import { AttachmentIcon, GeneratedPreview, downloadAttachment } from "../mail/attachments";
import { MoveDialog } from "../files/dialogs";
import { t as tr } from "../../i18n";

// ---------------------------------------------------------------- Emoji

export const QUICK = ["👍", "✅", "😄"];
export const EMOJIS = ["👍", "❤️", "😄", "✅", "🎉", "🙏", "👀", "🔥", "💯", "👏", "😅", "🤔", "😮", "😢", "🙌", "💪", "☕", "📌", "📐", "📏", "🧭", "🏗️", "🚧", "📎", "📅", "⏰", "✍️", "🆗", "❌", "⚠️", "🎄", "🍻"];

export function EmojiGrid({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <div className="cht-emoji-grid" role="grid" aria-label={tr("chat.emoji")}>
      {EMOJIS.map((e) => (
        <button key={e} type="button" className="cht-emoji" aria-label={e} onClick={() => onPick(e)}>
          {e}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Kanal-Symbol

export function ChannelIcon({ s, c, size = 32 }: { s: State; c: ChatChannel; size?: number }) {
  if (c.kind === "channel") {
    const p = s.projects.find((x) => x.id === c.projectId);
    return (
      <span className="cht-channel-icon" style={{ width: size, height: size, background: p ? colorSoft(projectColor(p)) : undefined }}>
        {p ? <ProjectIcon project={p} size={Math.round(size * 0.5)} /> : <Hash size={Math.round(size * 0.5)} />}
      </span>
    );
  }
  const others = c.memberIds.filter((id) => id !== s.me).map((id) => s.people.find((p) => p.id === id)).filter((p): p is Person => !!p);
  if (others.length === 1 && c.memberIds.length <= 2) return <Avatar person={others[0]} size={size} title={false} />;
  // 1:1 mit jemandem, der (noch) keine Person in Bergwork ist (Gast, andere Firma): Initialen aus dem Namen in Teams
  if (c.memberIds.length === 2 && !others.length && c.name) return <Avatar person={{ name: c.name }} size={size} title={false} />;
  return (
    <span className="cht-group-icon" style={{ width: size, height: size }}>
      <Users size={Math.round(size * 0.5)} />
    </span>
  );
}

// ---------------------------------------------------------------- Verweise

interface Resolved {
  icon: JSX.Element;
  title: string;
  meta: string;
  done?: boolean;
}

const KIND_LABEL: Record<ChatRef["kind"], string> = { get task() { return tr("common.task"); }, get file() { return tr("common.file"); }, mail: "Mail", get event() { return tr("common.event"); }, get contact() { return tr("common.contact"); }, get note() { return tr("common.note"); }, get project() { return tr("common.project"); } };

/**
 * Verweis aus einem Link (`href`) auf die lokale ID dieses Geräts bringen (domain/object-link.ts): neue Links über
 * Kennungen aus Microsoft 365, alte über lokale ID bzw. Hash der Graph-ID. null = hier (noch) nicht da.
 */
export function localRef(s: State, ref: ChatRef): ChatRef | null {
  if (!ref.href) return ref;
  const hit = resolveAnyLink(s, ref.href);
  const t = hit?.target;
  if (!t || t.kind === "chat") return null;
  const id = t.kind === "project" ? t.projectId : t.id;
  return id ? { kind: t.kind, id, projectId: t.projectId, scope: t.scope } : null;
}

export function resolveRef(s: State, link: ChatRef): Resolved | null {
  const ref = localRef(s, link);
  if (!ref) return null;
  const project = s.projects.find((p) => p.id === ref.projectId);
  const where = project ? ` · ${project.name}` : "";
  switch (ref.kind) {
    case "task": {
      const t = s.tasks.find((x) => x.id === ref.id && !x.deleted);
      if (!t) return null;
      const p = s.projects.find((x) => x.id === t.projectId);
      return {
        icon: t.completedAt ? <CheckCircle2 size={16} /> : <Circle size={16} />,
        title: t.title,
        meta: [p?.name, t.completedAt ? tr("common.done2") : t.due ? tr("chat.due", { date: fmtDate(t.due) }) : s.buckets.find((b) => b.id === t.bucketId)?.name].filter(Boolean).join(" · "),
        done: !!t.completedAt,
      };
    }
    case "file": {
      const f = s.files.find((x) => x.id === ref.id);
      if (!f) return null;
      return { icon: f.kind === "folder" ? <Folder size={16} /> : <AttachmentIcon name={f.name} mime={f.mime} />, title: f.name, meta: `${f.kind === "folder" ? tr("common.folder") : fmtSize(f.size)}${where}` };
    }
    case "mail": {
      const mails = s.mails.filter((m) => m.conversationId === ref.id && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date));
      const last = mails.at(-1);
      if (!last) return null;
      const from = last.direction === "in" ? last.from.name || last.from.email : tr("common.sent");
      return { icon: <Mail size={16} />, title: stripPrefix(mails[0]!.subject) || tr("common.noSubject"), meta: `${from} · ${fmtDate(last.date)}${where}` };
    }
    case "event": {
      const base = ref.id.split("@")[0];
      const e = s.events.find((x) => x.id === ref.id || x.id === base);
      if (!e) return null;
      return { icon: <Calendar size={16} />, title: e.title, meta: `${fmtDate(e.start, { weekday: true })}${e.allDay ? "" : `, ${fmtTime(e.start)}–${fmtTime(e.end)}`}${e.location ? ` · ${e.location}` : ""}` };
    }
    case "contact": {
      const c = s.contacts.find((x) => x.id === ref.id);
      if (!c) return null;
      return { icon: <ContactIcon size={16} />, title: c.name, meta: [c.organization, c.emails[0] ?? c.phones[0]].filter(Boolean).join(" · ") || tr("common.contact") };
    }
    case "note": {
      const page = s.pages.find((p) => p.id === ref.id);
      if (!page) return null;
      return { icon: <NotebookText size={16} />, title: page.title || tr("common.untitled"), meta: tr("chat.note", { where }) };
    }
    case "project": {
      const p = s.projects.find((x) => x.id === ref.id);
      if (!p) return null;
      return { icon: <ProjectIcon project={p} />, title: projectTitle(p, s), meta: tr("common.project") };
    }
  }
}

export function openRef(link: ChatRef) {
  const ref = localRef(getState(), link);
  // nicht (mehr) da: über den Link-Weg öffnen – sucht, meldet mit Ausweg (features/locate/openLink.ts)
  if (!ref) return void (link.href && import("../locate/openLink").then((m) => m.openBergworkLink(link.href!)));
  if (ref.kind === "project") return navigate({ projectId: ref.id, tab: "files" });
  const tab = ({ task: "tasks", file: "files", mail: "mail", event: "calendar", contact: "contacts", note: "notes" } as const)[ref.kind];
  if (ref.projectId) navigate({ projectId: ref.projectId, tab, item: ref.id });
  else navigate({ scope: ref.scope, tab, item: ref.id });
}

/** Ohne Treffer: aus einem Link „nicht gefunden“ (anderes Gerät, noch nicht abgeglichen), sonst „nicht mehr vorhanden“ */
const goneLabel = (r: ChatRef) => (r.href ? tr("link.notFound", { kind: KIND_LABEL[r.kind] }) : tr("chat.noLongerExists", { KIND_LABEL: KIND_LABEL[r.kind] }));

/** Kompakte Karte unter der Nachricht (abonniert den Zustand selbst, damit die Nachricht nicht neu zeichnen muss) */
export function RefCard({ target: r, onRemove }: { target: ChatRef; onRemove?: () => void }) {
  const s = useAppState();
  const res = resolveRef(s, r);
  return (
    <span className={`cht-ref${res?.done ? " is-done" : ""}${res ? "" : " is-gone"}`}>
      <button type="button" className="cht-ref-main" disabled={!res && !r.href} onClick={() => openRef(r)} data-tip={res ? tr("chat.open", { KIND_LABEL: KIND_LABEL[r.kind] }) : undefined}>
        <span className="cht-ref-icon">{res?.icon ?? <X size={16} />}</span>
        <span className="cht-ref-text">
          <span className="cht-ref-title app-ellipsis">{res?.title ?? goneLabel(r)}</span>
          {res && <span className="cht-ref-meta app-ellipsis">{res.meta}</span>}
        </span>
      </button>
      {onRemove && <IconBtn small label={tr("chat.removeReference")} icon={<X size={13} />} onClick={onRemove} />}
    </span>
  );
}

/** Verweis mitten im Text: Titel statt langer URL */
export function RefInline({ target: r }: { target: ChatRef }) {
  const s = useAppState();
  const res = resolveRef(s, r);
  return (
    <button type="button" className="cht-ref-inline" disabled={!res && !r.href} onClick={() => openRef(r)}>
      {res?.icon}
      <span>{res?.title ?? goneLabel(r)}</span>
    </button>
  );
}

// ---------------------------------------------------------------- Anhänge

const isImage = (a: Attachment) => a.mime.startsWith("image/") || (a.content?.type === "generated" && a.content.preview === "photo");

function useObjectUrl(a: Attachment) {
  const [url, setUrl] = useState<string | null>(null);
  const key = a.content?.type === "blob" ? a.content.key : null;
  useEffect(() => {
    if (!key || !a.mime.startsWith("image/")) return;
    let alive = true;
    let made: string | null = null;
    void getBlob(key).then((b) => {
      if (!alive || !b) return;
      made = URL.createObjectURL(b);
      setUrl(made);
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [key, a.mime]);
  return url;
}

export function AttachmentCard(props: { att: Attachment; onOpen: () => void; onSave?: () => void; onMenu?: (e: ReactMouseEvent) => void; onRemove?: () => void }) {
  const { att } = props;
  const url = useObjectUrl(att);
  // Bild im Text einer Teams-Nachricht: beim Anzeigen nachladen (wie Teams), solange ein ruhiger Platzhalter
  const hosted = !att.content && !!att.graph?.extra?.hosted;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!hosted) return;
    let alive = true;
    void import("./content").then((m) => m.loadChatAttachment(att)).then((c) => alive && !c && setFailed(true));
    return () => void (alive = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosted, att.id]);
  if (hosted && !failed && !props.onRemove)
    return (
      <span className="cht-image is-loading" aria-busy="true" onContextMenu={props.onMenu}>
        <span className="cht-image-wait">{att.name}</span>
      </span>
    );
  const image = isImage(att) && (url || att.content?.type === "generated");
  if (image && !props.onRemove)
    return (
      <span className="cht-image" onContextMenu={props.onMenu}>
        <button type="button" className="cht-image-main" onClick={props.onOpen} aria-label={tr("chat.view", { name: att.name })}>
          {url ? <img src={url} alt={att.name} /> : att.content?.type === "generated" ? <GeneratedPreview content={att.content} /> : null}
        </button>
        <span className="cht-att-tools">
          {props.onSave && <IconBtn small label={tr("common.saveAs")} icon={<FolderDown size={14} />} onClick={props.onSave} />}
          <IconBtn small label={tr("common.download")} icon={<Download size={14} />} onClick={() => void downloadAttachment(att)} />
        </span>
      </span>
    );
  return (
    <span className="cht-file" onContextMenu={props.onMenu}>
      <button type="button" className="cht-file-main" onClick={props.onOpen} data-tip={tr("common.preview")}>
        <span className="cht-file-icon">{url ? <img src={url} alt="" /> : att.content?.type === "generated" ? <GeneratedPreview content={att.content} small /> : <AttachmentIcon name={att.name} mime={att.mime} size={18} />}</span>
        <span className="cht-file-text">
          <span className="app-ellipsis">{att.name}</span>
          {att.size > 0 && <span className="cht-file-meta app-num">{fmtSize(att.size)}</span>}
        </span>
      </button>
      {props.onRemove ? (
        <IconBtn small label={tr("common.removeAttachment")} icon={<X size={13} />} onClick={props.onRemove} />
      ) : (
        <span className="cht-att-tools">
          {props.onSave && <IconBtn small label={tr("common.saveAs")} icon={<FolderDown size={14} />} onClick={props.onSave} />}
          <IconBtn small label={tr("common.download")} icon={<Download size={14} />} onClick={() => void downloadAttachment(att)} />
        </span>
      )}
    </span>
  );
}

export function SaveAttachment({ s, projectId, att, onSave, onClose }: { s: State; projectId?: ID; att: Attachment; onSave: (t: Target) => void; onClose: () => void }) {
  const roots = [
    ...(projectId ? s.fileRoots.filter((r) => r.id === projectRootId(projectId)) : []),
    ...s.fileRoots.filter((r) => r.id === personalRootId(s.me) || r.id === COMPANY_ROOT),
    ...projectRoots(s).filter((r) => r.projectId !== projectId),
  ];
  return (
    <MoveDialog
      s={s}
      roots={roots}
      count={1}
      initial={roots[0] ? { rootId: roots[0].id, parentId: null } : null}
      exclude={new Set()}
      title={tr("common.saveTo", { name: att.name })}
      saveLabel={tr("common.save")}
      onPick={(t) => onSave(t)}
      onNewFolder={(t) => {
        let id = "";
        mutate(tr("common.newFolder"), (d) => {
          id = createFolder(d, t.rootId, t.parentId).id;
        });
        return { rootId: t.rootId, parentId: id };
      }}
      onClose={onClose}
    />
  );
}


// ---------------------------------------------------------------- Weiterleiten

export function ForwardDialog({ s, preview, onClose, onForward }: { s: State; preview: string; onClose: () => void; onForward: (channelId: ID, comment: string) => void }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<ID | null>(null);
  const [comment, setComment] = useState("");
  const list = useMemo(() => {
    const all = [...myChats(s), ...myChannels(s)];
    const needle = q.trim().toLowerCase();
    return all.filter((c) => !needle || channelTitle(s, c).toLowerCase().includes(needle)).sort((a, b) => lastActivity(s, b.id).localeCompare(lastActivity(s, a.id)));
  }, [s, q]);
  return (
    <Dialog confirmDiscard
      title={tr("common.forward")}
      icon={<Forward size={16} />}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!pick} onClick={() => pick && onForward(pick, comment)}>
            {tr("common.forward")}
          </Btn>
        </>
      }
    >
      <label className="app-search cht-dialog-search">
        <Search size={14} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("chat.searchChatsOrChannels")} aria-label={tr("chat.searchChatsOrChannels")} />
      </label>
      <div className="cht-pick-list" role="listbox" aria-label={tr("common.destination")}>
        {list.map((c) => (
          <button key={c.id} type="button" role="option" aria-selected={pick === c.id} className={`cht-pick${pick === c.id ? " is-on" : ""}`} onClick={() => setPick(c.id)} onDoubleClick={() => onForward(c.id, comment)}>
            <ChannelIcon s={s} c={c} size={24} />
            <span className="app-ellipsis">{channelTitle(s, c)}</span>
            <span className="cht-pick-kind">{c.kind === "channel" ? tr("common.channel") : tr("common.chat")}</span>
          </button>
        ))}
      </div>
      <div className="cht-forward-preview app-ellipsis">{preview}</div>
      <input className="app-input cht-forward-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={tr("chat.addAMessageOptional")} aria-label={tr("chat.addAMessage")} onKeyDown={(e) => e.key === "Enter" && pick && onForward(pick, comment)} />
    </Dialog>
  );
}

// ---------------------------------------------------------------- Neuer Chat / Umbenennen

export function NewChatDialog({ s, onClose, onCreate }: { s: State; onClose: () => void; onCreate: (ids: ID[], name?: string) => void }) {
  const [ids, setIds] = useState<ID[]>([]);
  const [name, setName] = useState("");
  const [q, setQ] = useState("");
  const toggle = (id: ID) => setIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const needle = q.trim().toLowerCase();
  return (
    <Dialog confirmDiscard
      title={tr("chat.newChat")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!ids.length} onClick={() => onCreate(ids, ids.length > 1 ? name : undefined)}>
            {tr("chat.startChat")}
          </Btn>
        </>
      }
    >
      <label className="app-search cht-dialog-search">
        <Search size={14} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("chat.searchPeople")} aria-label={tr("chat.searchPeople")} />
      </label>
      <div className="cht-people">
        {s.people
          .filter((p) => p.id !== s.me && (!needle || p.name.toLowerCase().includes(needle)))
          .map((p) => (
            <label key={p.id} className="app-row cht-person">
              <Checkbox checked={ids.includes(p.id)} label={p.name} onChange={() => toggle(p.id)} />
              <Avatar person={p} size={26} title={false} />
              {/* Das <label> leitet den Klick schon an das Häkchen weiter – ein eigenes onClick schaltete zweimal */}
              <span className="cht-person-main">
                <span>{p.name}</span>
                <span className="app-muted">{p.title}</span>
              </span>
            </label>
          ))}
      </div>
      {ids.length > 1 && <input className="app-input cht-group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("chat.groupNameOptional")} aria-label={tr("chat.groupName")} />}
    </Dialog>
  );
}

export function RenameDialog({ initial, onClose, onSave }: { initial: string; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <Dialog confirmDiscard
      title={tr("chat.renameChat")}
      onClose={onClose}
      width={380}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!name.trim()} onClick={() => onSave(name)}>
            {tr("common.save")}
          </Btn>
        </>
      }
    >
      <input autoFocus className="app-input" value={name} onChange={(e) => setName(e.target.value)} aria-label={tr("common.name")} onKeyDown={(e) => e.key === "Enter" && name.trim() && onSave(name)} />
    </Dialog>
  );
}

