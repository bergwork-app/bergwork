// Verlauf eines Threads (KONZEPT 4–6): Kopf (Titel, Beteiligte, Erledigt, Projekt, „…“, „←“ nach einem Hop), Karten
// chronologisch (älteste oben, neueste unten, nur die neueste offen), Tagestrenner, Ungelesen-Linie, Zwischenmails,
// Hops und das Antwortfeld unten. Lange Threads zeigen zuerst die jüngsten Einträge, ältere kommen beim Hochscrollen.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Address, Attachment, ID, MailFolder, MailMessage, State } from "../../../domain/types";
import { conversationDraft, conversationThread, sendAnyway, sendMail, type DraftInput } from "../../../domain/mail-actions";
import { outlookSentItems } from "../../../domain/m365";
import { openAppLink } from "../../m365/OpenIn";
import type { VerlaufEintrag } from "../../../domain/mail-zerleger";
import { getState, mutate } from "../../../store/store";
import { MailZeichen } from "../zeichen";
import { LinkedWork } from "../LinkedWork";
import { confirmAction } from "../../../store/ui";
import { usePopover } from "../../../ui/popover";
import { useMenu, type MenuEntry } from "../../../ui/menu";
import { Btn, IconBtn, ProjectTag } from "../../../ui/primitives";
import { DetailBack } from "../../../ui/detail";
import { ArrowLeft, Check, ChevronsDownUp, ChevronsUpDown, FolderInput, MoreHorizontal, Pencil } from "../../../ui/icons";
import { PreviewDialog } from "../attachments-lazy";
import { Loading } from "../../../ui/Loading";
import { convMenu, convState, countAnywayTop, markRead, pickAssign, toggleDone, type ConvRef } from "../actions";
import { t } from "../../../i18n";
import "../../../i18n/verlauf";
import "../../../i18n/ansichten";
import { betreffZeigen, eintragKey, eintragZeit, ersteUngelesene, gegenueber, istOffen, nameOf, neuesteKarte, tagKey, titel, istLesebestaetigung, type Art, eigeneAdressen } from "./logic";
import { eintragFinder, useVerlauf } from "./zerlegt";
import { HopZeile, NachrichtKarte, TagesTrenner, UngelesenLinie, ZwischenKarte, type KartenKontext } from "./Karte";
import { Antwortfeld, type AntwortAnfrage } from "./Antwortfeld";
import { neueAntwortAnfrage } from "../antwortAnfrage";
import { toastSending } from "../send-toast";

/** zuerst so viele Einträge (die jüngsten), ältere kommen beim Hochscrollen (KONZEPT 13: erste Zeichnung schnell) */
const PAGE = 20;

export interface ThreadProps {
  s: State;
  convId: ID;
  boxes: ID[];
  own: ReadonlySet<string>;
  homeBox: ID;
  contextProjectId: ID | null;
  mobile: boolean;
  inTrash: boolean;
  folders: MailFolder[];
  /** Antwort von außen (R/A/F, Strg+R in der Liste) */
  replyRequest: { mode: Art; nonce: number } | null;
  /** zurück zur Liste (Esc, Handy „‹“) */
  onBack: () => void;
  onLeave?: () => void;
  onForwardAttachment?: () => void;
  /** in einen anderen Thread springen (Hop); Ziel-Nachricht wird hervorgehoben */
  onHop: (convId: ID, mailId?: ID) => void;
  /** nach einem Hop: zurück */
  back?: { title: string; onBack: () => void };
  /** Personen-Ansicht öffnen (nur persönlich/Unternehmen) */
  onPerson?: (email: string) => void;
  onBig: (input: DraftInput) => void;
  /** nach Hop/Sprung: diese Nachricht zeigen und kurz hervorheben */
  focusMail?: ID;
}

export function Thread(props: ThreadProps) {
  const { s, convId, boxes, own } = props;
  const { thread, eintraege } = useVerlauf(s, convId, boxes, props.inTrash);
  const conv: ConvRef = useMemo(() => ({ id: convId, boxes }), [convId, boxes]);
  const st = convState(s, conv);
  const project = s.projects.find((p) => p.id === st.projectId);
  const drafts = useMemo(() => s.mails.filter((m) => m.conversationId === convId && m.isDraft && boxes.includes(m.mailboxId)).sort((a, b) => a.date.localeCompare(b.date)), [s.mails, convId, boxes]);
  const draft = conversationDraft(s, convId, boxes);
  const failed = drafts.filter((d) => d.sendError);
  // Ausgang eines Sendeversuchs unklar: der Abgleich sucht die gesendete Kopie, bevor er erneut sendet (graph/exec.ts)
  const checking = useMemo(() => s.mails.filter((m) => m.conversationId === convId && !m.isDraft && m.sendUnklar && boxes.includes(m.mailboxId)), [s.mails, convId, boxes]);
  const extraDrafts = drafts.filter((d) => d !== draft && !d.sendError);
  const newest = neuesteKarte(eintraege);
  const subjects = useMemo(() => betreffZeigen(eintraege), [eintraege]);
  const menu = useMenu();
  const personPop = usePopover();
  const [person, setPerson] = useState<Address | null>(null);
  const [preview, setPreview] = useState<{ m: MailMessage; a: Attachment } | null>(null);
  // Auf-/Zugeklapptes, solange der Thread offen ist (abweichend vom Start: zu, nur die neueste auf)
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // so viele, dass die erste ungelesene Karte (Scrollziel) dabei ist
  const [limit, setLimit] = useState(() => {
    const i = eintraege.findIndex((e) => e.art === "nachricht" && e.mail.direction === "in" && !e.mail.read);
    return i < 0 ? PAGE : Math.max(PAGE, eintraege.length - i + 2);
  });
  const [anfrage, setAnfrage] = useState<AntwortAnfrage | null>(null);
  // Ungelesen-Linie vor der ersten beim Öffnen ungelesenen Karte – bleibt stehen, auch wenn sie gelesen wird
  const [firstUnread] = useState(() => ersteUngelesene(eintraege));
  // Öffnen markiert gelesen – niemals erledigt (Regel der klassischen Darstellung, MailView), nach dem Merken der Linie
  useEffect(() => {
    if (firstUnread || thread.some((m) => m.direction === "in" && !m.read)) markRead(conv, true, false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const keys = useMemo(() => eintraege.map((e, i) => eintragKey(e, i)), [eintraege]);
  const start = Math.max(0, eintraege.length - limit);
  const toggle = useCallback((key: string) => setToggled((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  }), []);

  const reply = useCallback((art: Art, m: MailMessage) => setAnfrage({ art, base: m.id, nonce: Date.now() }), []);
  useEffect(() => {
    if (props.replyRequest && neueAntwortAnfrage(props.replyRequest.nonce)) setAnfrage({ art: props.replyRequest.mode, nonce: props.replyRequest.nonce });
  }, [props.replyRequest?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Zu einem Eintrag scrollen und ihn kurz hervorheben (↑ im Zitat, Ziel eines Hops) */
  const jump = useCallback((key: string) => {
    const i = keys.indexOf(key);
    if (i < 0) return;
    if (i < start) setLimit(eintraege.length - i + 4);
    requestAnimationFrame(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-vl-key="${CSS.escape(key)}"]`);
      el?.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      setFocusKey(key);
      setFlash(key);
      window.setTimeout(() => setFlash((f) => (f === key ? null : f)), 1600);
    });
  }, [keys, eintraege.length, start]);
  const finder = useMemo(() => eintragFinder(eintraege, thread), [eintraege, thread]);

  // Öffnen: erste ungelesene oben (Linie darüber), sonst ganz unten; nach einem Hop die gemeinsame Nachricht
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (props.focusMail && keys.includes(props.focusMail)) return jump(props.focusMail);
    const line = firstUnread ? el.querySelector<HTMLElement>(".vl-unread-line") : null;
    if (line) el.scrollTop = Math.max(0, line.offsetTop - 8);
    else el.scrollTop = el.scrollHeight;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Neue Nachricht im offenen Thread (eigene gesendet, Antwort eingetroffen): nach unten, wenn man unten war
  const count = eintraege.length;
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [count]);

  // Ältere Einträge beim Hochscrollen nachladen, Stand halten
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    const box = scroller.current;
    if (!el || !box || start === 0 || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      const before = box.scrollHeight;
      setLimit((l) => l + PAGE);
      requestAnimationFrame(() => (box.scrollTop += box.scrollHeight - before));
    }, { root: box, rootMargin: "200px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [start]);

  // ------------------------------------------------------------ Tastatur (Fokus im Verlauf)

  const cardKeys = useMemo(() => keys.filter((_, i) => i >= start && eintraege[i]!.art !== "sprung"), [keys, start, eintraege]);
  const moveFocus = (delta: number) => {
    const cur = focusKey ? cardKeys.indexOf(focusKey) : -1;
    const next = cardKeys[Math.max(0, Math.min(cardKeys.length - 1, cur < 0 ? cardKeys.length - 1 : cur + delta))];
    if (!next) return;
    setFocusKey(next);
    requestAnimationFrame(() => {
      const i = keys.indexOf(next);
      const el = scroller.current?.querySelectorAll<HTMLElement>("[data-vl-entry]")[i - start];
      el?.querySelector<HTMLElement>(".vl-card")?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
    });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true'], .vl-reply")) return;
    if (e.altKey && e.key === "ArrowLeft" && props.back) {
      e.preventDefault();
      props.back.onBack();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const focused = focusKey ? eintraege[keys.indexOf(focusKey)] : undefined;
    if (e.key === "ArrowDown" || e.key === "j") moveFocus(1);
    else if (e.key === "ArrowUp" || e.key === "k") moveFocus(-1);
    else if ((e.key === "Enter" || e.key === " ") && focusKey && focusKey !== newest) toggle(focusKey);
    else if (focused?.art === "nachricht" && e.key.toLowerCase() === "r") reply(e.shiftKey ? "replyAll" : "reply", focused.mail);
    else if (focused?.art === "nachricht" && e.key.toLowerCase() === "a") reply("replyAll", focused.mail);
    else if (focused?.art === "nachricht" && e.key.toLowerCase() === "f") reply("forward", focused.mail);
    else if (e.key === "Escape") props.onBack();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    // Alt+← auch ohne Fokus im Verlauf (Fenster), solange ein Hop zurückführt
    if (!props.back) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft" && !(e.target as HTMLElement).closest("input, textarea, [contenteditable='true']")) {
        e.preventDefault();
        props.back?.onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.back]);

  // ------------------------------------------------------------ Karten

  const k: KartenKontext = useMemo(
    () => ({
      s,
      own,
      ich: eigeneAdressen(s, []),
      conv,
      thread,
      multiBox: boxes.length > 1,
      mobile: props.mobile,
      contextProjectId: props.contextProjectId,
      onReply: reply,
      onJump: jump,
      eintragVon: finder,
      onPreview: (m, a) => setPreview({ m, a }),
      openMenu: (e, entries, label) => (e instanceof HTMLElement ? menu.openBelow(e, entries, label) : menu.openAt(e, entries, label)),
    }),
    [s, own, conv, thread, boxes.length, props.mobile, props.contextProjectId, reply, jump, finder, menu.openAt, menu.openBelow], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const hop = (e: Extract<VerlaufEintrag, { art: "sprung" }>, i: number) => {
    const other = conversationThread(s, e.nachThread, boxes);
    const first = other[0];
    const names = first ? Array.from(new Set(first.to.filter((a) => !own.has(a.email.toLowerCase())).map(nameOf))).slice(0, 2).join(", ") : "";
    return (
      <div key={keys[i]} data-vl-entry="">
        <HopZeile
          richtung={e.richtung}
          title={titel(first?.subject ?? "") || t("common.noSubject")}
          names={names || "—"}
          count={other.length}
          unsure={e.grund === "zitat"}
          onOpen={() => props.onHop(e.nachThread, e.nachMail)}
        />
      </div>
    );
  };

  const rows: ReactNode[] = [];
  let lastDay: string | null = null;
  for (let i = start; i < eintraege.length; i += 1) {
    const e = eintraege[i]!;
    const key = keys[i]!;
    const when = eintragZeit(e);
    if (when && tagKey(when) !== lastDay) {
      lastDay = tagKey(when);
      rows.push(<TagesTrenner key={`d:${lastDay}:${i}`} iso={when} />);
    }
    if (e.art === "nachricht" && e.mail.id === firstUnread) rows.push(<UngelesenLinie key="unread" />);
    if (e.art === "sprung") {
      rows.push(hop(e, i));
      continue;
    }
    if (e.art === "nachricht" && istLesebestaetigung(e.mail) && e.mail.id !== newest) {
      rows.push(
        <div key={key} data-vl-entry="" className="vl-receipt">
          <Check size={13} aria-hidden />
          <span>{t("verlauf.readBy", { name: nameOf(e.mail.from) })}</span>
          <span className="app-num">{new Date(e.mail.date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
        </div>,
      );
      continue;
    }
    rows.push(
      <div key={key} data-vl-entry="" data-vl-key={key}>
        {e.art === "nachricht" ? (
          <NachrichtKarte
            k={k}
            m={e.mail}
            z={e.z}
            open={istOffen(key, newest, toggled)}
            newest={key === newest}
            showSubject={subjects.has(i)}
            focused={focusKey === key}
            flash={flash === key}
            onToggle={() => toggle(key)}
            onFocus={() => setFocusKey(key)}
          />
        ) : (
          // Zwischenmails aus der neuesten Nachricht starten offen: sie sind deren Inhalt (Weitergeleitetes, Florians Beispiel)
          <ZwischenKarte k={k} e={e} open={toggled.has(key) !== (e.aus === newest)} flash={flash === key} showSubject={subjects.has(i)} focused={focusKey === key} onToggle={() => toggle(key)} onFocus={() => setFocusKey(key)} />
        )}
      </div>,
    );
  }

  const participants = useMemo(() => gegenueber(thread, own), [thread, own]);
  // Alle auf: jeder Eintrag, dessen Start „zu“ ist (Zwischenmails der neuesten Nachricht starten offen)
  const allOpen = () => setToggled(new Set(keys.filter((_, i) => { const e = eintraege[i]!; return e.art === "nachricht" || (e.art === "zwischen" && e.aus !== newest); })));
  const allClosed = () => setToggled(new Set(keys.filter((_, i) => { const e = eintraege[i]!; return e.art === "zwischen" && e.aus === newest; })));
  const more = (): MenuEntry[] => [
    // Handy (#394/#411): warum die Mail nicht zählt, und „Trotzdem zählen“ – dieselbe Abfrage wie in der klassischen Ansicht
    ...countAnywayTop(getState(), conv, thread, !!props.mobile),
    { label: t("verlauf.expandAll"), icon: <ChevronsUpDown size={16} />, onSelect: allOpen },
    { label: t("verlauf.collapseAll"), icon: <ChevronsDownUp size={16} />, onSelect: allClosed },
    "divider",
    ...convMenu(s, conv, { folders: props.folders, onForwardAttachment: props.onForwardAttachment, onLeave: props.onLeave, onReply: (mode) => setAnfrage({ art: mode, nonce: Date.now() }) }),
  ];

  const title = titel(thread[0]?.subject ?? draft?.subject ?? "") || t("common.noSubject");
  const sendAnywayNow = (f: MailMessage) => {
    // außenwirkung: „Trotzdem senden“ nach „Nicht sicher, ob gesendet“ nur auf ausdrücklichen Klick mit Rückfrage; der
    // Abgleich sucht vorher noch einmal und sendet sonst mit derselben Message-ID (vorhandener Versandweg, sendMail)
    mutate(t("mail.emailSent"), (x) => void sendAnyway(x, { id: f.id, mailboxId: f.mailboxId, to: f.to, cc: f.cc, bcc: f.bcc ?? [], subject: f.subject, body: f.body, html: f.html, quoted: f.quoted, attachments: f.attachments, conversationId: f.conversationId, inReplyTo: f.inReplyTo }));
    toastSending(f.id, f.to.map((a) => a.name || a.email).join(", "));
  };
  const resend = (failed: MailMessage) => {
    // außenwirkung: erneut senden nur auf ausdrücklichen Klick („Erneut senden“), vorhandener Versandweg
    mutate(t("mail.emailSent"), (x) => void sendMail(x, { id: failed.id, mailboxId: failed.mailboxId, to: failed.to, cc: failed.cc, bcc: failed.bcc ?? [], subject: failed.subject, body: failed.body, html: failed.html, quoted: failed.quoted, attachments: failed.attachments, conversationId: failed.conversationId, inReplyTo: failed.inReplyTo }));
    toastSending(failed.id, failed.to.map((a) => a.name || a.email).join(", "));
  };

  return (
    <div className={`vl-thread${props.mobile ? " is-m" : ""}`} ref={root} data-verlauf-keys="" onKeyDown={onKeyDown}>
      <header className="vl-head">
        {props.mobile && <DetailBack icon={<ArrowLeft size={18} />} onBack={props.onBack} />}
        {props.back && <IconBtn label={t("verlauf.back", { title: props.back.title })} shortcut="Alt ←" icon={<ArrowLeft size={16} />} onClick={props.back.onBack} />}
        <div className="vl-head-main">
          <div className="vl-head-titleline">
            <h2 className="vl-head-title app-ellipsis">{title}</h2>
            {(thread.at(-1) ?? draft) && <MailZeichen id={(thread.at(-1) ?? draft)!.id} mails={draft ? [...thread, draft] : thread} />}
          </div>
          <div className="vl-head-people app-ellipsis">
            {participants.map((a, i) => (
              <span key={a.email}>
                <button
                  type="button"
                  className="vl-person-link"
                  data-tip={a.email}
                  onClick={(ev) => {
                    setPerson(a);
                    personPop.open(ev.currentTarget);
                  }}
                >
                  {nameOf(a)}
                </button>
                {i < participants.length - 1 ? ", " : ""}
              </span>
            ))}
          </div>
        </div>
        <div className="vl-head-actions">
          {st.hasIncoming && !st.trashed && (
            <button type="button" className={`ml-done-btn${st.done ? " is-on" : ""}`} onClick={() => toggleDone(s, conv)} aria-pressed={st.done} data-tip={st.done ? t("mail.markAsOpenAgain") : t("mail.checkOffAsDone")}>
              <span className={`app-check is-round${st.done ? " is-on" : ""}`}>{st.done && <Check size={11} strokeWidth={3} />}</span>
              {!props.mobile && <span className="ml-label">{st.done ? t("common.done2") : t("mail.markDone")}</span>}
            </button>
          )}
          {/* Handy: Projekt über „…“ (wenig Platz für den Titel) */}
          {!st.sharedOnly && !props.mobile && (project && project.id !== props.contextProjectId ? <ProjectTag project={project} tip={t("mail.changeProject")} onClick={() => pickAssign(s, conv)} /> : !project && <IconBtn label={t("common.assignProject")} icon={<FolderInput size={16} />} onClick={() => pickAssign(s, conv)} />)}
          <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, more, t("common.moreActions"))} />
        </div>
      </header>
      <div
        className="vl-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {/* was aus der Unterhaltung entstanden ist (Aufgabe, Termin) – wie im klassischen Lesebereich (#412) */}
        <LinkedWork s={s} conversationId={conv.id} />
        <div className="vl-cards" role="feed" aria-label={title}>
          {start > 0 && <div ref={sentinel} className="vl-more" aria-hidden />}
          {rows}
          {failed.map((f) =>
            f.sendError!.unsicher ? (
              // nach unklarem Ausgang nichts gefunden: nie von selbst erneut senden (graph/exec.ts „mail.send“)
              <div key={f.id} className="vl-failed is-unsure" role="status">
                <span className="vl-failed-text">
                  <strong>{t("verlauf.unsure")}</strong>
                </span>
                <Btn variant="ghost" onClick={() => openAppLink(outlookSentItems(s, f.mailboxId))}>
                  {t("verlauf.lookInSent")}
                </Btn>
                <Btn variant="ghost" onClick={() => confirmAction(t("verlauf.sendAnywayAsk"), t("mail.sendAnyway"), () => sendAnywayNow(f), { body: t("verlauf.sendAnywayHint") })}>
                  {t("mail.sendAnyway")}
                </Btn>
              </div>
            ) : (
            <div key={f.id} className="vl-failed">
              <span className="vl-failed-text">
                <strong>{t("verlauf.unsent")}</strong> · {f.sendError!.text}
              </span>
              {/* in Outlook geändert: erst im Schreibfenster ansehen, was dazukam */}
              {!f.sendError!.pruefen && (
                <Btn variant="ghost" onClick={() => resend(f)}>
                  {t("verlauf.resend")}
                </Btn>
              )}
              <Btn variant="ghost" icon={<Pencil size={14} />} onClick={() => props.onBig({ id: f.id, mailboxId: f.mailboxId, to: f.to, cc: f.cc, bcc: f.bcc ?? [], subject: f.subject, body: f.body, html: f.html, quoted: f.quoted, attachments: f.attachments, conversationId: f.conversationId, inReplyTo: f.inReplyTo })}>
                {t("verlauf.edit")}
              </Btn>
            </div>
            ),
          )}
          {checking.map((m) => (
            <div key={`c:${m.id}`} className="vl-failed is-checking" role="status">
              <span className="vl-failed-text">
                <Loading inline /> <strong>{t("verlauf.checking")}</strong>
              </span>
            </div>
          ))}
          {extraDrafts.map((x) => (
            <button key={x.id} type="button" className="vl-draft-card" onClick={() => props.onBig({ id: x.id, mailboxId: x.mailboxId, to: x.to, cc: x.cc, bcc: x.bcc ?? [], subject: x.subject, body: x.body, html: x.html, quoted: x.quoted, attachments: x.attachments, conversationId: x.conversationId, inReplyTo: x.inReplyTo })}>
              <span className="vl-draft-label">{t("common.draft")}</span>
              <span className="app-ellipsis">{x.body.split("\n").find((l) => l.trim()) ?? ""}</span>
            </button>
          ))}
        </div>
      </div>
      {!st.trashed && (
        <Antwortfeld
          s={s}
          own={own}
          boxes={boxes}
          convId={convId}
          thread={thread}
          contextProjectId={props.contextProjectId}
          mobile={props.mobile}
          anfrage={anfrage}
          draft={draft && !draft.sendError ? draft : undefined}
          homeBox={props.homeBox}
          onSent={() => (atBottom.current = true)}
          onBig={props.onBig}
        />
      )}
      {personPop.render(
        (close) =>
          person && (
            <div className="vl-person-card">
              <strong>{nameOf(person)}</strong>
              <span className="app-muted app-ellipsis">{person.email}</span>
              {props.onPerson && (
                <Btn variant="ghost" onClick={() => (close(), props.onPerson!(person.email))}>
                  {t("verlauf.withPerson")}
                </Btn>
              )}
            </div>
          ),
        { label: person ? nameOf(person) : "", className: "vl-person-pop" },
      )}
      {preview && <PreviewDialog att={preview.a} onClose={() => setPreview(null)} />}
      {menu.element}
    </div>
  );
}
