// Zuständige und Bucket als kleine Chips in der gemeinsamen Projektwahl (Rückmeldung 24.11.2026: beim Anlegen einer
// Aufgabe aus einer Mail auch Zuständige und Bucket wählen). Logik in domain/task-pick.ts. Eine Zeile, keine Erklärtexte; Tastatur: Tab wandert, Tippen auf einem Chip
// sucht, ↑/↓ wählt, Enter auf dem Chip legt an. Nachgeladen mit der Projektwahl.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { ID, Person, State } from "../../domain/types";
import { assignablePeople, bucketChoices, outsideTeam, shownBucket, toggleAssignee, type BucketChoice } from "../../domain/task-pick";
import { foldMatches, foldTerms } from "../../domain/fold";
import { Check, ChevronDown, Search, TriangleAlert, Users } from "../../ui/icons";
import { Avatar } from "../../ui/primitives";
import { statusIconEl } from "../../ui/statusIcons";
import { t } from "../../i18n";
import "../../i18n/aufgabe-anlegen";
import { MailMark } from "../../ui/mailMark";
import "./taskPick.css";

export interface TaskPickValue {
  assignees: ID[];
  /** Vorgabe noch nicht angefasst (die erste Wahl ersetzt sie) */
  touched: boolean;
  /** von Hand gewählter Bucket (Namensschlüssel); null = Startstatus */
  bucket: string | null;
}

export const initialTaskPick = (s: State, assignees?: ID[]): TaskPickValue => ({ assignees: assignees ?? [s.me], touched: false, bucket: null });

type Open = { which: "people" | "bucket"; q: string } | null;

const personLabel = (s: State, p: Person) => (p.id === s.me ? t("tp.me") : p.name);

/** Tippen auf einem geschlossenen Chip öffnet seine Suche mit dem Zeichen */
const printable = (e: ReactKeyboardEvent) => e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;

export function TaskPickFields(props: { s: State; projectId: ID | null; value: TaskPickValue; onChange: (v: TaskPickValue) => void; onSubmit: () => void; lead?: ReactNode }) {
  const { s, projectId, value, onChange } = props;
  const [open, setOpen] = useState<Open>(null);
  const people = useMemo(() => assignablePeople(s), [s.people, s.me, s.graph?.personen, s.graph?.teamRolesAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const choices = useMemo(() => (projectId ? bucketChoices(s, projectId) : null), [s.buckets, s.projects, s.templates, projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const bucket = choices ? shownBucket(choices, value.bucket) : undefined;
  const peopleChip = useRef<HTMLButtonElement>(null);
  const bucketChip = useRef<HTMLButtonElement>(null);

  const chosen = value.assignees.map((id) => s.people.find((p) => p.id === id)).filter((p): p is Person => !!p);
  const outside = chosen.filter((p) => outsideTeam(s, p.id));
  const others = chosen.filter((p) => p.id !== s.me);
  const mail = others.length ? t("tasks.assignMailTip", { name: others.map((p) => p.name).join(", ") }) : undefined;
  const close = (focus?: "people" | "bucket") => {
    setOpen(null);
    if (focus) (focus === "people" ? peopleChip : bucketChip).current?.focus();
  };

  const chipKeys = (which: "people" | "bucket") => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      props.onSubmit();
    } else if (e.key === "ArrowDown" || e.key === " ") {
      e.preventDefault();
      setOpen({ which, q: "" });
    } else if (printable(e)) {
      e.preventDefault();
      setOpen({ which, q: e.key });
    }
  };

  const peopleText = !chosen.length ? t("tp.nobody") : chosen.length === 1 ? personLabel(s, chosen[0]!) : t("tp.more", { name: personLabel(s, chosen[0]!), count: chosen.length - 1 });
  const blocked = !!choices?.blocked;

  return (
    <div className="tp-row">
      {props.lead}
      <span className="tp-field">
        <button
          ref={peopleChip}
          type="button"
          className={`tp-chip${open?.which === "people" ? " is-open" : ""}`}
          aria-haspopup="listbox"
          aria-expanded={open?.which === "people"}
          aria-label={`${t("tp.assignees")}: ${peopleText}`}
          aria-description={mail}
          // Außenwirkung (domain/aussen.ts): Planner mailt den gewählten Kollegen – hier angekündigt (Mail-Zeichen ohne Hover, #362)
          data-tip={outside.length ? t("tp.outside", { names: outside.map((p) => p.name).join(", ") }) : (mail ?? t("tp.assignees"))}
          data-tp="people"
          // offen: Klick schließt (Fokus bleibt, sonst schlösse das Verlassen der Suche und der Klick öffnete neu)
          onMouseDown={(e) => open?.which === "people" && e.preventDefault()}
          onClick={() => (open?.which === "people" ? close() : setOpen({ which: "people", q: "" }))}
          onKeyDown={chipKeys("people")}
        >
          {chosen.length ? (
            <span className="tp-avatars">
              {chosen.slice(0, 3).map((p) => (
                <Avatar key={p.id} person={p} size={18} title={false} />
              ))}
            </span>
          ) : (
            <Users size={14} />
          )}
          <span className="app-ellipsis">{peopleText}</span>
          {mail && <MailMark />}
          {outside.length > 0 && <TriangleAlert size={13} className="tp-warn" aria-hidden />}
          <ChevronDown size={13} className="tp-caret" aria-hidden />
        </button>
        {open?.which === "people" && (
          <PickList
            label={t("tp.assignees")}
            placeholder={t("tasks.searchPeople")}
            empty={t("tasks.nobodyFound")}
            q={open.q}
            onQuery={(q) => setOpen({ which: "people", q })}
            onClose={(focus) => close(focus ? "people" : undefined)}
            items={[
              ...people.map((p) => ({
                id: p.id,
                text: p.id === s.me ? t("common.me", { name: p.name }) : p.name,
                hay: [p.name, p.email, p.title],
                icon: <Avatar person={p} size={20} title={false} />,
                on: value.assignees.includes(p.id),
                warn: outsideTeam(s, p.id) ? t("tp.outside", { names: p.name }) : undefined,
                mail: p.id !== s.me ? t("tasks.assignMailTip", { name: p.name }) : undefined,
              })),
              { id: "", text: t("tp.nobody"), hay: [t("tp.nobody")], icon: <Users size={15} />, on: !value.assignees.length },
            ]}
            // Klick/Leertaste: mehrere wie in Planner (bleibt offen); Enter: wählen und weiter
            onPick={(id, keep) => {
              onChange({ ...value, touched: true, assignees: id ? toggleAssignee(value.assignees, value.touched, id) : [] });
              if (!keep || !id) close("people");
            }}
          />
        )}
      </span>
      <span className="tp-field">
        <button
          ref={bucketChip}
          type="button"
          className={`tp-chip${open?.which === "bucket" ? " is-open" : ""}`}
          aria-haspopup="listbox"
          aria-expanded={open?.which === "bucket"}
          aria-label={`${t("tp.bucket")}: ${bucket?.name ?? "–"}`}
          data-tip={blocked ? t("tp.noBucket") : t("tp.bucket")}
          data-tp="bucket"
          disabled={!bucket}
          onMouseDown={(e) => open?.which === "bucket" && e.preventDefault()}
          onClick={() => (open?.which === "bucket" ? close() : setOpen({ which: "bucket", q: "" }))}
          onKeyDown={chipKeys("bucket")}
        >
          {bucket ? statusIconEl(bucket, 14) : null}
          <span className="app-ellipsis">{bucket?.name ?? "–"}</span>
          <ChevronDown size={13} className="tp-caret" aria-hidden />
        </button>
        {open?.which === "bucket" && choices && (
          <PickList
            label={t("tp.bucket")}
            placeholder={t("tp.searchBucket")}
            empty={t("tp.noneFound")}
            q={open.q}
            onQuery={(q) => setOpen({ which: "bucket", q })}
            onClose={(focus) => close(focus ? "bucket" : undefined)}
            items={choices.list.map((b: BucketChoice) => ({ id: b.key, text: b.name, hay: [b.name], icon: statusIconEl(b, 14), on: b.key === bucket?.key }))}
            onPick={(key) => {
              onChange({ ...value, bucket: key });
              close("bucket");
            }}
          />
        )}
      </span>
      <button type="button" className="app-btn is-primary tp-create" disabled={!projectId} onClick={props.onSubmit}>
        {t("tp.create")}
      </button>
    </div>
  );
}

interface PickItem {
  id: string;
  text: string;
  hay: (string | undefined)[];
  icon: ReactNode;
  on: boolean;
  warn?: string;
  /** Planner schickt der Person eine Mail (Kollege, nicht ich): Mail-Zeichen ohne Hover, Satz für Screenreader (#362) */
  mail?: string;
}

/** Kleine Auswahl mit Tippsuche unter einem Chip; ↑/↓, Enter wählt, Esc schließt (nur die Auswahl) */
function PickList(props: { label: string; placeholder: string; empty: string; q: string; onQuery: (q: string) => void; items: PickItem[]; onPick: (id: string, keep: boolean) => void; onClose: (focusChip: boolean) => void }) {
  const terms = foldTerms(props.q);
  const hits = terms.length ? props.items.filter((x) => foldMatches(terms, ...x.hay)) : props.items;
  const [cursor, setCursor] = useState(0);
  useEffect(() => setCursor(Math.max(0, props.q ? 0 : hits.findIndex((x) => x.on))), [props.q]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = Math.min(cursor, hits.length - 1);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    box.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  return (
    <div
      className="tp-pop"
      ref={box}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.onClose(false);
      }}
    >
      <label className="tp-search">
        <Search size={14} />
        <input
          ref={input}
          className="app-bare"
          value={props.q}
          placeholder={props.placeholder}
          aria-label={props.placeholder}
          aria-controls="tp-list"
          aria-activedescendant={at >= 0 ? `tp-opt-${at}` : undefined}
          onChange={(e) => props.onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(0, Math.min(hits.length - 1, c + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              const x = hits[at];
              if (x) props.onPick(x.id, false);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.nativeEvent.stopImmediatePropagation();
              e.stopPropagation();
              props.onClose(true);
            }
          }}
        />
      </label>
      <div className="tp-list" id="tp-list" role="listbox" aria-label={props.label}>
        {hits.map((x, i) => (
          <button
            key={x.id || "none"}
            id={`tp-opt-${i}`}
            data-i={i}
            type="button"
            role="option"
            aria-selected={x.on}
            tabIndex={-1}
            className={`tp-opt${i === at ? " is-cursor" : ""}${x.on ? " is-on" : ""}`}
            onMouseMove={() => setCursor(i)}
            // Fokus bleibt im Suchfeld (sonst schlösse das Verlassen die Auswahl)
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onPick(x.id, true)}
            aria-description={x.mail}
          >
            <span className="tp-opt-icon">{x.icon}</span>
            <span className="tp-opt-text app-ellipsis">{x.text}</span>
            {x.warn && (
              <span className="tp-warn" data-tip={x.warn} aria-label={x.warn}>
                <TriangleAlert size={13} />
              </span>
            )}
            {x.mail && <MailMark />}
            {x.on && <Check size={14} className="tp-opt-check" aria-hidden />}
          </button>
        ))}
        {!hits.length && <div className="tp-none">{props.empty}</div>}
      </div>
    </div>
  );
}
