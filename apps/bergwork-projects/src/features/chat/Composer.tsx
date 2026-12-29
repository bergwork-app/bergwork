// Komponist: wächst mit dem Text, Enter sendet, Umschalt+Enter bricht um, @ schlägt Personen vor, Anhänge per Knopf,
// Ziehen und Einfügen (Dateien/Bilder), Verweise auf Projektobjekte (Strg V einer kopierten Aufgabe, Mail …),
// Entwurf je Kanal/Thread, ↑ im leeren Feld bearbeitet die letzte eigene Nachricht.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { ArrowUp, AtSign, Camera, File as FileIcon, FolderOpen, Image as ImageIcon, Paperclip, Plus, Reply, Smile, Upload, X } from "../../ui/icons";
import "../../i18n/mobil";
import type { Attachment, ChatChannel, ID, Person, State } from "../../domain/types";
import { getMode, getState, mutate } from "../../store/store";
import { mentionedPeople, sendChat, simulatedChatReply } from "../../domain/chat";
import type { ChatRef } from "../../domain/chat-refs";
import { chatBodyFor } from "../../domain/app-links-aussen";
import { insideFence, looksLikeCode } from "../../domain/chat-code";
import { projectTitle } from "../../domain/selectors";
import { getAppClipboard, objectLink } from "../../ui/clipboard";
import { Avatar, IconBtn, ProjectIcon, useMobile } from "../../ui/primitives";
import { usePopover } from "../../ui/popover";
import { type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "../mail/touchMenu";
import { ProjectFilePicker, fileToAttachment, nodeToAttachment, nodesToAttachments, pickUpload } from "../mail/attachments";
import { AttachmentCard, EmojiGrid, RefCard, resolveRef } from "./parts";
import { accountPrefs } from "../../domain/account-prefs";
import { draftOf, saveDraft, setTyping, typing, type Draft } from "./local";
import { clipRefs } from "./refs";
import { t as tr } from "../../i18n";

export interface ComposerHandle {
  addFiles: (files: File[]) => void;
  addRefs: (refs: ChatRef[]) => void;
  insertText: (text: string) => void;
  focus: () => void;
}

interface Props {
  s: State;
  channel: ChatChannel;
  parentId?: ID;
  placeholder: string;
  replyTo: ID | null;
  onReplyTo: (id: ID | null) => void;
  /** ↑ im leeren Feld */
  onEditLast: () => void;
  onSent: () => void;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(props, handle) {
  const { s, channel, parentId } = props;
  const key = parentId ? `thread:${parentId}` : channel.id;
  const owner = useRef(accountPrefs().owner).current;
  const initial = useMemo(() => draftOf(key), [key]);
  const [text, setText] = useState(initial?.text ?? "");
  const [atts, setAtts] = useState<Attachment[]>(initial?.attachments ?? []);
  const [refs, setRefs] = useState<ChatRef[]>(initial?.refs ?? []);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [index, setIndex] = useState(0);
  const [picker, setPicker] = useState<ID | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const menu = useTouchMenu();
  const emoji = usePopover();
  const mobile = useMobile();
  const project = s.projects.find((p) => p.id === channel.projectId);
  const quoted = props.replyTo ? s.chat.find((m) => m.id === props.replyTo) : undefined;
  const writers = (typing.use()[channel.id] ?? []).map((id) => s.people.find((p) => p.id === id)?.name.split(" ")[0]).filter(Boolean);

  // Zitat aus dem Entwurf wiederherstellen
  useEffect(() => {
    if (initial?.replyTo && !props.replyTo) props.onReplyTo(initial.replyTo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Entwurf merken (lokal, je Kanal/Thread): gebündelt beim Tippen, sofort beim Verlassen
  const latest = useRef<Draft>({ text: "" });
  latest.current = { text, attachments: atts.length ? atts : undefined, refs: refs.length ? refs : undefined, replyTo: props.replyTo ?? undefined };
  const speichern = useCallback(() => {
    if (accountPrefs().owner === owner) saveDraft(key, latest.current);
  }, [key, owner]);
  useEffect(() => {
    const t = setTimeout(speichern, 300);
    return () => clearTimeout(t);
  }, [speichern, text, atts, refs, props.replyTo]);
  useEffect(() => {
    const off = accountPrefs().beforeSwitch(speichern);
    return () => { off(); speichern(); };
  }, [speichern]);

  useEffect(() => {
    if (props.replyTo) ta.current?.focus();
  }, [props.replyTo]);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(mobile ? 140 : 260, el.scrollHeight)}px`;
  }, [text, mobile]);

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    void Promise.all(files.map(fileToAttachment)).then((a) => setAtts((x) => [...x, ...a]));
    ta.current?.focus();
  };
  const addRefs = (next: ChatRef[]) => {
    setRefs((x) => [...x, ...next.filter((r) => !x.some((y) => y.kind === r.kind && y.id === r.id))]);
    ta.current?.focus();
  };
  useImperativeHandle(handle, () => ({ addFiles, addRefs, insertText: (t) => insertText(t), focus: () => ta.current?.focus() }));

  const people = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return s.people
      .filter((p) => p.id !== s.me && p.name.toLowerCase().split(" ").some((w) => w.startsWith(q)))
      .sort((a, b) => Number(channel.memberIds.includes(b.id)) - Number(channel.memberIds.includes(a.id)))
      .slice(0, 6);
  }, [mention, s.people, s.me, channel.memberIds]);

  const detect = () => {
    const el = ta.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart ?? 0);
    const m = before.match(/(^|\s)@([\p{L}]*)$/u);
    setMention(m ? { start: before.length - m[2]!.length - 1, query: m[2]! } : null);
    setIndex(0);
  };
  const insertAt = (start: number, end: number, token: string) => {
    const el = ta.current;
    if (!el) return;
    const next = el.value.slice(0, start) + token + el.value.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const insertMention = (p: Person) => {
    if (!mention || !ta.current) return;
    const first = p.name.split(" ")[0]!;
    const unique = s.people.filter((x) => x.name.split(" ")[0] === first).length === 1;
    insertAt(mention.start, ta.current.selectionStart ?? ta.current.value.length, `@${unique ? first : p.name} `);
    setMention(null);
  };
  const insertText = (t: string) => {
    const el = ta.current;
    if (!el) return setText((x) => x + t);
    insertAt(el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, t);
  };

  const empty = !text.trim() && !atts.length && !refs.length;
  const send = () => {
    if (empty) return;
    let id: ID | null = null;
    // Verweise als geräteübergreifende Links (domain/object-link.ts): auch Kollegen und Teams treffen dasselbe Objekt
    const st = getState();
    // außenwirkung: Chat mit Gästen (Mitglieder außerhalb des Unternehmens) bekommt statt App-Links nur die Titel –
    // App-Links öffnen dort nichts und tragen interne Kennungen nach außen (wie Mails/Termine, domain/app-links-aussen.ts)
    const body = chatBodyFor(st, channel, text, refs.map((r) => ({ title: resolveRef(st, r)?.title || tr("common.reference"), link: r.href ?? objectLink(st, r.kind, r.id) })));
    mutate(tr("chat.messageSent"), (d) => {
      id = sendChat(d, channel.id, body, { parentId, attachments: atts, replyTo: props.replyTo ?? undefined });
    });
    setText("");
    setAtts([]);
    setRefs([]);
    setMention(null);
    props.onReplyTo(null);
    saveDraft(key, { text: "" });
    props.onSent();
    if (id) scheduleReplies(id);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (mention && people.length) {
      if (e.key === "ArrowDown") return e.preventDefault(), setIndex((i) => (i + 1) % people.length);
      if (e.key === "ArrowUp") return e.preventDefault(), setIndex((i) => (i - 1 + people.length) % people.length);
      if (e.key === "Enter" || e.key === "Tab") return e.preventDefault(), insertMention(people[index]!);
      if (e.key === "Escape") return e.stopPropagation(), setMention(null);
    }
    // im offenen Codeblock (```) macht Enter eine neue Zeile wie in Teams
    if (e.key === "Enter" && !e.shiftKey && !mobile && !insideFence(text, e.currentTarget.selectionStart)) {
      e.preventDefault();
      send();
    } else if (e.key === "ArrowUp" && !text && !e.shiftKey) {
      e.preventDefault();
      props.onEditLast();
    } else if (e.key === "Escape" && props.replyTo) {
      e.stopPropagation();
      props.onReplyTo(null);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      // Bild aus der Zwischenablage: als Anhang; steht daneben echter Text, bleibt der Text
      if (!e.clipboardData.getData("text/plain")) e.preventDefault();
      addFiles(files);
      return;
    }
    // Kopiertes App-Objekt (Aufgabe, Mail, Datei …) wird zum Verweis statt zu langem Text
    const clip = getAppClipboard();
    const html = e.clipboardData.getData("text/html");
    if (clip && html.includes(clip.token)) {
      const found = clipRefs(getState(), clip);
      if (found.length) {
        e.preventDefault();
        addRefs(found);
        return;
      }
    }
    // eingefügter Code/Protokoll (#191): als Codeblock (```), in Teams und hier als Code lesbar, lang eingeklappt
    const pasted = e.clipboardData.getData("text/plain");
    const el = e.currentTarget;
    if (looksLikeCode(pasted) && !insideFence(text, el.selectionStart)) {
      e.preventDefault();
      const before = text.slice(0, el.selectionStart);
      const after = text.slice(el.selectionEnd);
      const block = `${before && !before.endsWith("\n") ? "\n" : ""}\`\`\`\n${pasted.replace(/\r\n/g, "\n").replace(/\n+$/, "")}\n\`\`\`${after.startsWith("\n") ? "" : "\n"}`;
      setText(before + block + after);
      const caret = before.length + block.length;
      requestAnimationFrame(() => el.setSelectionRange(caret, caret));
    }
  };

  const attachEntries = (): MenuEntry[] => {
    const others = s.projects.filter((p) => !p.archived && p.id !== project?.id).sort((a, b) => a.number.localeCompare(b.number));
    return [
      { label: tr("common.uploadFromComputer"), icon: <Upload size={16} />, opens: true, onSelect: () => pickUpload((a) => setAtts((x) => [...x, ...a])) },
      project ? { label: tr("common.from2", { name: project.name }), icon: <ProjectIcon project={project} />, opens: true, onSelect: () => setPicker(project.id) } : null,
      { label: project ? tr("common.otherProject") : tr("common.fromProjectStorage"), icon: <FolderOpen size={16} />, items: others.map((p) => ({ label: projectTitle(p, s), icon: <ProjectIcon project={p} />, onSelect: () => setPicker(p.id) })) },
    ];
  };

  // Handy (Etappe 2, WhatsApp/Teams mobil): „+“ links öffnet ein Blatt mit Kamera, Fotos, Datei, Projekt;
  // rechts die Kamera, die zum Senden-Pfeil wird, sobald etwas zu senden ist
  const addAtts = (a: Attachment[]) => setAtts((x) => [...x, ...a]);
  const takePhoto = () => pickUpload(addAtts, false, { accept: "image/*", capture: "environment" });
  const mobileAttach = (): MenuEntry[] => [
    { label: tr("mobil.takePhoto"), icon: <Camera size={16} />, onSelect: takePhoto },
    { label: tr("mobil.photosVideos"), icon: <ImageIcon size={16} />, onSelect: () => pickUpload(addAtts, true, { accept: "image/*,video/*" }) },
    { label: tr("mobil.file"), icon: <FileIcon size={16} />, onSelect: () => pickUpload(addAtts) },
    "divider",
    ...attachEntries().slice(1),
  ];

  return (
    <div className={`cht-composer${mobile ? " is-m" : ""}`}>
      {writers.length > 0 && (
        <div className="cht-typing" aria-live="polite">
          <span className="cht-typing-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          {writers.join(tr("chat.and"))} {writers.length > 1 ? "schreiben" : "schreibt"} …
        </div>
      )}
      <div className="cht-composer-box">
        {quoted && (
          <div className="cht-composer-quote">
            <Reply size={14} />
            <span className="cht-quote-author">{s.people.find((p) => p.id === quoted.authorId)?.name}</span>
            <span className="cht-quote-text app-ellipsis">{quoted.text || quoted.attachments?.[0]?.name}</span>
            <IconBtn small label={tr("chat.removeQuote")} icon={<X size={13} />} onClick={() => props.onReplyTo(null)} />
          </div>
        )}
        {(refs.length > 0 || atts.length > 0) && (
          <div className="cht-composer-items">
            {refs.map((r) => (
              <RefCard key={`${r.kind}:${r.id}`} target={r} onRemove={() => setRefs((x) => x.filter((y) => y !== r))} />
            ))}
            {atts.map((a) => (
              <AttachmentCard key={a.id} att={a} onOpen={() => undefined} onRemove={() => setAtts((x) => x.filter((y) => y.id !== a.id))} />
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={props.placeholder}
          aria-label={props.placeholder}
          onChange={(e) => {
            setText(e.target.value);
            requestAnimationFrame(detect);
          }}
          onClick={detect}
          onKeyDown={onKey}
          onPaste={onPaste}
          onBlur={() => setTimeout(() => setMention(null), 150)}
        />
        {mention && people.length > 0 && (
          <div className="cht-suggest" role="listbox" aria-label={tr("chat.mention")} onMouseDown={(e) => e.preventDefault()}>
            {people.map((p, i) => (
              <button key={p.id} type="button" role="option" aria-selected={i === index} className={`cht-suggest-item${i === index ? " is-on" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => insertMention(p)}>
                <Avatar person={p} size={22} title={false} />
                <span className="app-ellipsis">{p.name}</span>
                <span className="cht-suggest-meta app-ellipsis">{channel.memberIds.includes(p.id) ? p.title : tr("chat.notInChannel")}</span>
              </button>
            ))}
          </div>
        )}
        {mobile && (
          <div className="cht-mtools">
            <IconBtn className="cht-mplus" label={tr("mobil.attach")} icon={<Plus size={24} />} onClick={(e) => menu.openBelow(e.currentTarget, mobileAttach(), tr("mobil.attach"))} />
            <IconBtn
              className="cht-mat"
              label={tr("chat.mention")}
              icon={<AtSign size={20} />}
              onClick={() => {
                const el = ta.current;
                const at = el?.selectionStart ?? text.length;
                const pre = text.slice(0, at);
                insertAt(at, el?.selectionEnd ?? at, `${pre && !/\s$/.test(pre) ? " " : ""}@`);
                requestAnimationFrame(detect);
              }}
            />
            {empty ? (
              <IconBtn className="cht-mcam" label={tr("mobil.takePhoto")} icon={<Camera size={22} />} onClick={takePhoto} />
            ) : (
              <button type="button" className="cht-send cht-msend" aria-label={tr("common.send")} onClick={send}>
                <ArrowUp size={18} strokeWidth={2.2} />
              </button>
            )}
          </div>
        )}
        {!mobile && (
        <div className="cht-composer-tools">
          <IconBtn label={tr("common.attach")} icon={<Paperclip size={17} />} onClick={(e) => menu.openBelow(e.currentTarget, attachEntries(), tr("common.attach"))} />
          <IconBtn
            label={tr("chat.mention")}
            icon={<AtSign size={17} />}
            onClick={() => {
              const el = ta.current;
              const at = el?.selectionStart ?? text.length;
              const pre = text.slice(0, at);
              insertAt(at, el?.selectionEnd ?? at, `${pre && !/\s$/.test(pre) ? " " : ""}@`);
              requestAnimationFrame(detect);
            }}
          />
          <IconBtn label={tr("chat.emoji")} icon={<Smile size={17} />} onClick={(e) => emoji.open(e.currentTarget)} />
          <span className="app-spacer" />
          {!mobile && <span className="cht-composer-hint">{empty ? "" : tr("chat.shiftEnterForANew")}</span>}
          <button type="button" className="cht-send" aria-label={tr("common.send")} data-tip={tr("chat.sendEnter")} disabled={empty} onClick={send}>
            <ArrowUp size={16} strokeWidth={2.2} />
          </button>
        </div>
        )}
      </div>
      {emoji.render(
        (close) => (
          <EmojiGrid
            onPick={(e) => {
              close();
              insertText(e);
            }}
          />
        ),
        { label: tr("chat.emoji"), className: "cht-emoji-pop" },
      )}
      {picker && (
        <ProjectFilePicker
          s={s}
          projectId={picker}
          onClose={() => setPicker(null)}
          onPick={(files) => {
            // Dateien in OneDrive/SharePoint verlinkt Teams (wie „Aus Teams und Kanälen“), statt eine Kopie hochzuladen
            const linked = files.filter((f) => f.graph?.id && f.graph.extra?.driveId);
            if (linked.length) setAtts((x) => [...x, ...linked.map((f) => ({ ...nodeToAttachment(f), source: { driveId: f.graph!.extra!.driveId!, itemId: f.graph!.id, ...(f.graph!.webUrl ? { webUrl: f.graph!.webUrl } : {}) } }))]);
            const rest = files.filter((f) => !linked.includes(f));
            if (rest.length) void nodesToAttachments(rest).then((atts) => setAtts((x) => [...x, ...atts]));
            setPicker(null);
          }}
        />
      )}
      {menu.element}
    </div>
  );
});

// ---------------------------------------------------------------- Simulierte Antworten

/** Erwähnte Kollegen (bzw. das Gegenüber im 1:1-Chat bei Fragen) tippen kurz und antworten dann */
function scheduleReplies(messageId: ID) {
  // Nur Demo: im echten Betrieb antworten echte Kollegen über Teams, nichts wird erfunden
  if (getMode() !== "demo") return;
  const s = getState();
  const msg = s.chat.find((m) => m.id === messageId);
  const channel = s.channels.find((c) => c.id === msg?.channelId);
  if (!msg || !channel) return;
  let responders = mentionedPeople(s, msg.text).filter((p) => p.id !== s.me);
  if (!responders.length && channel.kind === "chat" && channel.memberIds.length === 2 && msg.text.includes("?")) responders = s.people.filter((p) => p.id !== s.me && channel.memberIds.includes(p.id));
  responders.slice(0, 2).forEach((p, i) => {
    const delay = 3500 + i * 2500 + Math.random() * 1500;
    setTimeout(() => setTyping(channel.id, p.id, true), delay - 2200);
    setTimeout(() => {
      setTyping(channel.id, p.id, false);
      if (getMode() !== "demo") return;
      const now = getState();
      const original = now.chat.find((m) => m.id === messageId);
      if (!original || original.deleted) return;
      const parentId = channel.kind === "channel" ? (original.parentId ?? original.id) : undefined;
      mutate(tr("chat.teamsMessage"), (d) => void sendChat(d, channel.id, simulatedChatReply(now, original), { authorId: p.id, parentId }), { undoable: false });
    }, delay);
  });
}
