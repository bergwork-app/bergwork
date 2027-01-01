// Inhalt einer geöffneten Nachricht wie in Outlook: HTML bereinigt im abgeschotteten iframe (keine Skripte, strenge
// CSP), eingebettete Bilder nachgeladen (der Inhalt steht vorher, die Bilder kommen ins stehende Dokument), externe
// Bilder erst auf „Bilder laden“ (je Absender merkbar), Termineinladungen mit Zusagen/Mit Vorbehalt/Absagen, „Im
// Kalender zeigen“ und „Teams beitreten“.
// Ohne Microsoft 365 (Beispieldaten, geteilte Kopien) bleibt der Text aus dem Abgleich (`fallback`).

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { CalendarDays, CalendarX2, Check, CircleHelp, ImageOff, MapPin, Sun, X } from "../../ui/icons";
import type { CalendarEvent, MailMessage, State } from "../../domain/types";
import { cidKey, mailDocument, sanitizeMailHtml, teamsJoinUrl, type MailHtmlResult } from "../../domain/mail-html";
import { deleteEvent, respondEvent } from "../../domain/calendar";
import { fmtDate, fmtEventRange, fromDayKey } from "../../domain/dates";
import { getState, mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Btn, IconBtn } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { TeamsJoinButton, openContentUrl } from "../m365/OpenIn";
import { installLinkRouter } from "../locate/looks";
import { t } from "../../i18n";
import { forgetMailView, mailboxAddress, remoteImagesAllowed, setRemoteImagesAllowed, useMailView } from "./mailContent";
import { quoteHtml, quotedFrom, splitQuotedHtml } from "../../domain/mail-compose";
import { getBlob } from "../../domain/blobs";
import { QuoteToggle, useZitatOffen } from "./QuoteToggle";
import { signatureImageData } from "../../domain/signature";
import { base64Blob } from "./signatureImages";
import { sameAccount } from "../../graph/konto";
import type { GraphMeeting, MailView } from "../../graph/mail-view";
import { farbAnpassung, type Farben } from "../../domain/mail-farben";
import { useDunkel, useMailFarben, useOriginalHell } from "./mailFarben";
import "../../i18n/verlauf";
import type { Gliederung } from "./verlauf/klassisch";

/**
 * `lightButton: false`: der Sonnen-Knopf steht schon außen (Karte im Verlauf). `gliederung` (klassische Konversation,
 * verlauf/klassisch.tsx): zitierter Verlauf über den Zerleger gegliedert statt als zweites Blatt; erkennt er nichts
 * sicher, bleibt es wie bisher
 */
export function MailBody(props: { s: State; m: MailMessage; fallback: ReactNode; quote?: "reply" | "forward"; lightButton?: boolean; gliederung?: Gliederung | null }) {
  const { s, m } = props;
  const { view: remote, loading, reload } = useMailView(m, true);
  // In berg:work geschrieben (HTML mit eingebetteten Bildern): ohne Outlook-Fassung (Demo, noch nicht abgeglichen) so zeigen
  const local = useLocalView(s, m, !remote);
  const view = remote ?? local;
  // Bis die HTML-Fassung steht: der Text aus dem Abgleich (sofort lesbar) mit kleinem Kreisel in der Ecke; ohne Text
  // Platzhalter-Zeilen statt einer leeren Fläche (beides erst nach 300 ms, ui/Loading.tsx)
  // Mail nur aus Bildern: ohne Text (Platzhalter „[cid:…]“ fallen beim Einlesen weg, domain/mail-text.ts)
  const waiting = m.body.trim() ? (
    <div className="ml-body-pending">
      <Loading inline className="ml-body-spin" />
      {props.fallback}
    </div>
  ) : (
    <Loading kind="lines" lines={4} className="ml-body-lines" />
  );
  return (
    <>
      {view?.meeting && <MeetingCard s={s} m={m} view={view} meeting={view.meeting} onChanged={reload} />}
      {remote?.contentType === "html" ? (
        <HtmlBody m={m} view={remote} loading={loading} waiting={waiting} quote={props.quote} lightButton={props.lightButton !== false} gliederung={props.gliederung ?? null} />
      ) : local ? (
        <LocalHtml id={m.id} view={local} quote={props.quote} lightButton={props.lightButton !== false} gliederung={props.gliederung ?? null} />
      ) : loading ? (
        waiting
      ) : (
        props.fallback
      )}
    </>
  );
}

/**
 * Eigene HTML-Mail direkt im Lesebereich (bereinigt wie fremde, ohne <style>): Text bleibt durchsuchbar und
 * zugänglich, eingebettete Bilder aus dem Gerätespeicher. Verlauf wie bei fremden Mails eingeklappt.
 */
function LocalHtml({ id, view, quote, lightButton, gliederung }: { id: string; view: MailView; quote?: "reply" | "forward"; lightButton: boolean; gliederung: Gliederung | null }) {
  // klassische Konversation: Zitat gegliedert (Zerleger), sonst die bisherige Trennung
  const gegliedert = useMemo(() => (quote && gliederung ? gliederung.html(view.content) : null), [quote, gliederung, view.content]);
  const parts = useMemo(() => (gegliedert ? { own: gegliedert.eigen, quoted: "" } : quote ? splitQuotedHtml(view.content) : { own: view.content, quoted: "" }), [view.content, quote, gegliedert]);
  const [showQuoted, toggleQuoted] = useZitatOffen(quote === "forward");
  const inline = useMemo(() => new Map(Object.entries(view.inline)), [view.inline]);
  const box = useRef<HTMLDivElement>(null);
  const { anpassung, light, toggle, dunkel } = useAnpassung(id, box);
  const clean = (html: string) => sanitizeMailHtml(html, { inline, allowRemote: false, farben: anpassung }).html.replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");
  const own = useMemo(() => clean(parts.quoted || gegliedert ? parts.own : view.content), [parts, view.content, inline, anpassung, gegliedert]); // eslint-disable-line react-hooks/exhaustive-deps
  const quoted = useMemo(() => (parts.quoted && showQuoted ? clean(parts.quoted) : ""), [parts, showQuoted, inline, anpassung]); // eslint-disable-line react-hooks/exhaustive-deps
  const fwdFrom = quote === "forward" && parts.quoted ? quotedFrom(parts.quoted)?.name ?? "" : null;
  return (
    <div ref={box} className={`ml-own-html${dunkel && lightButton ? " has-light" : ""}${dunkel && light ? " is-light" : ""}`}>
      {dunkel && lightButton && <LightButton on={light} onToggle={toggle} />}
      <div dangerouslySetInnerHTML={{ __html: own }} />
      {gegliedert?.zitat(inline, false)}
      {parts.quoted && (
        <QuoteToggle open={showQuoted} onToggle={toggleQuoted} forwardFrom={fwdFrom}>
          {quoted && <div className="ml-own-quoted" dangerouslySetInnerHTML={{ __html: quoted }} />}
        </QuoteToggle>
      )}
    </div>
  );
}

/** Eigene HTML-Mail aus dem Zustand: eigener Teil + Verlauf, eingebettete Bilder aus dem Gerätespeicher */
function useLocalView(s: State, m: MailMessage, want: boolean): MailView | null {
  const parent = m.quoted && m.inReplyTo ? s.mails.find((x) => x.id === m.inReplyTo) : undefined;
  const content = want && m.html !== undefined ? `${m.html}${parent ? quoteHtml(parent) : ""}` : null;
  const [inline, setInline] = useState<Record<string, string>>({});
  const keys = m.attachments.filter((a) => a.inline && a.contentId && a.content?.type === "blob").map((a) => `${a.contentId}|${(a.content as { key: string }).key}`).join(",");
  useEffect(() => {
    if (!content || !keys) return;
    let live = true;
    void Promise.all(
      m.attachments
        .filter((a) => a.inline && a.contentId && a.content?.type === "blob")
        .map(async (a) => {
          const key = (a.content as { key: string }).key;
          const sig = signatureImageData(getState(), key);
          const blob = (await getBlob(key)) ?? (sig ? base64Blob(sig.data, sig.mime) : undefined);
          return blob ? ([cidKey(a.contentId!), await dataUrl(blob)] as const) : null;
        }),
    ).then((pairs) => live && setInline(Object.fromEntries(pairs.filter((p): p is readonly [string, string] => !!p))));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content !== null, keys]);
  return useMemo(() => (content === null ? null : { contentType: "html" as const, content, inline }), [content, inline]);
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

// ---------------------------------------------------------------- HTML im iframe

/** Dokumente, an denen Höhe/Linkklick schon hängen */
const wired = new WeakSet<Document>();

/** Eingebettete Bilder, die nach dem Inhalt kamen, in das stehende Dokument einsetzen (kein Neuladen, kein Springen) */
function placeImages(fd: Document, inline: Record<string, string>) {
  for (const img of fd.querySelectorAll<HTMLImageElement>("img[data-cid]")) {
    const url = inline[img.dataset.cid ?? ""];
    if (url && !img.getAttribute("src")) img.setAttribute("src", url);
  }
}

/**
 * Dunkelmodus (Rückmeldung 27.11.2026): Farben der Mail an die Fläche angepasst (domain/mail-farben.ts), statt eines weißen
 * Blatts; „Original hell anzeigen“ (Sonne) je Mail für die Sitzung. Hellmodus: null, die Mail bleibt, wie sie ist.
 * Nur Anzeige – was gesendet wird, berührt das nicht.
 */
function useAnpassung(id: string, box: RefObject<HTMLElement | null>) {
  const dunkel = useDunkel();
  const farben = useMailFarben(box);
  const [light, toggle] = useOriginalHell(id);
  const f: Farben | null = dunkel && !light ? farben : null;
  const anpassung = useMemo(() => (f ? farbAnpassung(f) : undefined), [f]);
  // bis die Farben der Fläche gemessen sind (vor dem ersten Zeichnen), nichts bereinigen
  return { dunkel, light, toggle, farben: f, anpassung, pending: dunkel && !light && !farben };
}

function LightButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return <IconBtn small className="ml-html-light" label={t("verlauf.originalLight")} icon={<Sun size={14} />} on={on} onClick={onToggle} />;
}

function HtmlBody({ m, view, loading, waiting, quote, lightButton, gliederung }: { m: MailMessage; view: MailView; loading: boolean; waiting: ReactNode; quote?: "reply" | "forward"; lightButton: boolean; gliederung: Gliederung | null }) {
  const box = useRef<HTMLDivElement>(null);
  const { anpassung, farben, light, toggle, dunkel, pending } = useAnpassung(m.id, box);
  const sender = m.from.email;
  const [allowed, setAllowed] = useState(() => remoteImagesAllowed(sender));
  const [remembered, setRemembered] = useState(() => remoteImagesAllowed(sender));
  // Zitierter Verlauf wie Outlook eingeklappt („…“); Weiterleitung: offen mit Absender (#169, #187). Eigener Teil und
  // Verlauf in je einem Rahmen, dazwischen der Schalter; Stile aus dem Kopf (Outlook-Klassen) gelten für beide
  // Klassische Konversation: Zitat gegliedert (Zerleger) – der eigene Teil bleibt im Blatt, das Zitat steht darunter
  const gegliedert = useMemo(() => (quote && gliederung ? gliederung.html(view.content) : null), [quote, gliederung, view.content]);
  const parts = useMemo(() => {
    const head = /^[\s\S]*?<body\b[^>]*>/i.exec(view.content)?.[0] ?? "";
    if (gegliedert) return { own: `${head}${gegliedert.eigen}`, quoted: "" };
    const split = quote ? splitQuotedHtml(view.content) : { own: view.content, quoted: "" };
    if (!split.quoted) return { own: view.content, quoted: "" };
    return { own: `${head}${split.own}`, quoted: `${head}${split.quoted}` };
  }, [view.content, quote, gegliedert]);
  const inlineMap = useMemo(() => new Map(Object.entries(view.inline)), [view.inline]);
  const [showQuoted, toggleQuoted] = useZitatOffen(quote === "forward");
  // Bilder, die beim Aufbau schon da sind, stehen gleich im Dokument; spätere setzt placeImages ein
  const inline = useRef(view.inline);
  inline.current = view.inline;
  const clean = useMemo(() => (pending ? EMPTY : sanitizeMailHtml(parts.own, { inline: new Map(Object.entries(inline.current)), allowRemote: allowed, farben: anpassung })), [parts.own, allowed, anpassung, pending]);
  const cleanQuoted = useMemo(
    () => (parts.quoted && showQuoted && !pending ? sanitizeMailHtml(parts.quoted, { inline: new Map(Object.entries(inline.current)), allowRemote: allowed, farben: anpassung }) : null),
    [parts.quoted, showQuoted, allowed, anpassung, pending],
  );
  const blocked = clean.blocked + (cleanQuoted?.blocked ?? 0);
  const fwdFrom = useMemo(() => (quote === "forward" && parts.quoted ? quotedFrom(parts.quoted)?.name ?? "" : null), [quote, parts.quoted]);

  return (
    <div ref={box} className={`ml-html${dunkel && lightButton ? " has-light" : ""}`}>
      {dunkel && lightButton && <LightButton on={light} onToggle={toggle} />}
      {blocked > 0 && !allowed && (
        <div className="ml-html-images" role="status">
          <ImageOff size={14} aria-hidden />
          <span className="ml-html-images-text">{t("mailview.remoteBlocked", { count: blocked })}</span>
          <Btn variant="ghost" onClick={() => setAllowed(true)}>
            {t("mailview.loadImages")}
          </Btn>
          {sender && (
            <Btn
              variant="ghost"
              onClick={() => {
                setRemoteImagesAllowed(sender, true);
                setRemembered(true);
                setAllowed(true);
              }}
            >
              {t("mailview.alwaysFrom", { sender })}
            </Btn>
          )}
        </div>
      )}
      {remembered && allowed && sender && (
        <div className="ml-html-images is-quiet">
          <span className="ml-html-images-text app-muted">{t("mailview.alwaysOn", { sender })}</span>
          <Btn
            variant="ghost"
            onClick={() => {
              setRemoteImagesAllowed(sender, false);
              setRemembered(false);
              setAllowed(false);
            }}
          >
            {t("mailview.forget")}
          </Btn>
        </div>
      )}
      {pending ? waiting : <MailFrame title={m.subject} clean={clean} allowRemote={allowed} farben={farben} inline={view.inline} loading={loading} waiting={waiting} />}
      {gegliedert && !pending && gegliedert.zitat(inlineMap, allowed)}
      {parts.quoted && (
        <QuoteToggle open={showQuoted} onToggle={toggleQuoted} forwardFrom={fwdFrom}>
          {cleanQuoted && <MailFrame title={m.subject} clean={cleanQuoted} allowRemote={allowed} farben={farben} inline={view.inline} loading={false} waiting={null} />}
        </QuoteToggle>
      )}
    </div>
  );
}

/** Bereinigtes HTML im abgeschotteten Rahmen: Höhe folgt dem Inhalt, Links öffnen außerhalb, Bilder kommen nach */
const EMPTY: MailHtmlResult = { html: "", blocked: 0, missing: [] };

function MailFrame({ title, clean, allowRemote, farben, inline: inlineNow, loading, waiting }: { title: string; clean: MailHtmlResult; allowRemote: boolean; farben: Farben | null; inline: Record<string, string>; loading: boolean; waiting: ReactNode }) {
  const inline = useRef(inlineNow);
  inline.current = inlineNow;
  const doc = useMemo(() => mailDocument(clean, { allowRemote, farben: farben ?? undefined }), [clean, allowRemote, farben]);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(80);
  // Sichtbar, sobald das Dokument steht (nicht erst nach `load`: das wartet auf alle externen Bilder)
  const [readyDoc, setReadyDoc] = useState<string | null>(null);
  const ready = readyDoc === doc;

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let observer: ResizeObserver | null = null;
    let raf = 0;
    let stopped = false;
    const until = Date.now() + 15_000;
    const measure = () => {
      const fd = el.contentDocument;
      if (!fd?.documentElement) return;
      setHeight(Math.max(40, Math.ceil(fd.documentElement.scrollHeight)));
    };
    const wire = (fd: Document) => {
      wired.add(fd);
      placeImages(fd, inline.current);
      measure();
      setReadyDoc(doc);
      // Bilder laden nach: Höhe nachziehen
      fd.addEventListener("load", measure, true);
      // Links: berg:work-Orte in der App, sonst nach außen – derselbe Weg wie überall (features/locate/looks.ts, #297)
      installLinkRouter(fd);
      if (typeof ResizeObserver !== "undefined" && fd.body) {
        observer = new ResizeObserver(measure);
        observer.observe(fd.body);
      }
    };
    // Bild für Bild nachsehen, ob das neue srcdoc-Dokument geparst ist (das vorige ist schon verdrahtet)
    const poll = () => {
      if (stopped) return;
      const fd = el.contentDocument;
      if (fd && !wired.has(fd) && fd.URL === "about:srcdoc" && fd.readyState !== "loading" && fd.body) return wire(fd);
      if (Date.now() < until) raf = requestAnimationFrame(poll);
    };
    const onLoad = () => {
      const fd = el.contentDocument;
      if (fd && !wired.has(fd)) wire(fd);
    };
    el.addEventListener("load", onLoad);
    poll();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      el.removeEventListener("load", onLoad);
      observer?.disconnect();
    };
  }, [doc]);

  useEffect(() => {
    const fd = ready ? frame.current?.contentDocument : null;
    if (fd) placeImages(fd, inlineNow);
  }, [ready, inlineNow]);

  return (
    <div className={`ml-html-stage${ready ? "" : " is-pending"}`}>
      {!ready && waiting}
      {/* eingebettete Bilder bzw. Termindaten folgen noch */}
      {ready && loading && <Loading inline className="ml-html-spin" />}
      {/* sandbox ohne allow-scripts: kein Skript läuft; allow-same-origin nur, damit Höhe, Bilder und Linkklicks erreichbar sind */}
      <iframe ref={frame} className={`ml-html-frame${farben ? " is-adapted" : ""}`} title={title} sandbox="allow-same-origin" srcDoc={doc} style={{ height }} referrerPolicy="no-referrer" />
    </div>
  );
}

// ---------------------------------------------------------------- Termineinladung

type Answer = "accepted" | "tentative" | "declined";
const ACTION: Record<Answer, "accept" | "tentativelyAccept" | "decline"> = { accepted: "accept", tentative: "tentativelyAccept", declined: "decline" };

function answerOf(r: string | undefined): CalendarEvent["response"] {
  if (r === "accepted" || r === "organizer") return "accepted";
  if (r === "tentativelyAccepted") return "tentative";
  if (r === "declined") return "declined";
  return "none";
}
const answerLabel = (a: Answer) => (a === "accepted" ? t("calendar.accept") : a === "tentative" ? t("mailview.tentative") : t("calendar.decline"));
const utcIso = (x: { dateTime: string; timeZone?: string } | undefined) => {
  if (!x?.dateTime) return undefined;
  const raw = x.dateTime;
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(raw) ? raw : `${raw.replace(/(\.\d{3})\d*$/, "$1")}Z`).toISOString();
};

/** Termin im abgeglichenen Kalender zur Einladung (gleicher Outlook-Termin bzw. seine Serie) */
export function meetingEvent(s: State, meeting: GraphMeeting): CalendarEvent | undefined {
  const ids = [meeting.event?.id, meeting.event?.seriesMasterId].filter(Boolean) as string[];
  if (!ids.length) return undefined;
  return s.events.find((e) => !!e.graph && ids.includes(e.graph.id));
}

function MeetingCard(props: { s: State; m: MailMessage; view: MailView; meeting: GraphMeeting; onChanged: () => void }) {
  const { s, m, meeting } = props;
  const ev = meeting.event;
  const local = meetingEvent(s, meeting);
  const own = mailboxAddress(s, m) === "me";
  const [sent, setSent] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  // Status: zuerst der Kalender (gleicher Stand wie dort), dann Outlook, dann die eben gesendete Antwort
  const status = (local?.response && local.response !== "none" ? local.response : sent ?? answerOf(ev?.responseStatus?.response)) as CalendarEvent["response"];
  const start = local?.start ?? utcIso(ev?.start) ?? utcIso(meeting.start);
  const end = local?.end ?? utcIso(ev?.end) ?? utcIso(meeting.end);
  const allDay = local?.allDay ?? ev?.isAllDay ?? meeting.isAllDay;
  const location = local?.location ?? ev?.location?.displayName ?? meeting.location;
  const join = ev?.onlineMeeting?.joinUrl || teamsJoinUrl(props.view.content);
  const isRequest = meeting.type === "meetingRequest";
  const cancelled = meeting.type === "meetingCancelled" || !!ev?.isCancelled;
  const organizer = ev?.isOrganizer === true;
  const reply = ({ meetingAccepted: "acceptedBy", meetingTenativelyAccepted: "tentativeBy", meetingTentativelyAccepted: "tentativeBy", meetingDeclined: "declinedBy" } as const)[meeting.type as "meetingAccepted"];

  const answer = async (a: Answer) => {
    if (local?.graph) {
      // Über den Kalender: dieselbe Änderung wie dort (Abgleich sendet accept/tentativelyAccept/decline)
      mutate(t("calendar.responseSent"), (d) => respondEvent(d, local.id, a));
      toast(t("mailview.answered", { answer: answerLabel(a) }));
      return;
    }
    if (!ev?.id) return;
    setBusy(true);
    try {
      const sync = (await import("../../graph/boot")).graphSync();
      const jetzt = sync?.status().account;
      // i18n-ignore (technischer Fehlertext)
      if (!sync || !jetzt || !s.graph?.account || !sameAccount(s.graph.account, jetzt)) throw new Error("offline");
      const transport = sync.transport;
      const { askAussen } = await import("../calendar/aussen-frage");
      const { respondToMeeting } = await import("../../graph/mail-view");
      const fertig = await respondToMeeting(transport, mailboxAddress(s, m), ev.id, ACTION[a], (termin) => new Promise((resolve) => {
        const wer = termin.organizer!.emailAddress;
        askAussen({
          an: [{ name: wer.name || wer.address!, email: wer.address!, art: "response" }], neu: false,
          termin: { title: termin.subject, start: utcIso(termin.start), end: utcIso(termin.end), location: termin.location?.displayName, response: a },
        }, resolve, () => resolve("later"));
      }));
      if (!fertig) return;
      setSent(a);
      toast(t("mailview.answered", { answer: answerLabel(a) }));
      if (m.graph) forgetMailView(m.graph.id);
      // Kalender gleich nachziehen, damit der Termin dort denselben Status zeigt
      void sync.syncNow();
    } catch (error) {
      toast(t("mailview.answerFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const showInCalendar = () => {
    if (local) return navigate({ scope: "personal", projectId: null, tab: "calendar", item: local.id });
    // Termin aus einer Einladung (Graph): https, enge Liste wie alles in der Mailansicht
    if (ev?.webLink) openContentUrl(ev.webLink);
  };

  return (
    <section className={`ml-invite${cancelled ? " is-cancelled" : ""}`} aria-label={t("mailview.invitation")}>
      <div className="ml-invite-head">
        <span className="ml-invite-icon">{cancelled ? <CalendarX2 size={18} /> : <CalendarDays size={18} />}</span>
        <div className="ml-invite-what">
          <strong className="app-ellipsis">{local?.title ?? ev?.subject ?? m.subject}</strong>
          {start && (
            <span className="app-muted app-num">
              {end ? fmtEventRange(allDay && !local ? fromDayKey(start.slice(0, 10)) : start, allDay && !local ? fromDayKey(end.slice(0, 10)) : end, !!allDay) : fmtDate(start, { weekday: true })}
            </span>
          )}
          {location && (
            <span className="app-muted ml-invite-loc">
              <MapPin size={12} aria-hidden /> {location}
            </span>
          )}
        </div>
      </div>
      {cancelled && <p className="ml-invite-note">{t("mailview.cancelled")}</p>}
      {meeting.isOutOfDate && <p className="ml-invite-note app-muted">{t("mailview.outdated")}</p>}
      {reply && <p className="ml-invite-note">{t(`mailview.${reply}`, { name: m.from.name || m.from.email })}</p>}
      <div className="ml-invite-actions">
        {isRequest && !cancelled && !organizer && own && (
          <div className="ml-invite-answer" role="group" aria-label={t("mailview.yourAnswer")}>
            {(["accepted", "tentative", "declined"] as const).map((a) => (
              <button key={a} type="button" disabled={busy} className={`app-btn ml-invite-btn is-${a}${status === a ? " is-on" : ""}`} aria-pressed={status === a} onClick={() => void answer(a)}>
                {a === "accepted" ? <Check size={14} /> : a === "tentative" ? <CircleHelp size={14} /> : <X size={14} />}
                {answerLabel(a)}
              </button>
            ))}
          </div>
        )}
        {isRequest && !cancelled && !organizer && !own && <span className="app-muted">{t("mailview.sharedMailboxHint")}</span>}
        {organizer && <span className="app-muted">{t("mailview.organizer")}</span>}
        <span className="app-spacer" />
        {join && !cancelled && <TeamsJoinButton url={join} label={t("mailview.teamsJoin")} />}
        {(local || ev?.webLink) && (
          <Btn variant="ghost" icon={<CalendarDays size={15} />} onClick={showInCalendar} tip={local ? undefined : t("mailview.notInCalendar")}>
            {t("common.showInCalendar")}
          </Btn>
        )}
        {cancelled && local && own && (
          <Btn
            variant="ghost"
            icon={<CalendarX2 size={15} />}
            onClick={() => {
              mutate(t("mailview.removed"), (d) => deleteEvent(d, local.id));
              toast(t("mailview.removed"));
              props.onChanged();
            }}
          >
            {t("mailview.removeFromCalendar")}
          </Btn>
        )}
      </div>
      {isRequest && !cancelled && !organizer && own && status === "none" && <span className="ml-invite-status app-muted">{t("mailview.noAnswer")}</span>}
    </section>
  );
}
