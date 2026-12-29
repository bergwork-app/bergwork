// Darstellung „Verlauf“ der Mail-Ansicht (KONZEPT 1–2, 7–8, 11): Werkzeugleiste wie in der klassischen Darstellung
// (Ordner als Auswahlmenü statt Spalte, Filter, Suche, „…“, Neu), links die Threads bzw. Personen, rechts der Verlauf.
// Auswahl, Ordner, Filter, Suche, Tastatur der Liste und alle Befehle kommen aus MailView (dieselben Aktionen auf
// dieselben Nachrichten) – hier ist nur die Anordnung anders. Der Hop-Stapel gilt je Fenster.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { overlayOpen } from "../../../ui/keys";
import type { ID, MailFolder, State } from "../../../domain/types";
import type { Conversation, DraftInput } from "../../../domain/mail-actions";
import { conversationThread } from "../../../domain/mail-actions";
import { Divider, Pane, Panes, usePaneSize } from "../../../ui/panes";
import { Empty, Segments } from "../../../ui/primitives";
import { useViewPref } from "../../../ui/ansicht";
import { Copy, Inbox, MessagesSquare } from "../../../ui/icons";
import { copySelection } from "../../../ui/textCopy";
import type { MenuEntry } from "../../../ui/menu";
import { t } from "../../../i18n";
import "../../../i18n/verlauf";
import { eigeneAdressen, nachLetzter, nameOf, personenIndex, personenListe, personKeyOf, threadZeile, titel, type Art, type Ordnung, type ThreadZeile } from "./logic";
import type { SwipeAction } from "@bergwork/schliff/touch/SwipeRow";
import type { useLongPress } from "@bergwork/schliff/touch/longPress";
import { ThreadListe } from "./ThreadListe";
import { AeltereLaden } from "../aeltere";
import { useListJump } from "../../../ui/scrollJump";
import { Thread } from "./Thread";
import { PersonenListe, PersonVerlauf } from "./Personen";
import { useWidth } from "../useWidth";
import "./verlauf.css";

/** Kontextmenü der Verlaufszeile: Betreff und Absender als Text in die Ablage (#304, Text der Zeile bleibt kopierbar) */
const copyRow = (row: ThreadZeile): MenuEntry => ({
  label: t("verlauf.copySubjectSender"),
  icon: <Copy size={16} />,
  onSelect: () => copySelection({ text: [row.titel, row.gegenueber.map(nameOf).join(", ")].filter(Boolean).join(" – "), html: "" }),
});

/** Handy-Liste: Wischen, Mehrfachauswahl (langes Drücken) und deren Leiste, Projekt-Blatt – aus MailView, dieselben wie klassisch (#412) */
export interface HandyListe {
  wischen: (c: Conversation) => { start?: SwipeAction; end?: SwipeAction };
  selecting: boolean;
  picked: ID[];
  togglePick: (id: ID) => void;
  longPress: ReturnType<typeof useLongPress>;
  auswahlLeiste: ReactNode;
  zuordnenBlatt: ReactNode;
}

export interface VerlaufCtx {
  s: State;
  scope: "personal" | "company";
  projectId: ID | null;
  boxes: ID[];
  homeBox: ID;
  mobile: boolean;
  folder: ID;
  inTrash: boolean;
  /** Threads mit mindestens einer Nachricht in der Auswahl (Ordner, Filter, Suche – wie die klassische Liste) */
  conversations: Conversation[];
  /** Sortierung nach Datum (dann nach der neuesten Nachricht des ganzen Threads) */
  byDate: boolean;
  query: string;
  selectedConv: ID | null;
  /** Schlüssel der Leseansicht (../kennung.ts `sitzVon`) */
  sitz: ID | null;
  /** Thread öffnen (Handy: eigener Verlaufseintrag) */
  open: (id: ID) => void;
  /** Auswahl ohne Verlaufseintrag (Hop, Zurück) */
  select: (id: ID | null) => void;
  rowMenu: (id: ID) => MenuEntry[];
  openMenu: (e: React.MouseEvent, entries: () => MenuEntry[], label: string) => void;
  /** Liste an MailView anbinden (Tastatur, Scrollstand, Ablegen) */
  bindList: (el: HTMLDivElement | null) => void;
  toolbar: ReactNode;
  /** Composer der klassischen Darstellung (Neu, Großes Fenster) */
  compose: ReactNode | null;
  openCompose: (input: DraftInput) => void;
  replyReq: { mode: Art; nonce: number } | null;
  folders: MailFolder[];
  onLeave: (id: ID) => void;
  forwardAsAttachment: (id: ID) => void;
  doneUi: boolean;
  /** „Ältere Mails laden“ am Ende der Liste (MailView entscheidet, ../aeltere.tsx `zeigtAeltere`) */
  aeltere: boolean;
  /** Handy: „Neu“ über der Liste (MailView, derselbe Knopf wie klassisch) */
  neuKnopf: ReactNode;
  handy: HandyListe | null;
  /** Suche in älteren Mails in Microsoft 365 unter den Treffern (MailView, dieselbe wie klassisch) */
  aeltereSuche: ReactNode;
  /** Leere Liste (noch nicht gelesen, wird geladen, Posteingang leer, keine Treffer) – MailView, dieselbe wie klassisch */
  leer: ReactNode;
  /** Ordner „Ohne Antwort“: kein gestrichelter Haken (wie klassisch) */
  noReply: boolean;
  menuElement: ReactNode;
}

type Hop = { art: "thread"; convId: ID; title: string } | { art: "person"; key: string; title: string };

export default function VerlaufMail(ctx: VerlaufCtx) {
  const { s, boxes, mobile } = ctx;
  const own = useMemo(() => eigeneAdressen(s, boxes), [s.people, s.mailboxes, boxes]); // eslint-disable-line react-hooks/exhaustive-deps
  // Personen nur auf persönlicher Ebene und beim Unternehmen (KONZEPT 1)
  const peopleOk = !ctx.projectId;
  const [ordnungPick, setOrdnung] = useViewPref<Ordnung>("mail:thread:order", "threads");
  const ordnung: Ordnung = peopleOk ? ordnungPick : "threads";
  const [personKey, setPersonKey] = useState<string | null>(null);
  // fester Knoten für den rechten Teil (Verlauf mit Antwortfeld, Personen, Composer) – wie die klassische Darstellung
  // (Spur P, #238): beim Wechsel über 760 px hängt nichts neu ein, ein angefangener Entwurf bleibt
  const [rightHost] = useState(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.className = "vl-right-host";
    return el;
  });
  const [stack, setStack] = useState<Hop[]>([]);
  const [focus, setFocus] = useState<{ conv: ID; mail?: ID } | null>(null);
  const [listW, setListW, resetListW] = usePaneSize("mail-verlauf-list", 340, 260, 520);
  // schmale Fenster (unter ca. 1100 px): Liste schmaler, mindestens 260 px (KONZEPT 2)
  const [viewRef, viewW] = useWidth<HTMLDivElement>();
  const listWidth = Math.max(260, Math.min(listW, Math.round(viewW * 0.32)));

  const rows: ThreadZeile[] = useMemo(() => {
    const list = ctx.conversations.map((c) => threadZeile(s, c, boxes, own, ctx.inTrash));
    return ctx.byDate ? nachLetzter(list) : list;
  }, [ctx.conversations, s, boxes, own, ctx.inTrash, ctx.byDate]);

  const index = useMemo(() => (ordnung === "people" ? personenIndex(s, boxes) : null), [ordnung, s, boxes]);
  const people = useMemo(() => (index ? personenListe(index, ctx.query) : []), [index, ctx.query]);
  const person = personKey && index ? index.get(personKey) : undefined;

  const titleOf = useCallback((id: ID) => titel(conversationThread(s, id, boxes)[0]?.subject ?? "") || t("common.noSubject"), [s, boxes]);

  /** Hop in einen anderen Thread: aktueller Ort auf den Stapel, Ziel-Nachricht hervorheben */
  const hop = (convId: ID, mailId?: ID) => {
    const here: Hop | null = ordnung === "people" && person ? { art: "person", key: person.key, title: person.name } : ctx.selectedConv ? { art: "thread", convId: ctx.selectedConv, title: titleOf(ctx.selectedConv) } : null;
    if (here) setStack((st) => [...st, here]);
    setFocus({ conv: convId, mail: mailId });
    if (ordnung === "people") setOrdnung("threads");
    ctx.select(convId);
  };
  const back = () => {
    const top = stack.at(-1);
    if (!top) return;
    setStack((st) => st.slice(0, -1));
    if (top.art === "person") {
      setOrdnung("people");
      setPersonKey(top.key);
      setFocus(null);
    } else {
      setFocus({ conv: top.convId });
      ctx.select(top.convId);
    }
  };
  const openRow = (row: ThreadZeile) => {
    setStack([]);
    setFocus(null);
    ctx.open(row.id);
  };
  const showPerson = (email: string) => {
    const key = personKeyOf(s, boxes, email);
    if (!key) return;
    if (ctx.selectedConv) setStack((st) => [...st, { art: "thread", convId: ctx.selectedConv!, title: titleOf(ctx.selectedConv!) }]);
    setOrdnung("people");
    setPersonKey(key);
  };

  // Personen: ↑/↓ bzw. J/K wechseln die Person (die Liste der Unterhaltungen bleibt unberührt)
  useEffect(() => {
    if (ordnung !== "people") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || t.closest("input, textarea, select, [contenteditable='true'], [data-verlauf-keys]") || overlayOpen()) return;
      if (!["ArrowDown", "ArrowUp", "j", "k"].includes(e.key)) return;
      const i = people.findIndex((p) => p.key === personKey);
      const next = people[Math.max(0, Math.min(people.length - 1, i < 0 ? 0 : i + (e.key === "ArrowDown" || e.key === "j" ? 1 : -1)))];
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      setPersonKey(next.key);
      requestAnimationFrame(() => document.querySelector(`[data-person="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: "nearest" }));
    };
    // vor der Tastatur der Liste (MailView, Fenster): Pfeile gehören in der Personen-Ansicht hierher
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ordnung, people, personKey]);

  const top = stack.at(-1);
  const backProp = top ? { title: top.title, onBack: back } : undefined;

  // „Nach oben“ wie in der klassischen Liste (beide Ordnungen, #412)
  const toTop = useListJump({ keys: false });
  const segment = peopleOk && (
    <div className="vl-list-head">
      <Segments
        label={t("verlauf.view")}
        value={ordnung}
        options={[
          { value: "threads", label: t("verlauf.conversations") },
          { value: "people", label: t("verlauf.people") },
        ]}
        onChange={(v) => setOrdnung(v)}
      />
    </div>
  );

  const list = (
    <div
      className="vl-list"
      ref={(el) => {
        if (ordnung === "threads") ctx.bindList(el);
        toTop.ref(el);
      }}
      role="listbox" aria-label={ordnung === "people" ? t("verlauf.people") : t("verlauf.conversations")}>
      {ordnung === "people" ? (
        people.length ? <PersonenListe people={people} selected={personKey} mobile={mobile} onOpen={(p) => setPersonKey(p.key)} /> : <Empty laden={ctx.scope === "company" ? "sharedMailbox" : "mail"} icon={<Inbox size={22} />}>{ctx.query ? t("common.noResults") : t("mail.noMessages")}</Empty>
      ) : rows.length ? (
        <ThreadListe s={s} rows={rows} boxes={boxes} selected={ctx.selectedConv} projectId={ctx.projectId} mobile={mobile} doneUi={ctx.doneUi} noReply={ctx.noReply} handy={ctx.handy} onOpen={openRow} onMenu={(e, row) => ctx.openMenu(e, () => [copyRow(row), "divider", ...ctx.rowMenu(row.id)], t("mail.conversation2"))} />
      ) : (
        (ctx.leer ?? <Empty laden={ctx.scope === "company" ? "sharedMailbox" : "mail"} icon={<Inbox size={22} />}>{ctx.query ? t("common.noResults") : t("mail.noMessages")}</Empty>)
      )}
      {ordnung === "threads" && ctx.aeltereSuche}
      {ordnung === "threads" && ctx.aeltere && <AeltereLaden key={`${ctx.projectId}|${ctx.folder}`} folder={ctx.folder} projectId={ctx.projectId} />}
      {toTop.button}
    </div>
  );

  const right: ReactNode = ctx.compose ? (
    ctx.compose
  ) : ordnung === "people" ? (
    person ? (
      <PersonVerlauf key={person.key} s={s} person={person} boxes={boxes} own={own} homeBox={ctx.homeBox} mobile={mobile} onBack={() => setPersonKey(null)} onThread={(c, m) => hop(c, m)} onBig={ctx.openCompose} />
    ) : null
  ) : ctx.selectedConv ? (
    <Thread
      key={ctx.sitz}
      s={s}
      convId={ctx.selectedConv}
      boxes={boxes}
      own={own}
      homeBox={ctx.homeBox}
      contextProjectId={ctx.projectId}
      mobile={mobile}
      inTrash={ctx.inTrash}
      folders={ctx.folders}
      replyRequest={ctx.replyReq}
      onBack={() => ctx.select(null)}
      onLeave={() => ctx.onLeave(ctx.selectedConv!)}
      onForwardAttachment={() => ctx.forwardAsAttachment(ctx.selectedConv!)}
      onHop={hop}
      back={backProp}
      onPerson={peopleOk ? showPerson : undefined}
      onBig={ctx.openCompose}
      focusMail={focus?.conv === ctx.selectedConv ? focus.mail : undefined}
    />
  ) : null;

  // Inhalt an fester Stelle im Baum (Portal), die Anordnung (Handy, nebeneinander) gibt nur den Platz vor
  const rightNode = right && rightHost ? createPortal(right, rightHost, "vl-right") : null;
  const slot = right ? <HostSlot host={rightHost} /> : null;

  if (mobile)
    return (
      <div className="ml-view is-mobile vl-view">
        {right ? (
          <div className="ml-mobile-pane vl-mpane">{slot}</div>
        ) : (
          <>
            {ctx.toolbar}
            {segment}
            {list}
            {ctx.neuKnopf}
            {ctx.handy?.auswahlLeiste}
          </>
        )}
        {ctx.handy?.zuordnenBlatt}
        {ctx.menuElement}
        {rightNode}
      </div>
    );

  return (
    <div className="ml-view vl-view" ref={viewRef}>
      {ctx.toolbar}
      <Panes>
        <Pane width={listWidth} label={ordnung === "people" ? t("verlauf.people") : t("verlauf.conversations")} className="vl-list-pane">
          {segment}
          {list}
        </Pane>
        <Divider label={t("common.listWidth")} value={listWidth} min={260} max={520} onChange={setListW} onReset={resetListW} />
        <Pane label={t("verlauf.thread")} className="vl-right">
          {slot ?? (
            <div className="vl-none" aria-label={t("verlauf.noThread")}>
              <MessagesSquare size={28} aria-hidden />
            </div>
          )}
        </Pane>
      </Panes>
      {ctx.menuElement}
      {rightNode}
    </div>
  );
}

/** Platzhalter, in den der feste Knoten eingehängt wird; beide Hüllen ohne eigene Box (`display: contents`) */
function HostSlot({ host }: { host: HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    el.appendChild(host);
    return () => {
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  return <div ref={ref} className="vl-right-slot" />;
}
