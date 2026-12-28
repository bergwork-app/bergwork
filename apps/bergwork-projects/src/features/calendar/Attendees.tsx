// Teilnehmer eines Termins (Detail und Entwurf): Chips mit Antwortstatus, Auswahl aus Kollegen, Kontakten (auch ohne
// Mailadresse, z. B. „Auto“), freier Adresse oder neuem Kontakt. Logik in domain/attendees.ts.

import { useMemo, useRef, useState } from "react";
import { Check, CircleHelp, Clock3, Mail, Plus, Search, UserPlus, X } from "../../ui/icons";
import type { CalendarEvent, ID, State } from "../../domain/types";
import { addAddress, addContact, addPerson, attendeeCandidates, attendeeEntries, removeAttendee, setOptional, type AttendeeCandidate, type AttendeeEntry, type AttendeePatch } from "../../domain/attendees";
import { createContact } from "../../domain/contacts";
import { Avatar, IconBtn } from "../../ui/primitives";
import { useMenu } from "../../ui/menu";
import { usePopover } from "../tasks/pickers";
import { t as tr } from "../../i18n";

export type AttendeeFields = Pick<CalendarEvent, "attendeeIds" | "external" | "extraAttendees" | "optional" | "responses" | "ownerId">;

/** `apply`: Änderung in einem Schritt (neuer Kontakt + Teilnehmer = ein Rückgängig) */
export type ApplyAttendees = (label: string, fn: (d: State, current: AttendeeFields) => AttendeePatch) => void;

const responseLabel = (e: AttendeeEntry) =>
  e.kind === "extra" ? tr("termine.notInvited") : e.response === "accepted" ? tr("termine.accepted") : e.response === "tentative" ? tr("termine.tentative") : e.response === "declined" ? tr("termine.declined") : tr("termine.noResponse");

function StatusMark({ e }: { e: AttendeeEntry }) {
  if (e.kind === "extra") return null;
  if (e.response === "accepted") return <Check size={12} className="cal-att-status is-accepted" aria-hidden />;
  if (e.response === "declined") return <X size={12} className="cal-att-status is-declined" aria-hidden />;
  if (e.response === "tentative") return <CircleHelp size={12} className="cal-att-status is-tentative" aria-hidden />;
  return <Clock3 size={12} className="cal-att-status is-open" aria-hidden />;
}

export function AttendeeEditor({ s, ev, apply, locked, lockedHint, showStatus = true }: { s: State; ev: AttendeeFields; apply: ApplyAttendees; locked?: boolean; lockedHint?: string; showStatus?: boolean }) {
  const pop = usePopover();
  const menu = useMenu();
  const entries = attendeeEntries(s, ev);
  const counts = showStatus ? entries.filter((e) => e.kind !== "extra") : [];
  const accepted = counts.filter((e) => e.response === "accepted").length;
  const declined = counts.filter((e) => e.response === "declined").length;
  const open = counts.length - accepted - declined;
  const chipMenu = (el: HTMLElement, e: AttendeeEntry) =>
    menu.openBelow(
      el,
      [
        { label: e.email ? `${responseLabel(e)} · ${e.email}` : responseLabel(e), disabled: true },
        ...(locked
          ? []
          : [
              e.email ? { label: e.optional ? tr("termine.makeRequired") : tr("termine.makeOptional"), onSelect: () => apply(tr("calendar.attendeesChanged"), (_d, cur) => setOptional(cur, e.email!, !e.optional)) } : null,
              { label: tr("calendar.remove", { name: e.name }), icon: <X size={16} />, danger: true, onSelect: () => apply(tr("calendar.attendeeRemoved"), (d, cur) => removeAttendee(d, cur, e.key)) },
            ]),
      ],
      e.name,
    );
  return (
    <div className="cal-attendees">
      {entries.map((e) => (
        <span key={e.key} className={`cal-attendee${e.kind === "person" ? "" : " is-external"}${e.kind === "extra" ? " is-extra" : ""}${e.response === "declined" ? " is-declined" : ""}`} data-tip={`${e.name} · ${responseLabel(e)}${e.optional ? ` · ${tr("termine.optional")}` : ""}`}>
          <button type="button" className="cal-attendee-main" onClick={(x) => chipMenu(x.currentTarget, e)} aria-label={`${e.name}, ${responseLabel(e)}`}>
            <Avatar person={e.person ?? { name: e.name }} size={20} title={false} />
            <span className="app-ellipsis">{e.name}</span>
            {e.optional && <span className="app-muted cal-att-opt">{tr("termine.optional")}</span>}
            {showStatus && <StatusMark e={e} />}
          </button>
          {!locked && <IconBtn small label={tr("calendar.remove", { name: e.name })} icon={<X size={12} />} onClick={() => apply(tr("calendar.attendeeRemoved"), (d, cur) => removeAttendee(d, cur, e.key))} />}
        </span>
      ))}
      {!locked ? (
        <button type="button" className="cal-prop-btn is-inline" onClick={(x) => pop.open(x.currentTarget, "attendees", tr("calendar.attendees"), 320)}>
          <Plus size={13} /> {tr("termine.add")}
        </button>
      ) : (
        lockedHint && <span className="cal-hint app-muted">{lockedHint}</span>
      )}
      {counts.length > 0 && (
        <span className="cal-hint app-muted cal-att-summary">{tr("termine.summary", { accepted, declined, open })}</span>
      )}
      {pop.render(() => <AttendeePicker s={s} ev={ev} apply={apply} onDone={pop.close} />)}
      {menu.element}
    </div>
  );
}

function AttendeePicker({ s, ev, apply, onDone }: { s: State; ev: AttendeeFields; apply: ApplyAttendees; onDone: () => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useMemo(() => attendeeCandidates(s, ev, q), [s, ev, q]);
  const pick = (c: AttendeeCandidate) => {
    if (c.kind === "person") apply(tr("calendar.attendeesChanged"), (_d, cur) => addPerson(cur, c.person.id));
    else if (c.kind === "contact") apply(tr("calendar.attendeesChanged"), (d, cur) => addContact(d, cur, c.contact));
    else if (c.kind === "address") apply(tr("calendar.attendeeAdded"), (d, cur) => addAddress(d, cur, c.address));
    else
      apply(tr("termine.contactCreated"), (d, cur) => {
        // Unternehmenskontakt ohne Adresse: alle sehen ihn, er bekommt keine Einladung
        const id: ID = createContact(d, { name: c.name });
        return addContact(d, cur, d.contacts.find((x) => x.id === id)!);
      });
    setQ("");
    setIndex(0);
    // offen lassen und weiter tippen können (mehrere Teilnehmer nacheinander)
    requestAnimationFrame(() => input.current?.focus());
  };
  const head = (k: AttendeeCandidate["kind"], i: number) => (i === 0 || list[i - 1]!.kind !== k) && (k === "person" || k === "contact");
  return (
    <div className="tk-pick cal-att-pick">
      <label className="tk-pick-search">
        <Search size={14} />
        <input
          ref={input}
          autoFocus
          className="app-bare"
          placeholder={tr("termine.search")}
          aria-label={tr("termine.search")}
          value={q}
          onChange={(e) => (setQ(e.target.value), setIndex(0))}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(list.length - 1, i + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
            else if (e.key === "Enter" && list[index]) (e.preventDefault(), pick(list[index]!));
            else if (e.key === "Escape") onDone();
          }}
        />
      </label>
      <div className="tk-pick-list" role="listbox" aria-label={tr("calendar.attendees")}>
        {list.map((c, i) => (
          <div key={c.kind === "person" ? c.person.id : c.kind === "contact" ? c.contact.id : `${c.kind}:${i}`}>
            {head(c.kind, i) && <div className="tk-pick-head">{c.kind === "person" ? tr("termine.colleagues") : tr("termine.contacts")}</div>}
            <button type="button" role="option" aria-selected={i === index} className={`tk-pick-row${i === index ? " is-on" : ""}`} onMouseEnter={() => setIndex(i)} onClick={() => pick(c)}>
              {c.kind === "person" && <Avatar person={c.person} size={22} title={false} />}
              {c.kind === "contact" && <Avatar person={{ name: c.contact.name }} size={22} title={false} />}
              {c.kind === "address" && <Mail size={16} />}
              {c.kind === "newContact" && <UserPlus size={16} />}
              <span className="tk-pick-text">
                <span className="app-ellipsis">
                  {c.kind === "person" ? c.person.name : c.kind === "contact" ? c.contact.name : c.kind === "address" ? tr("termine.inviteAddress", { email: c.address.email }) : tr("termine.newContact", { name: c.name })}
                </span>
                <span className="app-muted app-ellipsis">
                  {c.kind === "person" ? c.person.email : c.kind === "contact" ? c.contact.emails[0] ?? tr("termine.noAddress") : c.kind === "newContact" ? tr("termine.noAddress") : tr("termine.invitationSent")}
                </span>
              </span>
            </button>
          </div>
        ))}
        {!list.length && <div className="tk-pick-empty">{tr("termine.nothingFound")}</div>}
      </div>
    </div>
  );
}
