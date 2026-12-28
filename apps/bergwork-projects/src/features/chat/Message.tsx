// Eine Nachricht im Verlauf: Kopf nur am Anfang einer Gruppe, Zeit sonst beim Hover, Hover-Leiste
// (Reaktion, Antworten, Weiterleiten, Aufgabe, …), Rechtsklick = dasselbe Menü, Reaktionen als Chips, Thread-Zeile.
// Nachrichten sind gemerkt (React.memo): Bei langen Verläufen zeichnet nur, was sich geändert hat.

import { LocLink } from "../locate/LocLinks";
import { splitLinks } from "../../domain/link-text";
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type MutableRefObject, type ReactNode } from "react";
import { AlertCircle, ChevronRight, Clock, Copy, Forward, ListPlus, MessageSquare, MoreHorizontal, Pin, Reply, RotateCw, SmilePlus } from "../../ui/icons";
import type { Attachment, ChatMessage, ID, Person } from "../../domain/types";
import { getMode, getState } from "../../store/store";
import { splitMentions } from "../../domain/chat";
import { inlineRefs, splitRefs } from "../../domain/chat-refs";
import { FOLD_LINES, lineCount, splitCode, splitInline } from "../../domain/chat-code";
import { linkLabels, splitChatLinks } from "../../domain/chat-links";
import { toast } from "../../store/ui";
import { fmtDate, fmtRelative, fmtTime } from "../../domain/dates";
import { Avatar, AvatarStack, Btn, IconBtn, useMobile } from "../../ui/primitives";
import { AttachmentCard, QUICK, RefCard, RefInline } from "./parts";
import { ChatCards } from "./Cards";
import { startDrag } from "../../ui/dnd";
import { android } from "../../shell/theme";
import { t } from "../../i18n";
import "../../i18n/mobil";

/** Aktionen kommen über eine stabile Referenz, damit gemerkte Nachrichten nicht wegen neuer Callbacks neu zeichnen */
export interface MessageApi {
  menuAt: (e: ReactMouseEvent | { clientX: number; clientY: number }, m: ChatMessage) => void;
  menuBelow: (el: HTMLElement, m: ChatMessage) => void;
  emoji: (el: HTMLElement, m: ChatMessage) => void;
  react: (m: ChatMessage, emoji: string) => void;
  reply: (m: ChatMessage) => void;
  forward: (m: ChatMessage) => void;
  task: (el: HTMLElement, m: ChatMessage) => void;
  jump: (id: ID) => void;
  preview: (att: Attachment) => void;
  saveAs: (m: ChatMessage, att: Attachment) => void;
  attMenu: (e: ReactMouseEvent, m: ChatMessage, att: Attachment) => void;
  saveEdit: (m: ChatMessage, text: string) => void;
  /** nicht angekommene eigene Nachricht neu senden */
  resend: (m: ChatMessage) => void;
  cancelEdit: () => void;
  openThread: (m: ChatMessage) => void;
}

export interface MessageProps {
  m: ChatMessage;
  author?: Person;
  own: boolean;
  compact: boolean;
  quoted?: ChatMessage;
  replies: readonly ChatMessage[];
  /** Antworten-Knopf öffnet den Thread (Kanal) statt zu zitieren (Chat, Thread) */
  threads: boolean;
  editing: boolean;
  highlight: boolean;
  query: string;
  threadOpen: boolean;
  /** Handy (Etappe 2, Teams mobil): Chat als Sprechblasen (eigene rechts, in Stein), Kanal als Beitragskarten */
  layout?: "bubble" | "post";
  /** Personen ändern sich selten; als Abhängigkeit für Namen in Erwähnungen und Reaktionen */
  people: readonly Person[];
  me: ID;
  api: MutableRefObject<MessageApi>;
}

const name = (people: readonly Person[], id: ID) => people.find((p) => p.id === id)?.name;
const JUMBO = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|‍|️|\s){1,12}$/u;

/** Teams-Systemhinweis (Besprechung gestartet/beendet): eine ruhige Zeile wie in Teams, mit „Teilnehmen“ */
function SystemLine({ m }: { m: ChatMessage }) {
  return (
    <div className="cht-system" data-msg={m.id}>
      <span>
        {m.system === "callStarted" ? t("teams.callStarted") : t("teams.callEnded")} · {fmtTime(m.at)}
      </span>
      {m.system === "callStarted" && <ChatCards cards={m.cards} channelId={m.channelId} meetingOnly />}
    </div>
  );
}

/**
 * Zustand einer eigenen Nachricht mit Microsoft 365: „Wird gesendet …“, bis Teams sie bestätigt hat; „Nicht gesendet“
 * mit Grund und „Erneut senden“, wenn sie oder ihr Anhang nicht angekommen ist (nie „gesendet“ ohne Beleg)
 */
function SendState({ m, api }: { m: ChatMessage; api: MutableRefObject<MessageApi> }) {
  if (m.sendError)
    return (
      <div className="cht-msg-state is-error" role="alert">
        <AlertCircle size={13} />
        <span className="cht-msg-state-text">
          {t("chat.notSent")}: {m.sendError.text}
        </span>
        <Btn variant="ghost" icon={<RotateCw size={13} />} onClick={() => api.current.resend(m)}>
          {t("chat.sendAgain")}
        </Btn>
      </div>
    );
  if (!m.graph && getMode() === "real")
    return (
      <div className="cht-msg-state is-pending">
        <Clock size={12} />
        <span className="cht-msg-state-text">{t("chat.sending")}</span>
      </div>
    );
  return null;
}

function MessageView(props: MessageProps) {
  return props.m.system ? <SystemLine m={props.m} /> : <MessageMain {...props} />;
}

function MessageMain(props: MessageProps) {
  const { m, api, people } = props;
  const mobile = useMobile();
  const replies = props.replies;
  const split = splitRefs(m.text);
  const jumbo = !!split.text && !split.cards.length && JUMBO.test(split.text) && [...split.text.replace(/\s|️|‍/g, "")].length <= 3;
  const stamp = `${fmtDate(m.at, { weekday: true, year: true })}, ${fmtTime(m.at)}`;

  // Ziehen über Avatar bzw. Kopfzeile (der Text bleibt markierbar): Nachricht wandert in Aufgaben, Mail, Notes …
  const drag = (e: ReactPointerEvent) =>
    !m.deleted && !props.editing && startDrag(e, () => ({ kind: "chat", items: [{ kind: "chat", id: m.id, title: (linkLabels(split.text) || m.attachments?.[0]?.name || t("common.message")).replace(/\s+/g, " ").slice(0, 80), channelId: m.channelId }] }));

  const onContext = (e: ReactMouseEvent) => {
    if (m.deleted || (e.target as HTMLElement).closest("textarea, input")) return;
    // markierter Text: „Kopieren“ steht oben im Menü der Nachricht (ui/menu.tsx, #286)
    api.current.menuAt(e, m);
  };

  return (
    <div
      data-msg={m.id}
      data-clip-kind={m.deleted ? undefined : "chat"}
      data-clip-id={m.deleted ? undefined : m.id}
      tabIndex={-1}
      className={`cht-msg${props.compact ? " is-compact" : ""}${props.own ? " is-own" : ""}${props.highlight ? " is-highlight" : ""}${props.threadOpen ? " is-thread-open" : ""}${props.editing ? " is-editing" : ""}${props.layout ? ` is-${props.layout}` : ""}`}
      onContextMenu={onContext}
      // Mobil gibt es kein Hover: langes Drücken öffnet die Aktionen (Teams mobil), Antippen öffnet nichts –
      // wer beim Lesen scrollt und tippt, soll kein Menü bekommen. Ohne Blasen/Karten (altes Layout) wie bisher.
      onClick={(e) => mobile && !props.layout && !m.deleted && !props.editing && !(e.target as HTMLElement).closest("button, a, input, textarea") && api.current.menuAt(e, m)}
    >
      <div className="cht-msg-gutter" onPointerDown={drag}>
        {props.compact ? (
          <time className="cht-msg-hover-time app-num" dateTime={m.at} data-tip={stamp}>
            {fmtTime(m.at)}
          </time>
        ) : (
          // Android: 32 dp wie Teams mobil (WhatsApp 28), sonst 36
          <Avatar person={props.author ?? { name: "?" }} size={mobile && android ? 32 : 36} title={false} />
        )}
      </div>
      <div className="cht-msg-main">
        {!props.compact && (
          <div className="cht-msg-head" onPointerDown={drag}>
            <span className="cht-msg-author">{props.author?.name ?? t("common.unknown")}</span>
            <time className="cht-msg-time app-num" dateTime={m.at} data-tip={stamp}>
              {fmtTime(m.at)}
            </time>
            {m.pinned && (
              <span className="cht-msg-pinned" data-tip={t("chat.pinnedBy", { value: props.me === m.pinned.by ? t("chat.you2") : name(people, m.pinned.by) })}>
                <Pin size={12} aria-label={t("common.pinned")} />
              </span>
            )}
          </div>
        )}
        {m.deleted ? (
          <div className="cht-msg-text is-deleted">{t("chat.thisMessageWasDeleted")}</div>
        ) : (
          <>
            {props.quoted && (
              <button type="button" className="cht-quote" onClick={() => api.current.jump(props.quoted!.id)}>
                <span className="cht-quote-author">{name(people, props.quoted.authorId) ?? t("common.unknown")}</span>
                <span className="cht-quote-text app-ellipsis">{props.quoted.deleted ? t("chat.thisMessageWasDeleted") : linkLabels(props.quoted.text) || props.quoted.attachments?.[0]?.name}</span>
              </button>
            )}
            <div className={m.forwardedFrom ? "cht-fwd" : undefined}>
              {m.forwardedFrom && (
                <div className="cht-fwd-head">
                  <Forward size={13} />
                  <span>
                    {t("chat.forwarded2")} {name(people, m.forwardedFrom.authorId) ?? t("common.unknown")}, {fmtDate(m.forwardedFrom.at)}
                  </span>
                </div>
              )}
              {props.editing ? (
                <EditBox m={m} api={api} />
              ) : (
                split.text && (
                  <div className={`cht-msg-text${jumbo ? " is-jumbo" : ""}`}>
                    <Text text={split.text} query={props.query} me={props.me} />
                    {m.edited && <span className="cht-edited">{t("chat.edited")}</span>}
                  </div>
                )
              )}
              {!props.editing && m.edited && !split.text && <span className="cht-edited">{t("chat.edited")}</span>}
              {split.cards.length > 0 && (
                <div className="cht-refs">
                  {split.cards.map((r) => (
                    <RefCard key={`${r.kind}:${r.id}`} target={r} />
                  ))}
                </div>
              )}
              {m.cards && m.cards.length > 0 && !m.deleted && <ChatCards cards={m.cards} channelId={m.channelId} />}
              {m.attachments && m.attachments.length > 0 && (
                <div className="cht-atts">
                  {m.attachments.map((a) => (
                    <AttachmentCard key={a.id} att={a} onOpen={() => api.current.preview(a)} onSave={() => api.current.saveAs(m, a)} onMenu={(e) => api.current.attMenu(e, m, a)} />
                  ))}
                </div>
              )}
            </div>
            {props.own && <SendState m={m} api={api} />}
            {m.reactions.length > 0 && (
              <div className="cht-reactions">
                {m.reactions.map((r) => (
                  <button
                    key={r.emoji}
                    type="button"
                    className={`cht-reaction${r.userIds.includes(props.me) ? " is-mine" : ""}`}
                    aria-pressed={r.userIds.includes(props.me)}
                    data-tip={r.userIds.map((id) => (id === props.me ? t("chat.you3") : name(people, id))).join(", ")}
                    onClick={() => api.current.react(m, r.emoji)}
                  >
                    <span className="cht-reaction-emoji">{r.emoji}</span>
                    <span className="app-num">{r.userIds.length}</span>
                  </button>
                ))}
                <button type="button" className="cht-reaction is-add" aria-label={t("chat.addReaction")} data-tip={t("chat.addReaction")} onClick={(e) => api.current.emoji(e.currentTarget, m)}>
                  <SmilePlus size={15} />
                </button>
              </div>
            )}
          </>
        )}
        {props.layout === "bubble" && (
          <time className="cht-btime app-num" dateTime={m.at}>
            {fmtTime(m.at)}
          </time>
        )}
        {props.layout === "post" && props.threads && !replies.length && !m.deleted && (
          <button type="button" className="cht-post-reply" onClick={() => api.current.reply(m)}>
            <Reply size={18} />
            {t("mobil.replyInThread")}
          </button>
        )}
        {replies.length > 0 && (
          <button type="button" className={`cht-replies${props.threadOpen ? " is-on" : ""}`} onClick={() => api.current.openThread(m)}>
            <AvatarStack people={Array.from(new Set(replies.map((r) => r.authorId))).map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p)} size={20} />
            <span className="cht-replies-count">{replies.length === 1 ? t("chat.n1Reply") : t("chat.replies", { count: replies.length })}</span>
            <span className="cht-replies-last">{t("chat.recent")} {fmtRelative(replies.at(-1)!.at)}</span>
            <span className="cht-replies-open">
              {t("chat.viewThread")} <ChevronRight size={14} />
            </span>
          </button>
        )}
      </div>
      {!m.deleted && !props.editing && !mobile && (
        <div className="cht-msg-tools" role="toolbar" aria-label={t("chat.messageActions")}>
          {QUICK.map((e) => (
            <button key={e} type="button" className="cht-tool-emoji" aria-label={t("chat.reaction2", { e })} data-tip={t("chat.reaction2", { e })} onClick={() => api.current.react(m, e)}>
              {e}
            </button>
          ))}
          <IconBtn small label={t("chat.addReaction")} icon={<SmilePlus size={15} />} onClick={(e) => api.current.emoji(e.currentTarget, m)} />
          <span className="cht-tools-sep" />
          <IconBtn small label={props.threads ? (replies.length ? t("chat.openThread") : t("chat.replyInThread")) : t("common.reply")} icon={props.threads ? <MessageSquare size={15} /> : <Reply size={15} />} onClick={() => api.current.reply(m)} />
          <IconBtn small label={t("common.forward")} icon={<Forward size={15} />} onClick={() => api.current.forward(m)} />
          <IconBtn small label={t("chat.asTask")} icon={<ListPlus size={15} />} onClick={(e) => api.current.task(e.currentTarget, m)} />
          <IconBtn small label={t("common.moreActions")} icon={<MoreHorizontal size={15} />} onClick={(e) => api.current.menuBelow(e.currentTarget, m)} />
        </div>
      )}
    </div>
  );
}

const sameReplies = (a: readonly ChatMessage[], b: readonly ChatMessage[]) => a === b || (a.length === b.length && a.at(-1) === b.at(-1) && a.every((x, i) => x.authorId === b[i]!.authorId));

export const Message = memo(MessageView, (a, b) => {
  for (const k of Object.keys(b) as (keyof MessageProps)[]) {
    if (k === "replies") {
      if (!sameReplies(a.replies, b.replies)) return false;
    } else if (a[k] !== b[k]) return false;
  }
  return true;
});

// ---------------------------------------------------------------- Bearbeiten

function EditBox({ m, api }: { m: ChatMessage; api: MutableRefObject<MessageApi> }) {
  const [draft, setDraft] = useState(m.text);
  const ta = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(320, el.scrollHeight + 2)}px`;
  }, [draft]);
  useEffect(() => {
    const el = ta.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <div className="cht-edit">
      <textarea
        ref={ta}
        rows={1}
        value={draft}
        aria-label={t("chat.editMessage")}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            api.current.saveEdit(m, draft);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            api.current.cancelEdit();
          }
        }}
      />
      <div className="cht-edit-actions">
        <span className="cht-edit-hint">{t("chat.escToCancelEnterTo")}</span>
        <Btn variant="ghost" onClick={() => api.current.cancelEdit()}>
          {t("common.cancel")}
        </Btn>
        <Btn variant="primary" disabled={!draft.trim()} onClick={() => api.current.saveEdit(m, draft)}>
          {t("common.save")}
        </Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Text: Erwähnungen, Links, Verweise, Treffer

/** Lange Nachricht ohne Codeblock (eingefügter Text): eingeklappt wie in Teams („Mehr anzeigen“) */
const FOLD_TEXT = FOLD_LINES * 2;

function Text({ text, query, me }: { text: string; query: string; me: ID }) {
  const segments = splitCode(text);
  if (segments.length === 1 && segments[0]!.kind === "text") {
    const plain = <Prose text={text} query={query} me={me} />;
    return lineCount(text) > FOLD_TEXT && !query ? <Fold>{plain}</Fold> : plain;
  }
  return (
    <>
      {segments.map((seg, i) =>
        seg.kind === "code" ? <CodeBlock key={i} code={seg.text} query={query} /> : <span key={i} className="cht-prose"><Prose text={seg.text} query={query} me={me} /></span>,
      )}
    </>
  );
}

/** Ein-/ausklappen; aufgeklappt bleibt es, bis man es wieder zuklappt */
function Fold({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={`cht-fold${open ? " is-open" : ""}`}>
      <span className="cht-fold-body">{children}</span>
      <button type="button" className="cht-fold-btn" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
        {t(open ? "chat.showLess" : "chat.showMore")}
      </button>
    </span>
  );
}

/** Codeblock wie in Teams: Festbreite, Kopieren; lange Blöcke eingeklappt */
function CodeBlock({ code, query }: { code: string; query: string }) {
  const copy = () => void navigator.clipboard?.writeText(code).then(() => toast(t("chat.codeCopied")), () => undefined);
  const block = (
    <span className="cht-code">
      <pre>
        <code>{highlight(code, query)}</code>
      </pre>
      <IconBtn small label={t("chat.copyCode")} icon={<Copy size={13} />} onClick={copy} />
    </span>
  );
  return lineCount(code) > FOLD_LINES && !query ? <Fold>{block}</Fold> : block;
}

/** Fließtext: Verweise, Erwähnungen, Links, Code im Satz, Treffer */
function Prose({ text, query, me }: { text: string; query: string; me: ID }) {
  const s = getState();
  return (
    <>
      {inlineRefs(text).map((part, i) =>
        part.ref ? (
          <RefInline key={i} target={part.ref} />
        ) : (
          <Fragment key={i}>
            {splitMentions(s, part.text).map((p, j) =>
              p.personId ? (
                <span key={j} className={`cht-mention${p.personId === me ? " is-me" : ""}`} data-tip={s.people.find((x) => x.id === p.personId)?.name}>
                  {p.text}
                </span>
              ) : (
                <Fragment key={j}>
                  {splitInline(p.text).map((x, k) => (x.code ? <code key={k} className="cht-icode">{highlight(x.text, query)}</code> : <Fragment key={k}>{links(x.text, query, `${i}.${j}.${k}`)}</Fragment>))}
                </Fragment>
              ),
            )}
          </Fragment>
        ),
      )}
    </>
  );
}

function links(text: string, query: string, key: string): ReactNode {
  // Link mit eigenem Text (`[Text](Ziel)`, domain/chat-links.ts): der Text ist der Link (#282)
  return splitChatLinks(text).map((part, n) =>
    "url" in part ? (
      <LocLink key={`${key}m${n}`} target={part.url} className="cht-link">
        {highlight(part.label, query)}
      </LocLink>
    ) : (
      // eine Adresse genau so, wie sie im Text steht – auch OneNote-Links mit Leerzeichen (domain/link-text.ts, #297)
      splitLinks(part.text).map((seg, i) =>
        seg.link ? (
          // Ort in berg:work (Projektordner, Datei …) öffnet in der App, sonst im Browser (features/locate)
          <LocLink key={`${key}m${n}l${i}`} target={seg.text} className="cht-link" />
        ) : (
          <Fragment key={`${key}m${n}t${i}`}>{highlight(seg.text, query)}</Fragment>
        ),
      )
    ),
  );
}

export function highlight(text: string, query: string): ReactNode {
  if (!query) return text;
  const out: ReactNode[] = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(query); i >= 0; i = lower.indexOf(query, at)) {
    out.push(text.slice(at, i), <mark key={i} className="cht-hit">{text.slice(i, i + query.length)}</mark>);
    at = i + query.length;
  }
  out.push(text.slice(at));
  return out;
}
