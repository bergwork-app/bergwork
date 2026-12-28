// Warum eine Mail (nicht) zählt – Texte zur einen Regel `mailNotOpenWhy` / `conversationSettledWhy` (domain/selectors.ts).
// Rückmeldung 24.11.2026: eine nicht erledigte Mail war vorhanden, die Zahl am Reiter Mail fehlte; ist das richtig? – ja: Mails vor dem Beginn mit berg:work bzw.
// älter als die Frist gelten als erledigt, ohne abgehakt zu sein. Seitdem steht das am Haken der Zeile (Tooltip, Ausweg
// „Trotzdem zählen“ im Menü) und an jeder Mail-Zahl („Nicht gezählt: …“). Dieselben Texte nutzt die Begründung der
// Gruppe unter „Meine“ (domain/group-why.ts), wenn dort eine Mail das Projekt nicht hält.

import type { MailMessage, State } from "./types";
import { t as tr } from "../i18n";
import { behaviorOn, OLD_MAILS_SETTLED, oldMailMonths, PRE_START_MAILS_SETTLED } from "./behavior";
import { bergworkStart, bergworkStartOf, conversationSettledWhy } from "./selectors";
import { fmtDate } from "./dates";

/** „Zählt nicht als offen: …“ für eine nicht abgehakte Konversation, die trotzdem nicht zählt (sonst null) */
export function settledText(s: State, mails: readonly MailMessage[]): string | null {
  const why = conversationSettledWhy(s, mails);
  if (!why) return null;
  return why.why === "beforeStart" ? tr("mailcount.notBeforeStart", { date: `${fmtDate(why.at, { year: true })}, ${startOrigin(s)}` }) : tr("mailcount.notOld", { months: oldMailMonths(s) });
}

/** Tooltip am gestrichelten Haken: Grund und Ausweg (vor dem Beginn: auch „Beginn mit berg:work ändern“ im Menü) */
export function settledTip(s: State, mails: readonly MailMessage[]): string | null {
  const text = settledText(s, mails);
  if (!text) return null;
  return `${text}\n${conversationSettledWhy(s, mails)?.why === "beforeStart" ? tr("mailcount.wayOutStart") : tr("mailcount.wayOut")}`;
}

/** Herkunft des Beginns: „automatisch: erster Abgleich“, „von dir gesetzt“ … */
export function startOrigin(s: State): string {
  const from = bergworkStartOf(s).from;
  return from === "manual" ? tr("mailcount.startManual") : from === "sync" ? tr("mailcount.startSync") : from === "setup" ? tr("mailcount.startSetup") : tr("mailcount.startNone");
}

/** Zusatz an jeder Mail-Zahl: welche nicht abgehakten Mails sie auslässt („“ = keine Ausnahme eingeschaltet) */
export function mailExceptionsTip(s: State): string {
  const parts: string[] = [];
  const start = bergworkStart(s);
  if (start && behaviorOn(s, PRE_START_MAILS_SETTLED)) parts.push(tr("mailcount.exBeforeStart", { date: fmtDate(start, { year: true }) }));
  if (behaviorOn(s, OLD_MAILS_SETTLED)) parts.push(tr("mailcount.exOld", { months: oldMailMonths(s) }));
  return parts.length ? tr("mailcount.exceptions", { list: parts.join(tr("mailcount.and")) }) : "";
}

/** Tooltip einer Mail-Zahl samt Ausnahmen */
export function withMailExceptions(s: State, tip: string): string {
  const ex = mailExceptionsTip(s);
  return ex ? `${tip} ${ex}` : tip;
}
