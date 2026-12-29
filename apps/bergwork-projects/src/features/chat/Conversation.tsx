// Verlauf eines Kanals/Chats und der angedockte Thread rechts. Lange Verläufe: nur ein Fenster der letzten
// Nachrichten wird gezeichnet (beim Hochscrollen kommen ältere dazu, die Position bleibt), unten verankert,
// solange man unten ist. Tagestrenner bleiben oben stehen, „Neu“ markiert die erste ungelesene Nachricht.

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../../ui/nachladen";
import { AlertCircle, ArrowLeft, ChevronDown, ChevronUp, Copy, EyeOff, Forward, Link2, ListPlus, MessageSquare, MessageSquarePlus, MoreHorizontal, Bell, BellOff, Pencil, Phone, Pin, PinOff, Reply, RotateCw, Search, SmilePlus, Trash2, Upload, Video, X, ExternalLink } from "../../ui/icons";
import { android, calmUi } from "../../shell/theme";
import type { Attachment, ChatChannel, ChatMessage, ID, Person, State } from "../../domain/types";
import { getState, mutate, undoThis } from "../../store/store";
import { navigate, selectItem, usePaneGate } from "../../store/nav";
import { toast } from "../../store/ui";
import { channelTitle, createChat, deleteChat, editChat, resendChat, retryCreateChat, threadReplies, toggleReaction, teamNameOf } from "../../domain/chat";
import { createTaskFromChat, forwardChat, pinnedOf, saveChatAttachmentTo, setPinned, type ChatTaskTarget } from "../../domain/chat-tools";
import { linkLabels } from "../../domain/chat-links";
import { openTaskPick } from "../../store/projectPick";
import { taskBlocker } from "../../domain/tasks-access";
import { addDays, fmtDate, sameDay } from "../../domain/dates";
import { COMPANY_ROOT, type Target } from "../../domain/files";
import { teamsCall, teamsChannelSettings, teamsConversation, teamsMeetNow, teamsMessage } from "../../domain/m365";
import { copyItems, useClipTarget } from "../../ui/clipboard";
import { Lesestand, Avatar, AvatarStack, Btn, Empty, IconBtn, PopupHead, useMobile } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { firstReadPending } from "../m365/useProjectCheck";
import { usePopover } from "../../ui/popover";
import { type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "../mail/touchMenu";
import { PreviewDialog, usePreviewState } from "../mail/attachments";
import { OpenInButton, openAppLink, openContentUrl, openInEntry } from "../m365/OpenIn";
import { Message, type MessageApi } from "./Message";
import { Composer, type ComposerHandle } from "./Composer";
import { ChannelIcon, EMOJIS, EmojiGrid, ForwardDialog, SaveAttachment } from "./parts";
import { markRead, markUnreadFrom, muted, readSince, reads, setMuted } from "./local";
import { clipRefs, describeMessages } from "./refs";
import { dropDone, useDropZone } from "../../ui/dnd";
import { chatRefsOf } from "../dnd/targets";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { overlayOpen } from "../../ui/keys";
import { DetailBack } from "../../ui/detail";
import { NavActions, TITLEBAR_SLOT } from "../../ui/navActions";
import { isFinger } from "@bergwork/schliff/touch/pointer";
import { JumpButton, scrollToEdge, useListJump } from "../../ui/scrollJump";
import { mergeRefs } from "../../ui/remember";
import "../../i18n/mobil";

// Handy (Etappe 2): langes Drücken auf eine Nachricht → Blatt mit Reaktionsleiste (nachgeladen)
const MessageSheet = nachladen("chat-nachricht", () => import("./MessageSheet"));

/** So viele Hauptnachrichten werden anfangs gezeichnet; beim Hochscrollen kommen je PAGE dazu */
const WINDOW = 80;
const PAGE = 80;
const GROUP_MS = 5 * 60_000;

function dayLabel(iso: string) {
  const now = new Date();
  if (sameDay(iso, now)) return tr("common.today");
  if (sameDay(iso, addDays(now, -1))) return tr("common.yesterday");
  return fmtDate(iso, { weekday: true, year: new Date(iso).getFullYear() !== now.getFullYear() });
}

/** Antworten je Hauptnachricht (ein Durchlauf statt je Nachricht über den ganzen Chat) */
function useChannelIndex(s: State, channelId: ID) {
  return useMemo(() => {
    const roots: ChatMessage[] = [];
    const replies = new Map<ID, ChatMessage[]>();
    const byId = new Map<ID, ChatMessage>();
    for (const m of s.chat) {
      if (m.channelId !== channelId) continue;
      byId.set(m.id, m);
      if (m.parentId) {
        const list = replies.get(m.parentId);
        if (list) list.push(m);
        else replies.set(m.parentId, [m]);
      } else roots.push(m);
    }
    const byAt = (a: ChatMessage, b: ChatMessage) => a.at.localeCompare(b.at);
    roots.sort(byAt);
    for (const list of replies.values()) list.sort(byAt);
    return { roots, replies, byId };
  }, [s.chat, channelId]);
}

const NO_REPLIES: ChatMessage[] = [];

// ---------------------------------------------------------------- Aktionen (Verlauf und Thread teilen sie)

function useActions(s: State, channel: ChatChannel, opts: { threads: boolean; onThread: (id: ID) => void; jump: (id: ID) => void; replyTo: (id: ID | null) => void; /** Verlauf bzw. Thread (je eigenes Vorschau-Popup) */ place: "verlauf" | "thread" }) {
  const menu = useTouchMenu();
  const emoji = usePopover();
  const [emojiFor, setEmojiFor] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ID | null>(null);
  const [forward, setForward] = useState<ChatMessage | null>(null);
  const [preview, setPreview] = usePreviewState<Attachment>(`chat:${channel.id}:${opts.place}`);
  const [saveAs, setSaveAs] = useState<{ m: ChatMessage; att: Attachment } | null>(null);
  const [sheetFor, setSheetFor] = useState<ChatMessage | null>(null);
  const projectId = channel.projectId;

  const react = (m: ChatMessage, e: string) => mutate(tr("chat.reaction"), (d) => toggleReaction(d, m.id, e));
  // Als Aufgabe: dasselbe Fenster wie „Aufgabe erstellen“ an einer Mail – Projekt (der Kanal, sonst wählen), Zuständige
  // (ich) und Bucket (Startstatus); Enter legt an (Rückmeldung 24.11.2026)
  const taskIn = (m: ChatMessage, target: ChatTaskTarget): ID | null => {
    let id: ID | null = null;
    mutate(tr("chat.taskFromTeams"), (d) => {
      id = createTaskFromChat(d, m.id, target);
    });
    const task: ID | null = id;
    const st = getState();
    if (task) toast(tr("chat.taskCreatedIn", { name: st.projects.find((p) => p.id === target.projectId)?.name }), { label: tr("common.open2"), run: () => navigate({ projectId: target.projectId, tab: "tasks", item: task }) });
    else {
      const block = taskBlocker(st, target.projectId);
      if (block) void import("../tasks/gap").then((g) => g.blockedToast(getState(), target.projectId, block));
      else toast(tr("dnd.noTaskCreated"));
    }
    return task;
  };
  const pickTask = (m: ChatMessage) => {
    const first = linkLabels(m.text).split("\n")[0]!.trim();
    openTaskPick({ title: tr("chat.asTask"), subtitle: first.length > 60 ? `${first.slice(0, 57)}…` : first || undefined, current: projectId ?? null, suggestion: "context", onCreate: (t) => taskIn(m, t) });
  };
  const remove = (m: ChatMessage) => {
    mutate(tr("chat.messageDeleted"), (d) => void deleteChat(d, m.id));
    toast(tr("chat.messageDeleted"), { label: tr("common.undo"), run: undoThis() });
  };
  const copyText = (t: string, done: string) => void navigator.clipboard?.writeText(t).then(() => toast(done), () => toast(tr("common.clipboardNotAvailable")));
  const reply = (m: ChatMessage) => (opts.threads ? opts.onThread(m.id) : opts.replyTo(m.id));

  const entries = (m: ChatMessage): MenuEntry[] => {
    const own = m.authorId === s.me;
    const replies = threadReplies(s, m.id).length > 0;
    return [
      { label: tr("chat.reaction"), icon: <SmilePlus size={16} />, items: EMOJIS.slice(0, 10).map((e) => ({ label: e, onSelect: () => react(m, e) })) },
      opts.threads && { label: replies ? tr("chat.openThread") : tr("chat.replyInThread"), icon: <MessageSquare size={16} />, onSelect: () => opts.onThread(m.id) },
      !opts.threads && { label: tr("common.reply"), icon: <Reply size={16} />, onSelect: () => opts.replyTo(m.id) },
      { label: tr("common.forward"), icon: <Forward size={16} />, opens: true, onSelect: () => setForward(m) },
      { label: tr("chat.asTask"), icon: <ListPlus size={16} />, opens: true, onSelect: () => pickTask(m) },
      !m.parentId && { label: m.pinned ? tr("chat.resolve") : tr("chat.pin"), icon: m.pinned ? <PinOff size={16} /> : <Pin size={16} />, onSelect: () => mutate(m.pinned ? tr("chat.unpinned") : tr("common.pinned"), (d) => setPinned(d, m.id, !m.pinned)) },
      "divider",
      { label: tr("common.copy"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", "chat", [m.id]) },
      { label: tr("common.copyLink"), icon: <Link2 size={16} />, onSelect: () => copyText(teamsMessage(s, channel, m.id), tr("common.linkCopied")) },
      !m.parentId && m.authorId !== s.me && { label: tr("chat.unreadFromHere"), icon: <EyeOff size={16} />, onSelect: () => (markUnreadFrom(channel.id, m.at), toast(tr("common.markedAsUnread"))) },
      openInEntry("teams", teamsMessage(s, channel, m.id)),
      own && "divider",
      own && { label: tr("common.edit"), icon: <Pencil size={16} />, onSelect: () => setEditing(m.id) },
      own && { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => remove(m) },
    ];
  };

  // Finger (Teams mobil): Reaktionen stehen oben im Blatt, darunter die Aktionen; „Kopieren“ der App-Zwischenablage
  // wird „Text kopieren“, Link und „In Teams öffnen“ liegen unter „Mehr“
  const sheetEntries = (m: ChatMessage): MenuEntry[] => {
    const own = m.authorId === s.me;
    return [
      opts.threads ? { label: threadReplies(s, m.id).length ? tr("chat.openThread") : tr("chat.replyInThread"), icon: <MessageSquare size={16} />, onSelect: () => opts.onThread(m.id) } : { label: tr("common.reply"), icon: <Reply size={16} />, onSelect: () => opts.replyTo(m.id) },
      { label: tr("common.forward"), icon: <Forward size={16} />, opens: true, onSelect: () => setForward(m) },
      { label: tr("chat.asTask"), icon: <ListPlus size={16} />, opens: true, onSelect: () => pickTask(m) },
      !!m.text.trim() && { label: tr("mobil.copyText"), icon: <Copy size={16} />, onSelect: () => copyText(m.text, tr("common.copied")) },
      "divider",
      !m.parentId && { label: m.pinned ? tr("chat.resolve") : tr("chat.pin"), icon: m.pinned ? <PinOff size={16} /> : <Pin size={16} />, onSelect: () => mutate(m.pinned ? tr("chat.unpinned") : tr("common.pinned"), (d) => setPinned(d, m.id, !m.pinned)) },
      !m.parentId && m.authorId !== s.me && { label: tr("chat.unreadFromHere"), icon: <EyeOff size={16} />, onSelect: () => (markUnreadFrom(channel.id, m.at), toast(tr("common.markedAsUnread"))) },
      {
        label: tr("mobil.more"),
        icon: <MoreHorizontal size={16} />,
        hint: tr("mobil.linkAndTeams"),
        items: [{ label: tr("common.copyLink"), icon: <Link2 size={16} />, onSelect: () => copyText(teamsMessage(s, channel, m.id), tr("common.linkCopied")) }, openInEntry("teams", teamsMessage(s, channel, m.id))],
      },
      own && "divider",
      own && { label: tr("common.edit"), icon: <Pencil size={16} />, onSelect: () => setEditing(m.id) },
      own && { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => remove(m) },
    ];
  };

  const api = useRef<MessageApi>(null!);
  api.current = {
    menuAt: (e, m) => (isFinger() ? setSheetFor(m) : menu.openAt(e, entries(m), tr("common.message"))),
    menuBelow: (el, m) => (isFinger() ? setSheetFor(m) : menu.openBelow(el, entries(m), tr("common.message"))),
    emoji: (el, m) => {
      setEmojiFor(m);
      emoji.open(el);
    },
    react,
    reply,
    forward: (m) => setForward(m),
    task: (_el, m) => pickTask(m),
    jump: opts.jump,
    preview: (att) => setPreview(att),
    saveAs: (m, att) => setSaveAs({ m, att }),
    attMenu: (e, m, att) =>
      menu.openAt(e, [
        { label: tr("common.preview"), icon: <Search size={16} />, onSelect: () => setPreview(att) },
        // Datei aus SharePoint/OneDrive: dort öffnen (Bearbeiten, Versionen, Freigabe wie in Teams)
        !!att.graph?.webUrl && !!att.graph.extra?.share && { label: tr("teams.openInBrowser"), icon: <ExternalLink size={16} />, onSelect: () => openContentUrl(att.graph!.webUrl!) },
        { label: tr("common.saveAs"), icon: <Upload size={16} />, opens: true, onSelect: () => setSaveAs({ m, att }) },
        { label: tr("common.forward"), icon: <Forward size={16} />, opens: true, onSelect: () => setForward(m) },
      ]),
    resend: (m) => mutate(tr("chat.sendAgain"), (d) => void resendChat(d, m.id)),
    saveEdit: (m, text) => {
      if (text.trim() && text.trim() !== m.text) mutate(tr("chat.messageEdited"), (d) => void editChat(d, m.id, text));
      setEditing(null);
    },
    cancelEdit: () => setEditing(null),
    openThread: (m) => opts.onThread(m.id),
  };

  const elements = (
    <>
      {menu.element}
      {sheetFor && (
        <MessageSheet
          m={s.chat.find((x) => x.id === sheetFor.id) ?? sheetFor}
          me={s.me}
          entries={() => sheetEntries(sheetFor)}
          onReact={(e) => react(sheetFor, e)}
          onMoreReactions={() => {
            const el = document.querySelector<HTMLElement>(`[data-msg="${CSS.escape(sheetFor.id)}"]`);
            if (!el) return;
            setEmojiFor(sheetFor);
            emoji.open(el);
          }}
          onClose={() => setSheetFor(null)}
        />
      )}
      {emoji.render(
        (close) => (
          <EmojiGrid
            onPick={(e) => {
              close();
              if (emojiFor) react(emojiFor, e);
            }}
          />
        ),
        { label: tr("chat.reaction"), className: "cht-emoji-pop" },
      )}
      {forward && (
        <ForwardDialog
          s={s}
          preview={forward.text || forward.attachments?.map((a) => a.name).join(", ") || ""}
          onClose={() => setForward(null)}
          onForward={(target, comment) => {
            let id: ID | null = null;
            mutate(tr("chat.forwarded"), (d) => {
              id = forwardChat(d, forward.id, target, comment);
            });
            setForward(null);
            const t = getState().channels.find((c) => c.id === target);
            const msg = id;
            if (msg && t) toast(tr("chat.forwardedTo", { channelTitle: channelTitle(getState(), t) }), { label: tr("common.open2"), run: () => (t.kind === "channel" && t.projectId ? navigate({ projectId: t.projectId, tab: "chat", item: msg }) : navigate({ scope: "personal", tab: "chat", item: msg })) });
          }}
        />
      )}
      {preview && <PreviewDialog att={preview} onClose={() => setPreview(null)} />}
      {saveAs && (
        <SaveAttachment
          s={s}
          projectId={projectId}
          att={saveAs.att}
          onClose={() => setSaveAs(null)}
          onSave={(target: Target) => {
            let file: { id: ID } | null = null;
            mutate(tr("common.fileSaved"), (d) => {
              file = saveChatAttachmentTo(d, saveAs.m.id, saveAs.att.id, target);
            });
            const name = saveAs.att.name;
            setSaveAs(null);
            const fid = (file as { id: ID } | null)?.id;
            const pid = s.fileRoots.find((r) => r.id === target.rootId)?.projectId ?? null;
            if (fid) toast(tr("common.saved", { name }), { label: tr("common.show2"), run: () => (pid ? navigate({ projectId: pid, tab: "files", item: fid }) : navigate({ scope: target.rootId === COMPANY_ROOT ? "company" : "personal", tab: "files", item: fid })) });
          }}
        />
      )}
    </>
  );
  return { api, elements, editing, setEditing, menu };
}

// ---------------------------------------------------------------- Verlauf

export function Conversation(props: { s: State; channel: ChatChannel; liest?: boolean; inProject: boolean; highlight?: ID; threadOpen: ID | null; onThread: (id: ID | null) => void; onBack?: () => void; showBack: boolean }) {
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const { s, channel } = props;
  const mobile = useMobile();
  const { roots, replies, byId } = useChannelIndex(s, channel.id);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [replyTo, setReplyTo] = useState<ID | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [hit, setHit] = useState(0);
  // Ablegen auf den Chat (gemeinsames Ziehen, docs/INTERAKTION.md Abschnitt 5): Projektobjekte als Verweiskarte in
  // den Komponisten, Dateien aus dem System als Anhang, Nachrichten aus anderen Unterhaltungen weiterleiten
  const zone = useDropZone<HTMLDivElement>({
    resolve: (t, p) => {
      const box = t.closest(".cht-conv")?.querySelector<HTMLElement>(".cht-composer-box");
      if (p.kind === "os") return { key: "chat-composer", el: box, label: tr("common.addAsAttachment"), effect: "copy", run: (q) => composer.current?.addFiles(Array.from(q.data?.files ?? [])) };
      if (p.kind === "chat") {
        const ids = p.items.filter((i) => i.channelId !== channel.id).map((i) => i.id);
        if (!ids.length) return null;
        return {
          key: "chat-forward",
          label: tr("chat.forwardHere"),
          effect: "copy",
          run: () => {
            mutate(tr("chat.forwarded"), (d) => ids.forEach((id) => forwardChat(d, id, channel.id)));
            dropDone(ids.length === 1 ? tr("chat.messageForwarded") : tr("chat.messagesForwarded", { count: ids.length }));
          },
        };
      }
      if (!chatRefsOf(p).length) return null;
      return { key: "chat-composer", el: box, label: p.items.length > 1 ? tr("chat.insertAsReferences") : tr("chat.insertAsReference"), effect: "link", run: (q) => composer.current?.addRefs(chatRefsOf(q)) };
    },
  });
  const [jumped, setJumped] = useState<ID | null>(null);
  const isMuted = !!muted.use()[channel.id];

  // „Neu“: erste ungelesene Nachricht beim Öffnen (bleibt stehen, bis man den Chat wechselt)
  const [firstNew] = useState(() => {
    const since = readSince(s.chat, s.me, reads.get(), channel.id);
    return roots.find((m) => m.authorId !== s.me && m.at > since && !m.deleted)?.id ?? null;
  });
  const lastAny = useMemo(() => Array.from(byId.values()).reduce((a, m) => (m.at > a ? m.at : a), ""), [byId]);
  // gelesen nur, wenn man hinsieht (#278): Fenster sichtbar und vorn – sonst markierte ein offener Chat im Hintergrund
  // (minimiert, Infobereich, anderes Programm vorn) jede neue Nachricht still als gelesen, auch in Teams
  useEffect(() => {
    if (!lastAny) return;
    const mark = () => {
      if (typeof document === "undefined" || (document.visibilityState === "visible" && document.hasFocus())) markRead(channel.id, lastAny);
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [channel.id, lastAny]);

  // ---------------------------------------------------------- Fenster und Scrollen
  const indexOf = useCallback((id: ID) => roots.findIndex((m) => m.id === id), [roots]);
  const [start, setStart] = useState(() => {
    const anchor = [props.highlight && byId.get(props.highlight)?.parentId ? byId.get(props.highlight)!.parentId! : props.highlight, firstNew].map((id) => (id ? roots.findIndex((m) => m.id === id) : -1)).filter((i) => i >= 0);
    return Math.max(0, Math.min(roots.length - WINDOW, ...anchor.map((i) => i - 20)));
  });
  const from = Math.max(0, Math.min(start, roots.length - 1));
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // „Zu den neuesten“ erst, wenn die neueste Nachricht ganz aus dem Bild ist (oder neue darunter warten; Slack, Teams)
  const [far, setFar] = useState(false);
  // Ende springt zur neuesten; Pos1 nicht (oben lädt der Verlauf ältere Nachrichten nach)
  const endKey = useListJump({ button: false, top: false });
  const [seen, setSeen] = useState(roots.length);
  const grow = useRef<{ height: number; top: number } | null>(null);
  const pending = useRef<ID | null>(null);

  const toBottom = (smooth = false) => {
    const el = body.current;
    if (!el) return;
    stick.current = true;
    // weich nur ohne „Bewegung reduzieren“ (scrollToEdge prüft das)
    if (smooth) scrollToEdge(el, true);
    else el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
  };
  const jump = useCallback(
    (id: ID) => {
      const root = byId.get(id)?.parentId ?? id;
      const i = indexOf(root);
      if (i < 0) return;
      setJumped(root);
      if (i < from) {
        pending.current = root;
        setStart(Math.max(0, i - 20));
        return;
      }
      stick.current = false;
      body.current?.querySelector(`[data-msg="${CSS.escape(root)}"]`)?.scrollIntoView({ block: "center" });
    },
    [byId, indexOf, from],
  );

  useEffect(() => {
    if (!jumped) return;
    const t = setTimeout(() => setJumped(null), 2400);
    return () => clearTimeout(t);
  }, [jumped]);

  // Strg F sucht im Verlauf (wie in Teams)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f" || e.shiftKey || e.altKey) return;
      if (document.querySelector(".app-dialog-backdrop, .app-cpeek")) return;
      e.preventDefault();
      setQuery((x) => x ?? "");
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".cht-search input")?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // erstes Bild: hervorgehobene Nachricht, sonst „Neu“ (wenn weiter oben), sonst unten
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const target = props.highlight ? el.querySelector(`[data-msg="${CSS.escape(byId.get(props.highlight)?.parentId ?? props.highlight)}"]`) : null;
    const marker = !target && firstNew ? el.querySelector<HTMLElement>(".cht-new") : null;
    if (target) {
      stick.current = false;
      target.scrollIntoView({ block: "center" });
    } else if (marker && el.scrollHeight - (marker.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop) > el.clientHeight) {
      stick.current = false;
      el.scrollTop = marker.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 48;
    } else el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.highlight]);

  // nach dem Nachladen älterer Nachrichten Position halten bzw. Sprungziel zeigen
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (pending.current) {
      const id = pending.current;
      pending.current = null;
      stick.current = false;
      el.querySelector(`[data-msg="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
    } else if (grow.current) {
      el.scrollTop = grow.current.top + (el.scrollHeight - grow.current.height);
    }
    grow.current = null;
  }, [from]);

  // unten verankert bleiben (neue Nachrichten, Bilder laden, Reaktionen)
  useEffect(() => {
    const el = body.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (stick.current) setSeen(roots.length);
  }, [roots.length]);

  const onScroll = () => {
    const el = body.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const bottom = gap < 48;
    stick.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (gap > el.clientHeight !== far) setFar(gap > el.clientHeight);
    if (bottom && seen !== roots.length) setSeen(roots.length);
    if (el.scrollTop < 400 && from > 0 && !grow.current) {
      grow.current = { height: el.scrollHeight, top: el.scrollTop };
      setStart(Math.max(0, from - PAGE));
    }
  };

  // ---------------------------------------------------------- Suche im Verlauf (Springen von Treffer zu Treffer)
  const q = (query ?? "").trim().toLowerCase();
  const hits = useMemo(() => (q ? roots.filter((m) => !m.deleted && (m.text.toLowerCase().includes(q) || replies.get(m.id)?.some((r) => r.text.toLowerCase().includes(q)) || m.attachments?.some((a) => a.name.toLowerCase().includes(q)))) : []), [q, roots, replies]);
  useEffect(() => setHit(hits.length - 1), [q, hits.length]);
  const current = hits[hit];
  useEffect(() => {
    if (current) jump(current.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);
  const step = (dir: -1 | 1) => hits.length && setHit((h) => (h + dir + hits.length) % hits.length);

  // ---------------------------------------------------------- Aktionen, Zwischenablage, Ablegen
  const actions = useActions(s, channel, { threads: channel.kind === "channel", onThread: (id) => props.onThread(id), jump, replyTo: setReplyTo, place: "verlauf" });
  const { api, editing, setEditing } = actions;

  useClipTarget({
    kinds: ["chat"],
    describe: (_kind, ids) => describeMessages(getState(), ids),
    paste: (own, ext) => {
      if (own?.kind === "chat") {
        const ids = own.ids.filter((id) => getState().chat.some((m) => m.id === id && !m.deleted));
        if (!ids.length) return false;
        mutate(tr("chat.forwarded"), (d) => ids.forEach((id) => forwardChat(d, id, channel.id)));
        toast(ids.length === 1 ? tr("chat.messagePasted") : tr("chat.messagesPasted", { count: ids.length }), { label: tr("common.undo"), run: undoThis() });
        return true;
      }
      if (own) {
        const refs = clipRefs(getState(), own);
        if (!refs.length) return false;
        composer.current?.addRefs(refs);
        return true;
      }
      if (!ext.text.trim()) return false;
      composer.current?.insertText(ext.text);
      return true;
    },
  });

  // Dateien/Bilder einfügen, wenn der Fokus nicht im Eingabefeld steht
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!paneHasFocus()) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, [contenteditable]") || document.querySelector(".app-dialog-backdrop")) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      composer.current?.addFiles(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const editLast = () => {
    const last = [...roots].reverse().find((m) => m.authorId === s.me && !m.deleted);
    if (!last) return;
    setEditing(last.id);
    jump(last.id);
  };

  // ---------------------------------------------------------- Kopf
  const others = channel.memberIds.filter((id) => id !== s.me).map((id) => s.people.find((p) => p.id === id)?.email).filter((e): e is string => !!e);
  const members = channel.memberIds.map((id) => s.people.find((p) => p.id === id)).filter((p): p is Person => !!p);
  const pinned = pinnedOf(s, channel.id);
  const project = s.projects.find((p) => p.id === channel.projectId);
  // Android (Größenabgleich mit WhatsApp/Teams, 21.11.2026): eine Kopfleiste statt zwei. Im Projekt stehen Mitglieder
  // und „…“ in der Kopfleiste der App, sonst Avatar, Name und Symbole in der Zurück-Leiste; die Suche öffnet die
  // zweite Zeile nur, solange gesucht wird.
  const oneBar = mobile && android && query === null;
  const headMenu = (): MenuEntry[] => [
    oneBar && props.inProject && { label: tr("chat.searchHistory"), icon: <Search size={16} />, onSelect: () => setQuery("") },
    mobile && { label: tr("chat.meetNow"), icon: <Video size={16} />, onSelect: () => openAppLink(teamsMeetNow(s, channel)) },
    channel.kind === "chat" && others.length > 0 && { label: tr("common.call"), icon: <Phone size={16} />, onSelect: () => openAppLink(teamsCall(others)) },
    pinned.length > 0 && { label: tr("chat.pinned", { count: pinned.length }), icon: <Pin size={16} />, items: pinned.map((m) => ({ label: `${s.people.find((p) => p.id === m.authorId)?.name.split(" ")[0]}: ${(m.text || m.attachments?.[0]?.name || "").slice(0, 60)}`, onSelect: () => jump(m.id) })) },
    { label: isMuted ? tr("chat.unmute") : tr("chat.mute"), icon: isMuted ? <Bell size={16} /> : <BellOff size={16} />, onSelect: () => setMuted(channel.id, !isMuted) },
    { label: tr("common.copyLink"), icon: <Link2 size={16} />, onSelect: () => void navigator.clipboard?.writeText(teamsConversation(s, channel)).then(() => toast(tr("common.linkCopied")), () => toast(tr("common.clipboardNotAvailable"))) },
    "divider",
    openInEntry("teams", teamsChannelSettings(s, channel), channel.kind === "channel" ? tr("chat.manageChannelInTeams") : tr("chat.chatSettingsInTeams")),
    openInEntry("teams", teamsConversation(s, channel)),
  ];
  const memberMenu = (): MenuEntry[] =>
    members.map((p) => ({
      label: p.id === s.me ? tr("chat.you", { name: p.name }) : p.name,
      icon: <Avatar person={p} size={18} title={false} />,
      hint: p.title,
      disabled: p.id === s.me,
      onSelect: () => {
        let id = "";
        mutate(tr("chat.chatCreated2"), (d) => {
          id = createChat(d, [p.id]);
        });
        navigate({ scope: "personal", projectId: null, tab: "chat", item: id });
      },
    }));

  // ---------------------------------------------------------- Zeilen
  const rows: ReactNode[] = [];
  let day: { key: string; label: string; items: ReactNode[] } | null = null;
  const flush = () => day && rows.push(<section key={day.key} className="cht-daygroup"><div className="cht-day"><span>{day.label}</span></div>{day.items}</section>);
  for (let i = from; i < roots.length; i += 1) {
    const m = roots[i]!;
    const prev = roots[i - 1];
    if (!day || !sameDay(day.key, m.at)) {
      flush();
      day = { key: m.at, label: dayLabel(m.at), items: [] };
    }
    const isNew = m.id === firstNew;
    if (isNew)
      day!.items.push(
        <div key="neu" className="cht-new" role="separator">
          <span>{tr("common.new")}</span>
        </div>,
      );
    const compact = !!prev && i !== from && !isNew && sameDay(prev.at, m.at) && prev.authorId === m.authorId && !prev.deleted && new Date(m.at).getTime() - new Date(prev.at).getTime() < GROUP_MS && !replies.get(prev.id)?.length;
    day!.items.push(
      <Message
        key={m.id}
        m={m}
        author={s.people.find((p) => p.id === m.authorId)}
        own={m.authorId === s.me}
        compact={compact && !(mobile && channel.kind === "channel")}
        layout={mobile ? (channel.kind === "channel" ? "post" : "bubble") : undefined}
        quoted={m.replyTo ? byId.get(m.replyTo) ?? s.chat.find((x) => x.id === m.replyTo) : undefined}
        replies={replies.get(m.id) ?? NO_REPLIES}
        threads={channel.kind === "channel"}
        editing={editing === m.id}
        highlight={props.highlight === m.id || current?.id === m.id || jumped === m.id}
        query={q}
        threadOpen={props.threadOpen === m.id}
        people={s.people}
        me={s.me}
        api={api}
      />,
    );
  }
  flush();

  const unseen = roots.slice(seen).filter((m) => m.authorId !== s.me).length;
  const title = channelTitle(s, channel);

  return (
    <div
      ref={zone}
      className={`cht-conv${mobile && channel.kind !== "channel" && channel.memberIds.length <= 2 ? " is-direct" : ""}`}
      // Systemdateien direkt annehmen (auch ohne Zeigerposition); das gemeinsame Ziehen zeigt nur den Hinweis
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        composer.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {oneBar ? (
        <>
          {props.onBack && props.showBack && <DetailBack icon={<ArrowLeft size={18} />} onBack={props.onBack} />}
          {props.inProject ? (
            <NavActions slot={TITLEBAR_SLOT}>
              <span className="cht-tb">
                <button type="button" className="cht-tb-members" aria-label={tr("chat.membersCount", { count: members.length })} onClick={(e) => actions.menu.openBelow(e.currentTarget, memberMenu(), tr("chat.members"))}>
                  {/* ohne mich: mein Avatar steht daneben als Konto */}
                  <AvatarStack people={members.filter((p) => p.id !== s.me)} size={24} max={members.length > 4 ? 2 : 3} />
                </button>
                <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={20} />} onClick={(e) => actions.menu.openBelow(e.currentTarget, headMenu(), "Chat")} />
              </span>
            </NavActions>
          ) : (
            <NavActions>
              <span className="cht-nav">
                <ChannelIcon s={s} c={channel} size={36} />
                <span className="cht-head-title">
                  <span className="cht-head-name app-ellipsis">
                    {title}
                    {isMuted && <BellOff size={13} aria-label={tr("chat.muted")} />}
                  </span>
                  <span className="cht-head-sub app-ellipsis">{channel.kind === "channel" ? tr("chat.channel", { teamName: teamNameOf(s, channel) }) : channel.memberIds.length > 2 ? tr("chat.people", { count: channel.memberIds.length }) : (s.people.find((p) => p.id === channel.memberIds.find((x) => x !== s.me))?.title ?? tr("common.chat"))}</span>
                </span>
                <span className="app-spacer" />
                <IconBtn label={tr("chat.searchHistory")} icon={<Search size={20} />} onClick={() => setQuery("")} />
                {channel.graph?.extra?.joinUrl && <OpenInButton app="teams" url={channel.graph.extra.joinUrl} compact label={tr("calendar.join")} />}
                <OpenInButton app="teams" url={teamsConversation(s, channel)} compact label={tr("common.openInTeams")} />
                <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={20} />} onClick={(e) => actions.menu.openBelow(e.currentTarget, headMenu(), "Chat")} />
              </span>
            </NavActions>
          )}
        </>
      ) : (
      <div className={`${props.inProject ? "app-toolbar" : "app-pane-head"} cht-head`}>
        {props.onBack && props.showBack && <DetailBack icon={<ArrowLeft size={18} />} onBack={props.onBack} />}
        {props.inProject ? (
          <button type="button" className="cht-head-members" data-tip={members.map((p) => p.name).join(", ")} onClick={(e) => actions.menu.openBelow(e.currentTarget, memberMenu(), tr("chat.members"))}>
            <AvatarStack people={members} size={22} max={5} />
            <span>{tr("chat.membersCount", { count: members.length })}</span>
          </button>
        ) : (
          <>
            <ChannelIcon s={s} c={channel} size={28} />
            <div className="cht-head-title">
              <span className="cht-head-name app-ellipsis">
                {title}
                {isMuted && <BellOff size={13} aria-label={tr("chat.muted")} />}
              </span>
              <span className="cht-head-sub app-ellipsis">{channel.kind === "channel" ? tr("chat.channel", { teamName: teamNameOf(s, channel) }) : channel.memberIds.length > 2 ? tr("chat.people", { count: channel.memberIds.length }) : (s.people.find((p) => p.id === channel.memberIds.find((x) => x !== s.me))?.title ?? tr("common.chat"))}</span>
            </div>
          </>
        )}
        <span className="app-spacer" />
        {query === null ? (
          <IconBtn label={tr("chat.searchHistory")} shortcut={kbd("Mod F")} icon={<Search size={16} />} onClick={() => setQuery("")} />
        ) : (
          <label className="app-search cht-search">
            <Search size={14} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("chat.searchHistory")}
              aria-label={tr("chat.searchHistory")}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery(null);
                else if (e.key === "Enter") step(e.shiftKey ? 1 : -1);
              }}
            />
            {q && <span className="cht-search-count app-num">{hits.length ? `${hits.length - hit}/${hits.length}` : "0"}</span>}
            {q && hits.length > 1 && (
              <>
                <IconBtn small label={tr("chat.olderResult")} icon={<ChevronUp size={14} />} onClick={() => step(-1)} />
                <IconBtn small label={tr("chat.newerResult")} icon={<ChevronDown size={14} />} onClick={() => step(1)} />
              </>
            )}
            <IconBtn small label={tr("common.closeSearch")} icon={<X size={13} />} onClick={() => setQuery(null)} />
          </label>
        )}
        {!mobile && !props.inProject && (
          <button type="button" className="cht-members" aria-label={tr("chat.members")} data-tip={members.map((p) => p.name).join(", ")} onClick={(e) => actions.menu.openBelow(e.currentTarget, memberMenu(), tr("chat.members"))}>
            <AvatarStack people={members} size={22} max={4} />
          </button>
        )}
        {/* Besprechungschat: wie Teams „Teilnehmen“ (gleicher Baustein wie im Kalender) */}
        {channel.graph?.extra?.joinUrl && <OpenInButton app="teams" url={channel.graph.extra.joinUrl} compact={mobile} label={tr("calendar.join")} />}
        {!mobile && !channel.graph?.extra?.joinUrl && (
          <Btn variant="ghost" icon={<Video size={15} />} tip={tr("chat.meetNowInTeams")} onClick={() => openAppLink(teamsMeetNow(s, channel))}>
            {!calmUi && <span className="cht-label">{tr("chat.discuss")}</span>}
          </Btn>
        )}
        <span className="cht-open-in" data-tip={channel.kind === "channel" ? `${teamNameOf(s, channel)} › ${title}` : tr("chat.chat", { title })}>
          <OpenInButton app="teams" url={teamsConversation(s, channel)} compact={mobile} label={tr("common.openInTeams")} />
        </span>
        <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => actions.menu.openBelow(e.currentTarget, headMenu(), "Chat")} />
      </div>
      )}
      {channel.createError && (
        <div className="cht-create-error" role="alert">
          <AlertCircle size={14} />
          <span className="cht-create-error-text">
            {tr("chat.notCreated")}: {channel.createError.text}
          </span>
          <Btn variant="ghost" icon={<RotateCw size={13} />} onClick={() => mutate(tr("chat.createAgain"), (d) => void retryCreateChat(d, channel.id))}>
            {tr("chat.createAgain")}
          </Btn>
        </div>
      )}
      {pinned.length > 0 && (
        <div className="cht-pinned">
          <Pin size={14} />
          <button type="button" className="cht-pinned-text" onClick={() => jump(pinned[0]!.id)}>
            <span className="cht-pinned-author">{s.people.find((p) => p.id === pinned[0]!.authorId)?.name.split(" ")[0]}</span>
            <span className="app-ellipsis">{pinned[0]!.text || pinned[0]!.attachments?.[0]?.name}</span>
          </button>
          {pinned.length > 1 && (
            <button type="button" className="cht-pinned-more" onClick={(e) => actions.menu.openBelow(e.currentTarget, pinned.map((m) => ({ label: `${s.people.find((p) => p.id === m.authorId)?.name.split(" ")[0]}: ${(m.text || m.attachments?.[0]?.name || "").slice(0, 60)}`, onSelect: () => jump(m.id) })), tr("common.pinned"))}>
              {pinned.length} {tr("chat.pinned2")}
            </button>
          )}
          <IconBtn small label={tr("chat.resolve")} icon={<PinOff size={14} />} onClick={() => mutate(tr("chat.unpinned"), (d) => setPinned(d, pinned[0]!.id, false))} />
        </div>
      )}
      <div className="cht-body" ref={mergeRefs(body, endKey.ref)} onScroll={onScroll} role="log" aria-label={tr("chat.history", { title })}>
        <div className="cht-content" ref={content}>
          {from > 0 && <div className="cht-loading">{tr("chat.olderMessages")}</div>}
          {from === 0 && roots.length > 0 && (
            <div className="cht-start">
              <ChannelIcon s={s} c={channel} size={40} />
              <div>
                <div className="cht-start-title">{project ? project.name : title}</div>
                <div className="cht-start-sub">{channel.kind === "channel" ? tr("chat.startOfTheChannel", { teamName: teamNameOf(s, channel) }) : tr("chat.startOfTheChat")}</div>
              </div>
            </div>
          )}
          {/* erster Abgleich läuft: der Verlauf ist nur noch nicht gelesen (Ladeanzeige statt „Noch keine Nachrichten“) */}
          {roots.length === 0 && !!channel.graph && (props.liest || firstReadPending(s)) && <Lesestand liest bereich={channel.kind === "chat" ? "chats" : "channels"}><Loading fill /></Lesestand>}
          {roots.length === 0 && !(channel.graph && (props.liest || firstReadPending(s))) && (
            <Empty laden={channel.kind === "chat" ? "chats" : "channels"} icon={<MessageSquarePlus size={22} />} action={<Btn onClick={() => composer.current?.focus()}>{tr("chat.writeAMessage")}</Btn>}>
              {tr("chat.noMessagesYet")}
            </Empty>
          )}
          {rows}
        </div>
        {!atBottom && (far || unseen > 0) && (
          <JumpButton
            down
            className="cht-jump"
            label={tr("chat.jumpToLatest")}
            text={unseen ? (unseen === 1 ? tr("chat.n1NewMessage") : tr("chat.newMessages", { count: unseen })) : tr("chat.jumpToLatest")}
            strong={unseen > 0}
            onClick={() => (setSeen(roots.length), setJumped(null), toBottom(true))}
          />
        )}
      </div>
      <Composer
        ref={composer}
        s={s}
        channel={channel}
        placeholder={mobile ? (channel.kind === "channel" ? tr("mobil.newPost") : tr("common.message")) : tr("chat.message2", { title })}
        replyTo={replyTo}
        onReplyTo={setReplyTo}
        onEditLast={editLast}
        onSent={() => {
          setSeen(roots.length + 1);
          setJumped(null);
          requestAnimationFrame(() => toBottom());
        }}
      />
      {actions.elements}
    </div>
  );
}

// ---------------------------------------------------------------- Thread (rechts angedockt)

export function ThreadPane({ s, channel, rootId, onClose, onBack }: { s: State; channel: ChatChannel; rootId: ID; onClose: () => void; onBack?: () => void }) {
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const { replies, byId } = useChannelIndex(s, channel.id);
  const root = byId.get(rootId) ?? s.chat.find((m) => m.id === rootId)!;
  const list = replies.get(rootId) ?? NO_REPLIES;
  const [quote, setQuote] = useState<ID | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const jump = (id: ID) => body.current?.querySelector(`[data-msg="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  const actions = useActions(s, channel, { threads: false, onThread: () => undefined, jump, replyTo: setQuote, place: "thread" });
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [list.length]);
  // Handy: Thread zum Lesen öffnen – die Tastatur verdeckte sonst gleich den Verlauf (Teams mobil fokussiert nicht)
  const mobileThread = useMobile();
  useEffect(() => void (!mobileThread && composer.current?.focus()), [rootId, mobileThread]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if (e.key !== "Escape" || e.defaultPrevented || overlayOpen()) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(".cht-search") || (t?.closest?.("textarea") && (t as HTMLTextAreaElement).value)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const editLast = () => {
    const last = [...list].reverse().find((m) => m.authorId === s.me && !m.deleted);
    if (last) actions.setEditing(last.id);
  };
  const item = (m: ChatMessage, i: number, all: readonly ChatMessage[]) => {
    const prev = all[i - 1];
    const compact = !!prev && prev.authorId === m.authorId && sameDay(prev.at, m.at) && new Date(m.at).getTime() - new Date(prev.at).getTime() < GROUP_MS;
    return (
      <Message
        key={m.id}
        m={m}
        author={s.people.find((p) => p.id === m.authorId)}
        own={m.authorId === s.me}
        compact={compact}
        layout={mobileThread ? "bubble" : undefined}
        quoted={m.replyTo ? byId.get(m.replyTo) : undefined}
        replies={NO_REPLIES}
        threads={false}
        editing={actions.editing === m.id}
        highlight={false}
        query=""
        threadOpen={false}
        people={s.people}
        me={s.me}
        api={actions.api}
      />
    );
  };
  return (
    <div className="cht-thread">
      <PopupHead
        className="app-pane-head cht-thread-head"
        back={onBack && <DetailBack icon={<ArrowLeft size={18} />} onBack={onBack} />}
        title={
          <div className="cht-head-title">
            <span className="cht-head-name">{tr("chat.thread")}</span>
            <span className="cht-head-sub app-ellipsis">{channelTitle(s, channel)}</span>
          </div>
        }
        close={onBack ? undefined : { label: tr("chat.closeThread"), shortcut: "Esc", onClick: onClose }}
      />
      <div className="cht-body" ref={body}>
        <div className="cht-content">
          {item(root, 0, [root])}
          <div className="cht-thread-count">
            <span>{list.length === 0 ? tr("chat.noRepliesYet") : list.length === 1 ? tr("chat.n1Reply") : tr("chat.replies", { count: list.length })}</span>
          </div>
          {list.map((m, i) => (
            <Fragment key={m.id}>{item(m, i, list)}</Fragment>
          ))}
        </div>
      </div>
      <Composer ref={composer} s={s} channel={channel} parentId={rootId} placeholder={tr("common.reply")} replyTo={quote} onReplyTo={setQuote} onEditLast={editLast} onSent={() => undefined} />
      {actions.elements}
    </div>
  );
}
