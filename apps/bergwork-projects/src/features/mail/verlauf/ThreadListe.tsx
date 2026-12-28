import { beginMailDragOut, nativeDragOut } from "../dragOut";
// Linke Spalte des Verlaufs (KONZEPT 3): eine Zeile je Thread – Erledigt-Kreis, Gegenüber (ein oder zwei Kreise),
// Namen, Zeit, Titel ohne AW:/WG:, Büroklammer und Anzahl, Anfang des eigenen Texts der letzten Nachricht („Du: “,
// „Entwurf: “), Marken (Projekt, „von Tobias“, Postfach, Kennzeichnung). Ziehen und Rechtsklick wie in der klassischen Liste.

import { memo } from "react";
import type { ID, State } from "../../../domain/types";
import type { Conversation } from "../../../domain/mail-actions";
import { zerlegeMail } from "../../../domain/mail-zerleger";
import { fmtRelative } from "../../../domain/dates";
import { Avatar, Checkbox, ProjectTag } from "../../../ui/primitives";
import { Check, Flag, Paperclip, Users } from "../../../ui/icons";
import { SwipeRow } from "@bergwork/schliff/touch/SwipeRow";
import { Windowed } from "../../../ui/windowed";
import { beginNative, endNative } from "../../../ui/dnd";
import { CONVERSATION_MIME } from "../drag";
import { convState, settledRowTip, toggleDone } from "../actions";
import { projectTitle } from "../../../domain/selectors";
import { t } from "../../../i18n";
import { useNoticeRefs } from "../../../shell/noticeBadge";
import { NoticeDot } from "../../../shell/NoticeFlag";
import { flaggedIds } from "../../../domain/notice-flags";
import "../../../i18n/verlauf";
import { nameOf, type ThreadZeile } from "./logic";
import { MailZeichen } from "../zeichen";
import type { HandyListe } from "./VerlaufMail";
import "../../../i18n/mobil";

export interface ListeProps {
  s: State;
  rows: ThreadZeile[];
  boxes: ID[];
  selected: ID | null;
  projectId: ID | null;
  mobile: boolean;
  doneUi: boolean;
  noReply: boolean;
  /** Handy: Wischen und Mehrfachauswahl wie klassisch (MailView) */
  handy?: HandyListe | null;
  onOpen: (row: ThreadZeile) => void;
  onMenu: (e: React.MouseEvent, row: ThreadZeile) => void;
}

export function ThreadListe(props: ListeProps) {
  return <Windowed count={props.rows.length} estimate={props.mobile ? 92 : 76} render={(i) => <Zeile key={props.rows[i]!.id} {...props} row={props.rows[i]!} />} />;
}

const Zeile = memo(function Zeile(props: ListeProps & { row: ThreadZeile }) {
  const { s, row } = props;
  const conv: Conversation = row.conv;
  const ref = { id: row.id, boxes: props.boxes };
  const st = convState(s, ref);
  const p = !props.projectId && conv.projectId ? s.projects.find((x) => x.id === conv.projectId) : undefined;
  const sharedBy = st.sharedBy.length ? s.people.find((x) => x.id === st.sharedBy[0]) : undefined;
  const multiBox = props.boxes.length > 1;
  const box = multiBox ? s.mailboxes.find((b) => b.id === row.letzte.mailboxId && b.kind === "shared") : undefined;
  const faces = row.gegenueber.slice(0, 2);
  const names = row.gegenueber.slice(0, 2).map(nameOf).join(", ");
  const more = row.gegenueber.length - 2;
  const draftFirst = !!row.entwurf && (!row.letzte || row.entwurf.date >= row.letzte.date);
  const snippetOf = draftFirst ? row.entwurf! : row.letzte;
  const snippet = (zerlegeMail(snippetOf).eigen.text || snippetOf.body).replace(/\s+/g, " ").trim();
  const handy = props.mobile ? props.handy : null;
  const picked = !!handy?.picked.includes(row.id);
  const selected = props.selected === row.id || picked;
  // ! an der Zeile, zu der eine offene Benachrichtigung führt (#262); bündig vor der Zeit, Haken beim Überfahren (#285)
  const notice = flaggedIds(useNoticeRefs(), "mail").has(row.id);
  const faceList = (
    <span className={`vl-faces${faces.length > 1 ? " is-two" : ""}`} aria-hidden>
      {faces.length ? faces.map((a) => <Avatar key={a.email} person={{ name: nameOf(a) }} size={faces.length > 1 ? (props.mobile ? 24 : 20) : props.mobile ? 40 : 32} title={false} />) : <Avatar person={{ name: row.titel || "?" }} size={props.mobile ? 40 : 32} title={false} />}
    </span>
  );
  // nicht abgehakt, zählt aber nicht: gestrichelter Haken mit Grund (nur am Rechner, wie klassisch)
  const settled = props.mobile ? null : settledRowTip(s, conv, st, { doneUi: props.doneUi, noReply: props.noReply });
  const zeile = (
    <div
      data-conv={row.id}
      data-clip-kind="mail"
      data-clip-id={row.id}
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      className={`vl-row${row.ungelesen ? " is-unread" : ""}${selected ? " is-selected" : ""}${props.mobile ? " is-m" : ""}${st.done ? " is-done" : ""}`}
      draggable={!props.mobile && !nativeDragOut()}
      {...(handy?.longPress ?? {})}
      onPointerDown={(e) => {
        // Handy: langes Drücken wählt aus (wie klassisch); Rechner: Ziehen nach außen
        if (handy) handy.longPress.onPointerDown(e);
        else if (!props.mobile) beginMailDragOut(e, s, conv.mails.filter(m => !m.isDraft), {kind:"mail",items:[{kind:"mail",id:row.id,title:row.titel,mailId:row.letzte.id}]});
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData(CONVERSATION_MIME, row.id);
        e.dataTransfer.setData("text/plain", row.titel);
        e.dataTransfer.effectAllowed = "all";
        beginNative(e, { kind: "mail", items: [{ kind: "mail" as const, id: row.id, title: row.titel, mailId: row.letzte.id }] });
      }}
      onDragEnd={() => endNative()}
      onClick={() => (handy?.selecting ? handy.togglePick(row.id) : props.onOpen(row))}
      onContextMenu={(e) => props.onMenu(e, row)}
    >
      {props.doneUi && !props.mobile && (
        <span className={`vl-row-check${settled ? " is-settled" : ""}`} onClick={(e) => e.stopPropagation()}>
          {st.hasIncoming ? <Checkbox round checked={st.done} label={st.done ? t("mail.openAgain") : t("mail.checkOffAsDone")} tip={settled ?? undefined} onChange={() => toggleDone(s, ref)} /> : <span className="ml-row-check-ph" />}
        </span>
      )}
      {handy ? (
        // Handy: Kreis wählt aus wie in der klassischen Zeile (Mehrfachauswahl)
        <button
          type="button"
          className={`ml-row-face vl-row-face${picked ? " is-on" : ""}`}
          aria-label={t("mobil.selectMail")}
          aria-pressed={picked}
          onClick={(e) => {
            e.stopPropagation();
            handy.togglePick(row.id);
          }}
        >
          {picked ? <Check size={20} strokeWidth={3} /> : faceList}
        </button>
      ) : (
        faceList
      )}
      <div className="vl-row-main">
        <div className="vl-row-line">
          {row.ungelesen && <span className="vl-unread-dot" aria-label={t("verlauf.unread")} />}
          <span className="vl-row-who app-ellipsis">{names || (row.entwurf ? row.entwurf.to.map(nameOf).join(", ") : "—") || t("mail.noRecipient")}</span>
          {more > 0 && <span className="vl-row-more app-num">{t("verlauf.more", { count: more })}</span>}
          {notice && <NoticeDot kind="mail" id={row.id} className="vl-row-notice" />}
          <span className="vl-row-time app-num">{fmtRelative(draftFirst ? row.entwurf!.date : row.letzte.date)}</span>
        </div>
        <div className="vl-row-line">
          <span className="vl-row-title app-ellipsis">{row.titel || t("common.noSubject")}</span>
          <span className="vl-row-icons">
            <MailZeichen id={row.letzte.id} mails={conv.mails} />
            {conv.flagged && <Flag size={13} fill="currentColor" className="ml-flag" aria-label={t("mail.flagged")} />}
            {row.anhang && <Paperclip size={13} aria-label={t("mail.attachment")} />}
            {row.anzahl > 1 && <span className="vl-row-n app-num">{row.anzahl}</span>}
          </span>
        </div>
        <div className="vl-row-line">
          <span className="vl-row-snippet app-ellipsis">
            {draftFirst ? <span className="vl-draft-prefix">{t("verlauf.draftPrefix")}</span> : row.meine ? <span className="vl-you-prefix">{t("verlauf.youPrefix")}</span> : null}
            {snippet || "—"}
          </span>
          {box && <span className="app-tag is-quiet vl-chip">{box.address.split("@")[0]}@</span>}
          {sharedBy && (
            <span className="app-tag is-quiet vl-chip" data-tip={t("share.sharedBy", { name: sharedBy.name })}>
              <Users size={11} />
              {t("share.from", { name: sharedBy.name.split(" ")[0] ?? "" })}
            </span>
          )}
          {p && (
            <span className="vl-row-project">
              <ProjectTag project={p} tip={projectTitle(p, s)} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
  // Handy: wischen wie in der klassischen Liste (erledigt bzw. archivieren, Projekt); bei Mehrfachauswahl nicht
  return handy ? (
    <SwipeRow disabled={handy.selecting} {...handy.wischen(conv)}>
      {zeile}
    </SwipeRow>
  ) : (
    zeile
  );
});
