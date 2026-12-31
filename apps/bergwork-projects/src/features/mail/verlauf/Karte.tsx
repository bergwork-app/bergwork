import { beginMailDragOut, nativeDragOut } from "../dragOut";
// Karten des Verlaufs (KONZEPT 5): Nachricht (zu, auf, eigene rechts, fremde links), Zwischenmail (gestrichelt), Hop
// (Abzweig/Herkunft), Tagestrenner, Ungelesen-Linie. Der Inhalt einer offenen Karte zeigt nur den eigenen Teil; der
// zitierte Verlauf steht zugeklappt darunter und aufgeklappt strukturiert (je eingebettete Nachricht Kopf + Text).
// Weiterleitungen zeigen das Weitergeleitete als offene eingebettete Karte – gleich, ob aus Outlook oder vom Handy.

import { AddressName } from "../addressActions";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Address, Attachment, ID, MailMessage, State } from "../../../domain/types";
import { kette, type Eingebettet, type VerlaufEintrag, type Zerlegung } from "../../../domain/mail-zerleger";
import { shownAttachments } from "../../../domain/mail";
import { setMailDone } from "../../../domain/mail-actions";
import { isOwnItem } from "../../../domain/selectors";
import { fmtDate, fmtDayMonth, fmtTime, weekdayShort } from "../../../domain/dates";
import { printableHtml } from "../../../domain/mail-tools";
import { outlookMail } from "../../../domain/m365";
import { getMode, mutate } from "../../../store/store";
import { toast } from "../../../store/ui";
import { Avatar, IconBtn, personColor } from "../../../ui/primitives";
import type { MenuEntry } from "../../../ui/menu";
import { ArrowUp, ArrowUpLeft, ArrowUpRight, Clock, CornerUpLeft, CornerUpRight, Flag, ListPlus, Merge, MoreHorizontal, Paperclip, Printer, ReplyAll, Split, Sun, Users, CheckCircle2, Circle, Mail, MailOpen, Eye, Download, FileText } from "../../../ui/icons";
import { beginNative, endNative, startDrag } from "../../../ui/dnd";
// Ablageziele und Download nachgeladen (#264: Mail-Startansicht schlank)
import { targetsNow } from "../../dnd/lazyTargets";
import { openInEntry } from "../../m365/OpenIn";
import { AttachmentChip } from "../attachment-chip";
import { downloadAttachment } from "../attachments-lazy";
import { nachladen } from "../../../ui/nachladen";
import { isIcsName } from "../../../domain/ics";
import { QuoteToggle } from "../QuoteToggle";
import { MailBody } from "../MailBody";
import { loadsView, useMailView, remoteImagesAllowed, setRemoteImagesAllowed } from "../mailContent";
import { pickTask, type ConvRef } from "../actions";
import { t } from "../../../i18n";
import "../../../i18n/verlauf";
import { istEigen, nameOf, vonMir, type Art } from "./logic";
import { gleicheEingebettete, zerlegtHtml } from "./zerlegt";
import { quoteHtml } from "../../../domain/mail-compose";
import { cidRefs } from "../../../domain/mail-html";
import { appLog } from "../../../platform/applog";
import { HellKontext, TeilAnsicht, TextTeil } from "./Inhalt";
import { useDunkel, useOriginalHell } from "../mailFarben";

// Erst bei einer Mail mit Terminanhang laden (#440), Platzhalter wie in der Karte selbst
const IcsCard = nachladen("anhang-karten", () => import("../AttachmentCards").then((m) => ({ default: m.IcsCard })), { platzhalter: <div className="ml-preview-empty" /> });

export interface KartenKontext {
  s: State;
  own: ReadonlySet<string>;
  /** nur die eigene Person (persönliche Adressen) – „Du“ */
  ich: ReadonlySet<string>;
  conv: ConvRef;
  thread: MailMessage[];
  /** Ansicht zeigt mehrere Postfächer (Postfach-Chip an der Karte) */
  multiBox: boolean;
  mobile: boolean;
  contextProjectId: ID | null;
  onReply: (art: Art, m: MailMessage) => void;
  /** zu einem Eintrag im Verlauf springen (↑ im Zitat): Schlüssel der Karte bzw. Zwischenmail */
  onJump: (key: string) => void;
  /** Eintrag im Verlauf zu einer eingebetteten Nachricht (Karte oder Zwischenmail), sonst null */
  eintragVon: (e: Eingebettet, ausMail: ID) => string | null;
  onPreview: (m: MailMessage, a: Attachment) => void;
  openMenu: (e: React.MouseEvent | HTMLElement, entries: () => MenuEntry[], label: string) => void;
  /** klassische Darstellung: eingebettete Nachrichten im aufgeklappten Zitat offen, auch wenn sie in der Konversation
   * stehen (dort nur „↑“) – wie bisher im Klassischen; im Verlauf zu, derselbe Text steht nicht zweimal offen */
  zitatOffen?: boolean;
}

/** „Do 26.11.“ wie in der Liste (fmtRelative), ältere Jahre mit Jahr */
const kurzTag = (when: Date) => (when.getFullYear() !== new Date().getFullYear() ? fmtDate(when, { weekday: true, year: true }) : `${weekdayShort(when)} ${fmtDayMonth(when)}`);

/** Marken vor dem Kopf einer Weiterleitung (keine Kopfzeile) */
const FWD_MARK = /^(-{2,}.*-{2,}|Anfang der weitergeleiteten Nachricht:?|Begin forwarded message:?|-+\s*(Original Message|Ursprüngliche Nachricht|Weitergeleitete Nachricht|Forwarded message)\s*-+)$/i;

/**
 * Zeit aus einem Zitatkopf im Format der App („Do 26.11. 09:14“, ältere mit Jahr): nur wenn sicher geparst. Ohne Zone
 * ist sie Wanduhrzeit und wird nicht umgerechnet (ISO ohne Versatz = Ortszeit); mit Zone wie jede andere Zeit. `nurZeit`:
 * an Karten nur die Uhrzeit (der Tag steht im Trenner). Sonst undefined – dann gilt der Text, wie er dasteht.
 */
export function zitatZeit(d: { text: string; iso?: string; genau: string } | undefined, nurZeit = false): string | undefined {
  if (!d?.iso || d.genau === "unbekannt") return d?.text;
  const when = new Date(d.iso);
  if (Number.isNaN(when.getTime())) return d.text;
  if (d.genau === "tag") return nurZeit ? undefined : kurzTag(when);
  if (nurZeit) return fmtTime(when);
  return `${kurzTag(when)} ${fmtTime(when)}`;
}

/** Betreff einer Weiterleitung (WG:/FW:/Fwd:/TR:/I:/VS:), nicht „AW: WG:“ */
export const FWD_SUBJECT = /^\s*(WG|FW|FWD|TR|WTR|RV|I|VS)\s*:/i;

/** Kopfzeilen (Daten wie im Mailkopf) */
const HDR_CC = "Cc"; // i18n-ignore
const HDR_ID = "Message-ID"; // i18n-ignore
const who = (a: Address) => `${a.name} <${a.email}>`; // i18n-ignore

/** „Di 24.11. 14:02“ (Tooltip, Kopfzeilen) */
const fullDate = (iso: string) => `${fmtDate(iso, { weekday: true, year: true })} ${fmtTime(iso)}`;

// ---------------------------------------------------------------- Empfängerzeile

/** „an Georg Maier, Statikbüro Ruf · cc Martin Muster“ – nur Namen (Adresse im Tooltip), „Du“ für mich, „+n“ klappt auf */
export function Empfaenger(props: { to: Address[]; cc: Address[]; bcc?: Address[]; own: ReadonlySet<string>; ich?: ReadonlySet<string>; bccMe?: boolean; budget: number }) {
  const [all, setAll] = useState(false);
  const groups: { label: string; list: Address[] }[] = [
    { label: t("verlauf.to"), list: props.to },
    { label: t("verlauf.cc"), list: props.cc },
    { label: t("verlauf.bcc"), list: props.bcc ?? [] },
  ].filter((g) => g.list.length);
  // „Du“ nur für die eigene Person; ein Firmenpostfach der Ansicht (info@) heißt, wie es heißt
  const ich = props.ich ?? props.own;
  // Empfänger: „an dich“ / „cc dich“; als Absender heißt es „Du“
  const name = (a: Address) => (istEigen(ich, a) ? t("verlauf.youObj") : nameOf(a));
  // Zeichenbudget: so viele Namen, wie in eine Zeile passen, der Rest als „+n“
  let used = 0;
  let hidden = 0;
  const out: ReactNode[] = [];
  groups.forEach((g, gi) => {
    const shown: ReactNode[] = [];
    g.list.forEach((a, i) => {
      const n = name(a);
      if (!all && used + n.length > props.budget && used > 0) {
        hidden += 1;
        return;
      }
      used += n.length + 2;
      shown.push(
        <span key={`${gi}-${i}`}>
          <AddressName className={`vl-rcp${istEigen(ich, a) ? " is-me" : ""}`} tip={a.email} a={a}>
            {n}
          </AddressName>
          {i < g.list.length - 1 ? ", " : ""}
        </span>,
      );
    });
    if (!shown.length) return;
    out.push(
      <span key={g.label} className="vl-rcp-group">
        {out.length > 0 && <span className="vl-rcp-sep" aria-hidden> · </span>}
        <span className="vl-rcp-label">{g.label} </span>
        {shown}
      </span>,
    );
  });
  if (props.bccMe)
    out.push(
      <span key="bcc-me" className="vl-rcp-group">
        <span className="vl-rcp-sep" aria-hidden> · </span>
        <span className="vl-rcp-label">{t("verlauf.bcc")} </span>
        <span className="vl-rcp is-me" data-tip={t("verlauf.bccYou")}>
          {t("verlauf.youObj")}
        </span>
      </span>,
    );
  return (
    <span className={`vl-rcps${all ? " is-all" : ""}`}>
      {out}
      {hidden > 0 && (
        <button type="button" className="vl-rcp-more" onClick={(e) => (e.stopPropagation(), setAll(true))} aria-expanded={false}>
          {t("verlauf.more", { count: hidden })}
        </button>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- Nachricht

export interface NachrichtProps {
  k: KartenKontext;
  m: MailMessage;
  z: Zerlegung;
  open: boolean;
  newest: boolean;
  showSubject: boolean;
  focused: boolean;
  flash: boolean;
  onToggle: () => void;
  onFocus: () => void;
  /** Personen-Ansicht: Thread-Chip „in: …“ (Hop in die Unterhaltung) */
  threadChip?: { title: string; onOpen: () => void };
}

export const NachrichtKarte = memo(function NachrichtKarte(props: NachrichtProps) {
  const { k, m, open } = props;
  const { s, own } = k;
  const mine = vonMir(m, own);
  const [details, setDetails] = useState(false);
  const atts = shownAttachments(m);
  const bccMe = !mine && m.direction === "in" && ![...m.to, ...m.cc].some((a) => istEigen(own, a)) && !istEigen(own, m.from);
  const box = s.mailboxes.find((b) => b.id === m.mailboxId);
  // Weiterleitung: aus der Zerlegung, sonst am Betreff (in berg:work geschriebene Mails tragen den Verlauf nur im Text)
  const fwd = props.z.eingebettet?.art === "weiterleitung" || props.z.eingebettet?.art === "anlage" || FWD_SUBJECT.test(m.subject);
  const pending = mine && getMode() === "real" && !m.graph && !m.shared;
  const color = personColor({ name: nameOf(m.from) });
  const sharedBy = m.shared && m.shared.by !== s.me ? s.people.find((p) => p.id === m.shared!.by) : undefined;

  const menu = (): MenuEntry[] => kartenMenu(k, m, { details, setDetails });
  // Dunkelmodus: „Original hell anzeigen“ je Mail für die Sitzung, nur bei offener Karte mit HTML (meldet KartenInhalt)
  const dunkel = useDunkel();
  const [light, toggleLight] = useOriginalHell(m.id);
  const [hasHtml, setHasHtml] = useState(false);
  // Desktop in der Leiste der Karte (wie Antworten, Weiterleiten), am Handy im Kopf
  const lightBtn = dunkel && open && hasHtml ? <IconBtn small className="vl-card-light" label={t("verlauf.originalLight")} icon={<Sun size={14} />} on={light} onClick={toggleLight} /> : null;

  const snippet = useMemo(() => {
    const text = props.z.eigen.text.replace(/\s+/g, " ").trim();
    if (text) return text;
    if (atts.length) return null;
    return (props.z.eingebettet ? kette(props.z)[0]?.inhalt.eigen.text ?? "" : m.body).replace(/\s+/g, " ").trim();
  }, [props.z, atts.length, m.body]);

  return (
    <article
      className={`vl-card${mine ? " is-own" : ""}${open ? " is-open" : ""}${props.focused ? " is-focus" : ""}${props.flash ? " is-flash" : ""}`}
      style={{ ["--vl-c" as string]: `var(--tc-${color})` }}
      data-mail={m.id}
      tabIndex={props.focused ? 0 : -1}
      aria-expanded={open}
      aria-label={`${mine ? t("verlauf.you") : nameOf(m.from)}, ${fullDate(m.date)}`}
      onFocus={props.onFocus}
      onClick={(e) => {
        // Links, Namen, Knöpfe und markierter Text klappen nicht
        if ((e.target as HTMLElement).closest("button, a, input, .vl-rcp, .vl-body, .ml-atts, .vl-card-details")) return;
        if (window.getSelection()?.toString()) return;
        if (!props.newest) props.onToggle();
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest(".vl-body a")) return;
        e.preventDefault();
        k.openMenu(e, menu, t("verlauf.thisMessage"));
      }}
    >
      {!mine && (
        <span className="vl-card-face" aria-hidden>
          <Avatar person={{ name: nameOf(m.from) }} size={28} title={false} />
        </span>
      )}
      <div className="vl-card-box">
        <header
          className="vl-card-head"
          draggable={!k.mobile && !nativeDragOut()}
          onPointerDown={(e) => {
            if (!k.mobile) beginMailDragOut(e, k.s, [m], {kind:"mail",items:[{kind:"mail",id:m.conversationId,title:m.subject,mailId:m.id}]});
          }}
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", m.subject);
            e.dataTransfer.effectAllowed = "all";
            beginNative(e, { kind: "mail", items: [{ kind: "mail" as const, id: m.conversationId, title: m.subject, mailId: m.id }] });
          }}
          onDragEnd={() => endNative()}
        >
          <div className="vl-card-line">
            <AddressName tag="strong" className="vl-card-from app-ellipsis" tip={m.from.email} a={m.from}>
              {mine ? t("verlauf.you") : nameOf(m.from)}
            </AddressName>
            {m.direction === "in" && !m.read && <span className="vl-unread-dot" aria-label={t("verlauf.unread")} data-tip={t("verlauf.unread")} />}
            {fwd && <CornerUpRight size={13} className="vl-card-mark" aria-label={t("verlauf.forwarded")} data-tip={t("verlauf.forwarded")} />}
            {sharedBy && (
              <span className="app-tag is-quiet vl-chip" data-tip={t("share.sharedBy", { name: sharedBy.name })}>
                <Users size={11} />
                {t("share.from", { name: sharedBy.name.split(" ")[0] ?? "" })}
              </span>
            )}
            {k.multiBox && box?.kind === "shared" && (
              <span className="app-tag is-quiet vl-chip" data-tip={t("verlauf.mailboxChip", { address: box.address })}>
                {box.address.split("@")[0]}@
              </span>
            )}
            {props.threadChip && (
              <button type="button" className="app-tag is-outline vl-chip vl-thread-chip" onClick={(e) => (e.stopPropagation(), props.threadChip!.onOpen())} data-tip={props.threadChip.title}>
                <span className="app-ellipsis">{t("verlauf.inChip", { title: props.threadChip.title })}</span>
              </button>
            )}
            <span className="vl-grow" />
            {m.flagged && <Flag size={13} fill="currentColor" className="vl-card-mark ml-flag" aria-label={t("mail.flagged")} />}
            {atts.length > 0 && (
              <span className="vl-card-mark app-num" aria-label={t("mail.attachment")}>
                <Paperclip size={13} />
                {atts.length > 1 ? atts.length : ""}
              </span>
            )}
            {k.mobile && lightBtn && <span onClick={(e) => e.stopPropagation()}>{lightBtn}</span>}
            <span className="vl-card-time app-num" data-tip={fullDate(m.date)}>
              {pending ? <Clock size={12} aria-label={t("verlauf.pending")} /> : fmtTime(m.date)}
            </span>
          </div>
          <div className="vl-card-to">
            <Empfaenger to={m.to} cc={m.cc} bcc={mine ? m.bcc : undefined} own={own} ich={k.ich} bccMe={bccMe} budget={k.mobile ? 34 : 64} />
          </div>
          {props.showSubject && <div className="vl-card-subject app-ellipsis">{m.subject.trim() || t("common.noSubject")}</div>}
        </header>
        {/* außerhalb des ziehbaren Kopfs: Adressen lassen sich markieren und kopieren (#286) */}
        {details && (
          // Kopfzeilen wie in der Mail (Feldnamen und Adressformat sind Daten, kein UI-Text)
          <div className="vl-card-details app-num">
            <span>{`${t("common.from")}: ${who(m.from)}`}</span>
            {m.to.length > 0 && <span>{`${t("common.to2")}: ${m.to.map(who).join(", ")}`}</span>}
            {m.cc.length > 0 && <span>{`${HDR_CC}: ${m.cc.map(who).join(", ")}`}</span>}
            <span>{fullDate(m.date)}{box ? ` · ${box.address}` : ""}</span>
            {m.internetMessageId && <span className="app-ellipsis">{`${HDR_ID}: ${m.internetMessageId}`}</span>}
          </div>
        )}
        {!open ? (
          <div className="vl-card-snippet">
            {snippet === null ? (
              <span className="vl-card-attline">
                <Paperclip size={13} aria-hidden /> {atts.map((a) => a.name).join(", ")}
              </span>
            ) : (
              snippet || "—"
            )}
          </div>
        ) : (
          <HellKontext.Provider value={light}>
            <KartenInhalt k={k} m={m} z={props.z} onHtml={setHasHtml} />
          </HellKontext.Provider>
        )}
        {!k.mobile && (
          <span className="vl-card-actions" onClick={(e) => e.stopPropagation()}>
            {lightBtn}
            <IconBtn small label={t("common.reply")} icon={<CornerUpLeft size={14} />} onClick={() => k.onReply("reply", m)} />
            <IconBtn small label={t("mail.replyAll")} icon={<ReplyAll size={14} />} onClick={() => k.onReply("replyAll", m)} />
            <IconBtn small label={t("common.forward")} icon={<CornerUpRight size={14} />} onClick={() => k.onReply("forward", m)} />
            <IconBtn small label={t("verlauf.cardActions")} icon={<MoreHorizontal size={14} />} onClick={(e) => k.openMenu(e.currentTarget, menu, t("verlauf.thisMessage"))} />
          </span>
        )}
      </div>
    </article>
  );
});

/** Menü einer Karte: dieselben Befehle wie Rechtsklick und „⋯“ (KONZEPT 5.2) */
function kartenMenu(k: KartenKontext, m: MailMessage, x: { details: boolean; setDetails: (v: boolean) => void }): MenuEntry[] {
  const { s } = k;
  const ownItem = m.direction === "in" && isOwnItem(s, m);
  const setItem = (item: "own" | "merged") => {
    const text = item === "own" ? t("mailview.nowOwnItem") : t("mailview.nowMerged");
    mutate(text, (d) => {
      const y = d.mails.find((z) => z.id === m.id);
      if (y) y.item = item;
    });
    toast(text);
  };
  return [
    { label: t("common.reply"), icon: <CornerUpLeft size={16} />, shortcut: "R", onSelect: () => k.onReply("reply", m) },
    { label: t("mail.replyAll"), icon: <ReplyAll size={16} />, shortcut: "A", onSelect: () => k.onReply("replyAll", m) },
    { label: t("common.forward"), icon: <CornerUpRight size={16} />, shortcut: "F", onSelect: () => k.onReply("forward", m) },
    "divider",
    m.direction === "in" && { label: m.read ? t("common.markAsUnread") : t("common.markAsRead"), icon: m.read ? <Mail size={16} /> : <MailOpen size={16} />, onSelect: () => mutate(t("mail.readStatusChanged"), (d) => void (d.mails.find((y) => y.id === m.id)!.read = !m.read)) },
    m.direction === "in" && { label: m.done ? t("mail.markAsOpen") : t("common.markAsDone"), icon: m.done ? <Circle size={16} /> : <CheckCircle2 size={16} />, onSelect: () => mutate(m.done ? t("mail.markedAsOpen") : t("mail.markedAsDone"), (d) => setMailDone(d, m.id, !m.done)) },
    { label: t("verlauf.taskFrom"), icon: <ListPlus size={16} />, opens: true, onSelect: () => pickTask(s, k.conv) },
    m.direction === "in" && !m.shared && (ownItem ? { label: t("mailview.mergeIntoConversation"), icon: <Merge size={16} />, onSelect: () => setItem("merged") } : { label: t("mailview.treatAsOwnItem"), icon: <Split size={16} />, onSelect: () => setItem("own") }),
    "divider",
    targetsNow()?.sendToMenu({ kind: "mail", items: [{ kind: "mail" as const, id: m.conversationId, title: m.subject, mailId: m.id }] }, { exclude: ["mail"] }),
    { label: x.details ? t("verlauf.hideDetails") : t("verlauf.details"), icon: <FileText size={16} />, onSelect: () => x.setDetails(!x.details) },
    { label: t("mail.print"), icon: <Printer size={16} />, onSelect: () => printMail(s, m) },
    openInEntry("outlook", outlookMail(m)),
  ];
}

function printMail(s: State, m: MailMessage) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  frame.srcdoc = printableHtml(s, [m]);
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  document.body.appendChild(frame);
}

// ---------------------------------------------------------------- Inhalt einer offenen Karte

/** Inhalt: eigener Teil, Signatur, Hinweis, Anhänge, zitierter Verlauf bzw. Weitergeleitetes */
function KartenInhalt({ k, m, z: textZ, onHtml }: { k: KartenKontext; m: MailMessage; z: Zerlegung; onHtml: (v: boolean) => void }) {
  const { view } = useMailView(m, true);
  // HTML aus Outlook; in berg:work geschrieben (Demo, noch nicht abgeglichen): eigener Teil plus Verlauf wie im Lesebereich
  const parent = !view && m.quoted && m.html !== undefined && m.inReplyTo ? k.s.mails.find((x) => x.id === m.inReplyTo) : undefined;
  const html = view?.contentType === "html" ? view.content : m.html !== undefined && m.quoted ? `${m.html}${parent ? quoteHtml(parent, parent.html) : ""}` : undefined;
  const z = useMemo(() => (html ? zerlegtHtml(m, html) : textZ), [html, m, textZ]);
  const inline = useMemo(() => (view ? new Map(Object.entries(view.inline)) : undefined), [view]);
  const [allowed, setAllowed] = useState(() => remoteImagesAllowed(m.from.email));
  const [blocked, setBlocked] = useState(0);
  const atts = shownAttachments(m);
  useEffect(() => onHtml(!!html), [html, onHtml]);
  // Einladung (Termin-Teil) und große Newsletter ohne Zitat: wie im Lesebereich im Rahmen (KONZEPT 15)
  if (view?.meeting || (html && !z.eingebettet && html.length > 80_000))
    return (
      <div className="vl-body is-frame">
        <MailBody s={k.s} m={m} fallback={<TextTeil text={m.body} />} lightButton={false} />
        <Anhaenge k={k} m={m} atts={atts} />
      </div>
    );
  // Weiterleitung: Art aus dem Zerleger oder – wie im Lesebereich – am Betreff (WG:/FW:, nicht „AW: WG:“)
  const fwd = z.eingebettet && (z.eingebettet.art === "weiterleitung" || z.eingebettet.art === "anlage" || FWD_SUBJECT.test(m.subject)) ? z.eingebettet : null;
  return (
    <div className="vl-body">
      {blocked > 0 && !allowed && (
        <div className="ml-html-images vl-images" role="status">
          <span className="ml-html-images-text">{t("mailview.remoteBlocked", { count: blocked })}</span>
          <button type="button" className="vl-link-btn" onClick={() => setAllowed(true)}>
            {t("mailview.loadImages")}
          </button>
          <button type="button" className="vl-link-btn" onClick={() => (setRemoteImagesAllowed(m.from.email, true), setAllowed(true))}>
            {t("mailview.alwaysFrom", { sender: m.from.email })}
          </button>
        </div>
      )}
      {(z.eigen.text.trim() || (z.eigen.html ?? "").trim()) && <TeilAnsicht teil={z.eigen} inline={inline} allowRemote={allowed} className="vl-own" onBlocked={setBlocked} />}
      {z.signatur && <TeilAnsicht teil={z.signatur} inline={inline} allowRemote={allowed} className="vl-sig" />}
      {z.hinweis && <Hinweis teil={z.hinweis} />}
      <Anhaenge k={k} m={m} atts={atts} />
      {fwd ? <Weitergeleitet k={k} e={fwd} inline={inline} allowRemote={allowed} from={m} /> : z.eingebettet ? <Zitat k={k} z={z} inline={inline} allowRemote={allowed} from={m} /> : null}
    </div>
  );
}

/** Rechtshinweis: zwei Zeilen in Text 3, Klick zeigt alles */
function Hinweis({ teil }: { teil: Zerlegung["eigen"] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`vl-note${open ? " is-open" : ""}`} onClick={() => setOpen(true)}>
      <TextTeil text={teil.text} />
    </div>
  );
}

function Anhaenge({ k, m, atts }: { k: KartenKontext; m: MailMessage; atts: Attachment[] }) {
  if (!atts.length) return null;
  // Einladung als .ics (ohne Outlook-Termin-Teil, z. B. Beispieldaten, geteilte Kopien): Termin wie in der Vorschau
  const ics = atts.filter((a) => isIcsName(a.name, a.mime) && a.content?.type === "text");
  return (
    <>
    {ics.map((a) => (
      <div key={`ics-${a.id}`} className="vl-ics">
        <IcsCard content={a.content} />
      </div>
    ))}
    <div className="ml-atts vl-atts">
      {atts.map((a) => (
        <AttachmentChip
          key={a.id}
          att={a}
          onOpen={() => k.onPreview(m, a)}
          onPointerDown={(e) => startDrag(e, () => ({ kind: "attachment", items: [{ kind: "attachment" as const, id: a.id, mailId: m.id, title: a.name }] }), { allowInteractive: true })}
          onMenu={(e) =>
            k.openMenu(e, () => [
              { label: t("common.preview"), icon: <Eye size={16} />, onSelect: () => k.onPreview(m, a) },
              { label: t("common.download"), icon: <Download size={16} />, onSelect: () => void downloadAttachment(a) },
              "divider",
              targetsNow()?.sendToMenu({ kind: "attachment", items: [{ kind: "attachment", id: a.id, mailId: m.id, title: a.name }] }),
            ], a.name)
          }
        />
      ))}
    </div>
    </>
  );
}

// ---------------------------------------------------------------- Zitat und Weiterleitung

/** Zitierter Verlauf: „···“ (zu), aufgeklappt strukturiert – je eingebettete Nachricht Kopf und eigener Text */
export function Zitat(props: { k: KartenKontext; z: Zerlegung; inline?: ReadonlyMap<string, string>; allowRemote: boolean; from: MailMessage; open?: boolean; onToggle?: () => void }) {
  const { k, z, inline, allowRemote, from } = props;
  // `open`/`onToggle` von außen: geteilter Zustand der Nachricht (klassisch.tsx, #316)
  const [own, setOwn] = useState(false);
  const open = props.open ?? own;
  const chain = useMemo(() => (open ? kette(z) : []), [open, z]);
  return (
    <QuoteToggle open={open} onToggle={props.onToggle ?? (() => setOwn((v) => !v))} forwardFrom={null}>
      <div className="vl-quote">
        {chain.map((e, i) => (
          <Eingebettete key={i} k={k} e={e} inline={inline} allowRemote={allowRemote} from={from} previousSubject={i === 0 ? from.subject : chain[i - 1]!.kopf.subject} />
        ))}
      </div>
    </QuoteToggle>
  );
}

/**
 * Weitergeleitete Nachricht: offen als eingebettete Karte mit eigenem Kopf (das Weitergeleitete ist der Inhalt); ihre
 * Zitate wieder zugeklappt. Steht sie schon als Karte bzw. gestrichelte Zwischenmail im Verlauf, nur Kopf mit „↑“ und
 * aufklappbarem Text – derselbe Text steht nicht zweimal offen untereinander.
 */
export function Weitergeleitet({ k, e, inline, allowRemote, from }: { k: KartenKontext; e: Eingebettet; inline?: ReadonlyMap<string, string>; allowRemote: boolean; from: MailMessage }) {
  const target = useMemo(() => k.eintragVon(e, from.id), [k, e, from.id]);
  const [open, setOpen] = useState(!target || !!k.zitatOffen);
  return (
    <div className="vl-fwd">
      <EingebettetKopf k={k} e={e} target={target} forward showSubject open={open} onText={target ? () => setOpen((v) => !v) : undefined} />
      {open && (
        <div className="vl-emb-body">
          <EingebettetText e={e} inline={inline} allowRemote={allowRemote} />
          {e.inhalt.eingebettet && <Zitat k={k} z={e.inhalt} inline={inline} allowRemote={allowRemote} from={from} />}
        </div>
      )}
    </div>
  );
}

const plainSubject = (x: string) => x.replace(/^((AW|WG|RE|FW|FWD|Antw|TR|SV|VS)\s*:\s*)+/i, "").trim().toLowerCase();

/** Eine Nachricht im Zitat: Kopf und Text; ist sie eine Karte im Verlauf, „↑“ und Text erst auf Wunsch (KONZEPT 5.4) */
function Eingebettete({ k, e, inline, allowRemote, from, previousSubject }: { k: KartenKontext; e: Eingebettet; inline?: ReadonlyMap<string, string>; allowRemote: boolean; from: MailMessage; previousSubject?: string }) {
  const changed = !!e.kopf.subject && !!previousSubject && plainSubject(e.kopf.subject) !== plainSubject(previousSubject);
  const target = useMemo(() => k.eintragVon(e, from.id), [k, e, from.id]);
  const [open, setOpen] = useState(!target || !!k.zitatOffen);
  return (
    <div className={`vl-emb${e.art !== "antwort" ? " is-forward" : ""}`}>
      <EingebettetKopf k={k} e={e} target={target} forward={e.art !== "antwort"} showSubject={changed} open={open} onText={target ? () => setOpen((v) => !v) : undefined} />
      {open && (
        <div className="vl-emb-body">
          <EingebettetText e={e} inline={inline} allowRemote={allowRemote} />
        </div>
      )}
    </div>
  );
}

function EingebettetText({ e, inline, allowRemote }: { e: Eingebettet; inline?: ReadonlyMap<string, string>; allowRemote: boolean }) {
  const z = e.inhalt;
  const empty = !z.eigen.text.trim() && !(z.eigen.html ?? "").trim();
  return (
    <>
      {!empty && <TeilAnsicht teil={z.eigen} inline={inline} allowRemote={allowRemote} className="vl-own" />}
      {z.signatur && <TeilAnsicht teil={z.signatur} inline={inline} allowRemote={allowRemote} className="vl-sig" />}
      {z.hinweis && <Hinweis teil={z.hinweis} />}
      {empty && !z.signatur && !e.kopf.from && <pre className="vl-raw">{e.kopfRoh}</pre>}
    </>
  );
}

/**
 * Kopf einer eingebetteten Nachricht, zwei Zeilen wie eine Karte: „Von → an“, darunter Datum (wie im Zitat) und
 * Betreff, falls anders; „↑“ springt zum Eintrag im Verlauf, „···“ klappt den Text auf.
 */
function EingebettetKopf({ k, e, target, forward, showSubject, open, onText }: { k: KartenKontext; e: Eingebettet; target: string | null; forward?: boolean; showSubject?: boolean; open: boolean; onText?: () => void }) {
  const name = (a: Address) => (istEigen(k.ich, a) ? t("verlauf.you") : nameOf(a));
  const nameTo = (a: Address) => (istEigen(k.ich, a) ? t("verlauf.youObj") : nameOf(a));
  const to = [...e.kopf.to, ...e.kopf.cc];
  const when = zitatZeit(e.kopf.date);
  const meta = [when, showSubject ? e.kopf.subject : undefined].filter(Boolean);
  // ohne erkannten Kopf: die erste Zeile, die keine Weiterleitungsmarke ist (Rohtext, nichts geraten)
  const roh = e.kopfRoh.split("\n").map((l) => l.trim()).find((l) => l && !FWD_MARK.test(l)) ?? "";
  return (
    <div className="vl-emb-head">
      <div className="vl-emb-line">
        {forward && <CornerUpRight size={13} className="vl-card-mark" aria-label={t("verlauf.forwarded")} />}
        {e.kopf.from && (
          <strong className="vl-emb-from app-ellipsis" style={{ color: `var(--tc-${personColor({ name: nameOf(e.kopf.from) })})` }} data-tip={e.kopf.from.email || undefined}>
            {name(e.kopf.from)}
          </strong>
        )}
        {to.length > 0 && (
          <span className="vl-emb-to app-ellipsis">
            {e.kopf.from ? "→ " : ""}
            {to.map((a) => nameTo(a)).join(", ")}
          </span>
        )}
        {!e.kopf.from && !to.length && roh && <span className="vl-emb-to app-ellipsis">{roh}</span>}
        {target && (
          <button type="button" className="vl-emb-jump" data-tip={t("verlauf.inThread")} aria-label={t("verlauf.inThread")} onClick={(ev) => (ev.stopPropagation(), k.onJump(target))}>
            <ArrowUp size={13} />
          </button>
        )}
        {onText && (
          <button type="button" className="ml-quote-toggle vl-emb-more" aria-expanded={open} aria-label={open ? t("mail.hideHistory") : t("mail.showHistory")} data-tip={open ? t("mail.hideHistory") : t("mail.showHistory")} onClick={(ev) => (ev.stopPropagation(), onText())}>
            ···
          </button>
        )}
      </div>
      {meta.length > 0 && (
        <div className="vl-emb-meta app-ellipsis">
          {when && (
            <span className="app-num" data-tip={e.kopf.date && when !== e.kopf.date.text ? e.kopf.date.text : undefined}>
              {when}
            </span>
          )}
          {showSubject && e.kopf.subject && (
            <>
              {when && <span aria-hidden> · </span>}
              <span className="vl-emb-subject">{e.kopf.subject}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Zwischenmail

/** Platzhalter, solange die zitierende Nachricht nicht im Thread ist (Hook braucht immer eine Nachricht) */
const LEER = { id: "", graph: undefined } as unknown as MailMessage;

/** Nachricht, die nur als Zitat bekannt ist: gestrichelt, ohne Fläche und ohne Aktionen (KONZEPT 5.6) */
export function ZwischenKarte(props: { k: KartenKontext; e: Extract<VerlaufEintrag, { art: "zwischen" }>; open: boolean; showSubject: boolean; focused: boolean; flash?: boolean; onToggle: () => void; onFocus: () => void }) {
  const { k, e } = props;
  const kopf = e.e.kopf;
  const mine = !!kopf.from && istEigen(k.own, kopf.from);
  const source = k.thread.find((m) => m.id === e.aus);
  const tip = source ? t("verlauf.fromQuote", { name: vonMir(source, k.own) ? t("verlauf.you") : nameOf(source.from) }) : t("verlauf.fromQuoteUnknown");
  const color = kopf.from ? personColor({ name: nameOf(kopf.from) }) : "grey";
  // Weiterleitung ist sie selbst, wenn sie etwas weiterleitet (nicht, weil sie weitergeleitet wurde)
  const fwd = e.e.inhalt.eingebettet?.art === "weiterleitung" || e.e.inhalt.eingebettet?.art === "anlage";
  const text = e.e.inhalt.eigen.text.replace(/\s+/g, " ").trim();
  // eingebettete Bilder stehen in der zitierenden Nachricht: deren Inhalt laden, sobald die Karte offen ist
  const { view } = useMailView(source ?? LEER, props.open && !!source);
  const inline = useMemo(() => (view ? new Map(Object.entries(view.inline)) : undefined), [view]);
  const laedt = !!source && loadsView(source);
  // dieselbe Nachricht im HTML der zitierenden Nachricht: mit Formatierung und Bildern (der Text hat keine)
  const html = view?.contentType === "html" ? view.content : undefined;
  const ausHtml = useMemo(() => (html && source ? gleicheEingebettete(e.e, zerlegtHtml(source, html)) : null), [html, source, e.e]);
  useEffect(() => {
    if (!props.open || (laedt && !view)) return;
    const refs = ausHtml ? cidRefs(`${ausHtml.inhalt.eigen.html ?? ""}${ausHtml.inhalt.signatur?.html ?? ""}`) : [];
    // Protokoll-Lücke (#279): ob eine Zwischenmail ihre Bilder bekommen konnte, stand nirgends
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (refs.length || (html && !ausHtml)) appLog("info", "verlauf", `Zwischenmail geöffnet: im HTML der Quelle ${ausHtml ? "gefunden" : "nicht gefunden"}, ${refs.length} Bilder verwiesen, ${refs.filter((r) => inline?.has(r)).length} geladen`);
  }, [props.open, view, laedt, ausHtml]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <article
      className={`vl-card is-between${mine ? " is-own" : ""}${props.open ? " is-open" : ""}${props.focused ? " is-focus" : ""}${props.flash ? " is-flash" : ""}`}
      style={{ ["--vl-c" as string]: `var(--tc-${color})` }}
      tabIndex={props.focused ? 0 : -1}
      aria-expanded={props.open}
      aria-description={tip}
      onFocus={props.onFocus}
      onClick={(ev) => {
        if ((ev.target as HTMLElement).closest("button, a, .vl-body")) return;
        props.onToggle();
      }}
    >
      {!mine && (
        <span className="vl-card-face" aria-hidden>
          {kopf.from ? <Avatar person={{ name: nameOf(kopf.from) }} size={28} title={false} /> : <span className="vl-face-empty" />}
        </span>
      )}
      <div className="vl-card-box">
        <header className="vl-card-head">
          <div className="vl-card-line">
            <strong className="vl-card-from app-ellipsis" data-tip={kopf.from?.email || undefined}>
              {kopf.from ? (mine ? t("verlauf.you") : nameOf(kopf.from)) : ""}
            </strong>
            {fwd && <CornerUpRight size={13} className="vl-card-mark" aria-label={t("verlauf.forwarded")} data-tip={t("verlauf.forwarded")} />}
            <span className="vl-grow" />
            {kopf.date && (
              <span className="vl-card-time app-num" data-tip={`${kopf.date.text} · ${tip}`}>
                {/* sicher geparst: Uhrzeit wie an jeder Karte (Tag im Trenner), sonst der Text, wie er im Zitat steht */}
                {zitatZeit(kopf.date, true) ?? kopf.date.text}
              </span>
            )}
          </div>
          {(kopf.to.length > 0 || kopf.cc.length > 0) && (
            <div className="vl-card-to">
              <Empfaenger to={kopf.to} cc={kopf.cc} own={k.own} ich={k.ich} budget={k.mobile ? 34 : 64} />
            </div>
          )}
          {props.showSubject && kopf.subject && <div className="vl-card-subject app-ellipsis">{kopf.subject}</div>}
        </header>
        {!props.open ? (
          <div className="vl-card-snippet">{text || "—"}</div>
        ) : (
          <div className="vl-body">
            <EingebettetText e={ausHtml ?? e.e} inline={inline} allowRemote={false} />
          </div>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- Hop, Tagestrenner, Ungelesen

export function HopZeile(props: { richtung: "abzweig" | "herkunft"; title: string; names: string; count: number; unsure: boolean; onOpen: () => void }) {
  return (
    <div className={`vl-hop${props.unsure ? " is-unsure" : ""}`}>
      <span className="vl-hop-line" aria-hidden />
      <a
        href="#"
        className="vl-hop-link"
        onClick={(e) => {
          e.preventDefault();
          props.onOpen();
        }}
      >
        {props.richtung === "abzweig" ? <ArrowUpRight size={13} aria-hidden /> : <ArrowUpLeft size={13} aria-hidden />}
        <span className="app-ellipsis">
          {props.richtung === "abzweig" ? t("verlauf.branch", { title: props.title, names: props.names, count: t("verlauf.messages", { count: props.count }) }) : t("verlauf.origin", { title: props.title })}
        </span>
      </a>
      <span className="vl-hop-line" aria-hidden />
    </div>
  );
}

export function TagesTrenner({ iso }: { iso: string }) {
  return (
    <div className="vl-day" role="separator">
      <span>{tagLabel(iso)}</span>
    </div>
  );
}

export function UngelesenLinie() {
  return (
    <div className="vl-unread-line" role="separator" aria-label={t("verlauf.unread")}>
      <span>{t("verlauf.unread")}</span>
    </div>
  );
}

/** „Heute“, „Gestern“, „Mo 23.11.“, ältere mit Jahr */
export function tagLabel(iso: string, now = new Date()): string {
  const when = new Date(iso);
  const dayOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((dayOf(now) - dayOf(when)) / 86_400_000);
  if (diff === 0) return t("common.today");
  if (diff === 1) return t("common.yesterday");
  return kurzTag(when);
}
