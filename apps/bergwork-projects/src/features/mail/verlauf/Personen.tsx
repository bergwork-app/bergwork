// Personen-Ansicht (KONZEPT 7, nur persönlich und Unternehmen): links Personen statt Threads, rechts alle Mails mit
// einer Person chronologisch über alle Threads – jede Karte wie in der Unterhaltung, dazu der Thread-Chip „in: …“
// (Hop in die Unterhaltung). Gruppenmails stehen bei jeder Person einzeln (Rückmeldung 27.11.); Zwischenmails, an denen
// die Person beteiligt war, gestrichelt. Antwortfeld: neue Mail an die Person, „Antworten“ an einer Karte antwortet im
// Thread der Karte.

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Attachment, ID, MailMessage, State } from "../../../domain/types";
import { conversationThread, type DraftInput } from "../../../domain/mail-actions";
import { baueVerlauf, zerlegeMail, type VerlaufEintrag } from "../../../domain/mail-zerleger";
import { fmtRelative } from "../../../domain/dates";
import { Avatar, Checkbox } from "../../../ui/primitives";
import { useMenu } from "../../../ui/menu";
import { Windowed } from "../../../ui/windowed";
import { DetailBack } from "../../../ui/detail";
import { ArrowLeft } from "../../../ui/icons";
import { PreviewDialog } from "../attachments-lazy";
import { t } from "../../../i18n";
import "../../../i18n/verlauf";
import { alsKarte, ersteUngelesene, betreffZeigen, eintragKey, eintragZeit, istOffen, nameOf, tagKey, titel, zwischenMitPerson, type Art, type Person, eigeneAdressen } from "./logic";
import { eintragFinder, sichtbare } from "./zerlegt";
import { NachrichtKarte, TagesTrenner, UngelesenLinie, ZwischenKarte, type KartenKontext } from "./Karte";
import { Antwortfeld, type AntwortAnfrage } from "./Antwortfeld";

export function PersonenListe(props: { people: Person[]; selected: string | null; mobile: boolean; onOpen: (p: Person) => void }) {
  return <Windowed count={props.people.length} estimate={props.mobile ? 76 : 60} render={(i) => <PersonZeile key={props.people[i]!.key} p={props.people[i]!} selected={props.selected === props.people[i]!.key} mobile={props.mobile} onOpen={props.onOpen} />} />;
}

const PersonZeile = memo(function PersonZeile({ p, selected, mobile, onOpen }: { p: Person; selected: boolean; mobile: boolean; onOpen: (p: Person) => void }) {
  const last = p.letzte;
  const snippet = (zerlegeMail(last).eigen.text || last.body).replace(/\s+/g, " ").trim();
  return (
    <div data-person={p.key} role="option" aria-selected={selected} tabIndex={selected ? 0 : -1} className={`vl-row is-person${p.ungelesen ? " is-unread" : ""}${selected ? " is-selected" : ""}${mobile ? " is-m" : ""}`} onClick={() => onOpen(p)}>
      {!mobile && <span className="vl-row-check">{p.offen ? <Checkbox round checked={false} label={t("common.open")} onChange={() => undefined} disabled /> : <span className="ml-row-check-ph" />}</span>}
      <span className="vl-faces" aria-hidden>
        <Avatar person={{ name: p.name }} size={mobile ? 40 : 32} title={false} />
      </span>
      <div className="vl-row-main">
        <div className="vl-row-line">
          {p.ungelesen && <span className="vl-unread-dot" aria-label={t("verlauf.unread")} />}
          <span className="vl-row-who app-ellipsis">{p.name}</span>
          <span className="vl-row-time app-num">{fmtRelative(last.date)}</span>
        </div>
        {p.firma && <div className="vl-row-firm app-ellipsis">{p.firma}</div>}
        <div className="vl-row-line">
          <span className="vl-row-snippet app-ellipsis">
            <span className="vl-row-subj">{titel(last.subject) || t("common.noSubject")}</span>
            {snippet ? ` – ${snippet}` : ""}
          </span>
        </div>
      </div>
    </div>
  );
});

export interface PersonVerlaufProps {
  s: State;
  person: Person;
  boxes: ID[];
  own: ReadonlySet<string>;
  homeBox: ID;
  mobile: boolean;
  onBack: () => void;
  /** Thread-Chip: in die Unterhaltung springen (Hop, „←“ führt zurück) */
  onThread: (convId: ID, mailId: ID) => void;
  onBig: (input: DraftInput) => void;
}

const PAGE = 40;

export function PersonVerlauf(props: PersonVerlaufProps) {
  const { s, person, boxes, own } = props;
  // Nachrichten der Person, dazu Zwischenmails ihrer Threads, an denen sie beteiligt war – chronologisch
  const eintraege = useMemo(() => {
    const alle = sichtbare(s, boxes);
    const out: VerlaufEintrag[] = person.mails.map((mail) => ({ art: "nachricht" as const, mail, z: zerlegeMail(mail) }));
    for (const c of new Set(person.mails.map((m) => m.conversationId))) {
      const v = baueVerlauf(conversationThread(s, c, boxes), alle, zerlegeMail);
      for (const e of v) if (e.art === "zwischen" && alsKarte(e) && zwischenMitPerson(e.e.kopf, person.adressen)) out.push(e);
    }
    // Zwischenmails ohne sichere Zeit unmittelbar vor der Nachricht, in der sie zitiert sind
    const at = (e: VerlaufEintrag) => (e.art === "nachricht" ? e.mail.date : e.art === "zwischen" ? (eintragZeit(e) ? new Date(eintragZeit(e)!).toISOString() : (person.mails.find((m) => m.id === e.aus)?.date ?? "")) : "");
    return out.sort((a, b) => {
      const d = at(a).localeCompare(at(b));
      if (d) return d;
      return a.art === "zwischen" && b.art === "nachricht" ? -1 : a.art === "nachricht" && b.art === "zwischen" ? 1 : 0;
    });
  }, [s.mails, person, boxes.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = useMemo(() => eintraege.map((e, i) => eintragKey(e, i)), [eintraege]);
  const newest = person.letzte.id;
  const subjects = useMemo(() => betreffZeigen(eintraege), [eintraege]);
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [anfrage, setAnfrage] = useState<AntwortAnfrage | null>(null);
  const [preview, setPreview] = useState<{ m: MailMessage; a: Attachment } | null>(null);
  const [limit] = useState(PAGE * 2);
  const menu = useMenu();
  const scroller = useRef<HTMLDivElement>(null);
  const start = Math.max(0, eintraege.length - limit);
  // wie im Thread (KONZEPT 5.1): erste ungelesene oben mit Linie darüber, sonst ganz unten
  const [firstUnread] = useState(() => ersteUngelesene(eintraege));
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const line = firstUnread ? el.querySelector<HTMLElement>(".vl-unread-line") : null;
    el.scrollTop = line ? Math.max(0, line.offsetTop - 8) : el.scrollHeight;
  }, [person.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = useCallback((key: string) => setToggled((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  }), []);
  const reply = useCallback((art: Art, m: MailMessage) => setAnfrage({ art, base: m.id, nonce: Date.now() }), []);
  const k: KartenKontext = useMemo(
    () => ({
      s,
      own,
      ich: eigeneAdressen(s, []),
      conv: { id: person.letzte.conversationId, boxes },
      thread: person.mails,
      multiBox: boxes.length > 1,
      mobile: props.mobile,
      contextProjectId: null,
      onReply: reply,
      onJump: (key) => scroller.current?.querySelector(`[data-vl-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "center" }),
      eintragVon: eintragFinder(eintraege, person.mails),
      onPreview: (m, a) => setPreview({ m, a }),
      openMenu: (e, entries, label) => (e instanceof HTMLElement ? menu.openBelow(e, entries, label) : menu.openAt(e, entries, label)),
    }),
    [s, own, person, boxes, props.mobile, reply, eintraege, menu.openAt, menu.openBelow], // eslint-disable-line react-hooks/exhaustive-deps
  );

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
    if (e.art === "nachricht") {
      const chipTitle = titel(conversationThread(s, e.mail.conversationId, boxes)[0]?.subject ?? e.mail.subject) || t("common.noSubject");
      rows.push(
        <div key={key} data-vl-entry="" data-vl-key={key}>
          <NachrichtKarte
            k={{ ...k, conv: { id: e.mail.conversationId, boxes } }}
            m={e.mail}
            z={e.z}
            open={istOffen(key, newest, toggled)}
            newest={key === newest}
            showSubject={subjects.has(i)}
            focused={focusKey === key}
            flash={false}
            onToggle={() => toggle(key)}
            onFocus={() => setFocusKey(key)}
            threadChip={{ title: chipTitle, onOpen: () => props.onThread(e.mail.conversationId, e.mail.id) }}
          />
        </div>,
      );
    } else if (e.art === "zwischen") {
      rows.push(
        <div key={key} data-vl-entry="" data-vl-key={key}>
          <ZwischenKarte k={k} e={e} open={toggled.has(key)} showSubject={subjects.has(i)} focused={focusKey === key} onToggle={() => toggle(key)} onFocus={() => setFocusKey(key)} />
        </div>,
      );
    }
  }

  return (
    <div className={`vl-thread${props.mobile ? " is-m" : ""}`} data-verlauf-keys="">
      <header className="vl-head">
        {props.mobile && <DetailBack icon={<ArrowLeft size={18} />} onBack={props.onBack} />}
        <span className="vl-head-face" aria-hidden>
          <Avatar person={{ name: person.name }} size={32} title={false} />
        </span>
        <div className="vl-head-main">
          <h2 className="vl-head-title app-ellipsis">{person.name}</h2>
          <div className="vl-head-people app-ellipsis">{[person.firma, ...person.adressen].filter(Boolean).join(" · ")}</div>
        </div>
      </header>
      <div className="vl-scroll" ref={scroller}>
        <div className="vl-cards" role="feed" aria-label={person.name}>
          {rows}
        </div>
      </div>
      <Antwortfeld
        key={person.key}
        s={s}
        own={own}
        boxes={boxes}
        convId={null}
        thread={person.mails}
        contextProjectId={null}
        mobile={props.mobile}
        anfrage={anfrage}
        neuAn={[{ name: person.name, email: person.adressen[0]! }]}
        homeBox={props.homeBox}
        onSent={() => requestAnimationFrame(() => scroller.current && (scroller.current.scrollTop = scroller.current.scrollHeight))}
        onBig={props.onBig}
      />
      {preview && <PreviewDialog att={preview.a} onClose={() => setPreview(null)} />}
      {menu.element}
    </div>
  );
}
