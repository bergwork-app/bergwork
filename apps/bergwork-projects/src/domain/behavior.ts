// Abschaltbares Standardverhalten. Jeder Eintrag ist schon so beschrieben, wie ihn die spätere Regel-Engine
// (RECHERCHE-BEST-IN-CLASS §4) als Standardregel übernimmt: stabile ID, Auslöser, Aktion. Gespeichert wird nur
// `{ enabled }` je ID – Unternehmen in `einrichtung.json` (`setup.behavior`), Person in `einstellungen.json`
// (`personalSetup.behavior`, überschreibt). Fehlt ein Eintrag, gilt die Ebene darüber bzw. die Voreinstellung.

import type { BehaviorSettings, ID, State } from "./types";
import { ensureSetup } from "./onboarding";
import { t as tr } from "../i18n";
import { ensurePersonalSetup } from "./personal-setup";

export interface StandardRule {
  /** stabil, wird später `Rule.id` */
  id: string;
  trigger: string;
  when: string[];
  then: string[];
  /** Voreinstellung (Florians Arbeitsweise) */
  enabled: boolean;
}

/** Aufgabe aus Mail (Ziehen, Menü, Einfügen, API) → Mail gilt als erledigt, die Arbeit läuft in der Aufgabe weiter */
export const TASK_FROM_MAIL_COMPLETES_MAIL = "std.task-from-mail.complete-mail";

export const STANDARD_RULES: StandardRule[] = [
  { id: TASK_FROM_MAIL_COMPLETES_MAIL, trigger: "task.created", when: ["source: mail"], then: ["mail.markDone: conversation"], enabled: true },
];

/** Unbearbeitete eingehende Projektmails zählen als offene Arbeit (Zahl am Projekt, Persönlich-Filter, Erledigt-Haken) */
export const MAILS_COUNT_AS_OPEN = "pref.mail.counts-as-open";
/** Inbox Zero: zugeordnete Konversationen leben im Projekt und erscheinen nicht im Posteingang */
export const HIDE_ASSIGNED_IN_INBOX = "pref.inbox.hide-assigned";
/**
 * Rückmeldung 20.11.: Mails, die älter als ein Jahr sind und vor der Installation kamen, auf Wunsch als erledigt
 * behandeln; beides getrennt wählbar – nur Zählung/Anzeige,
 * nichts wird in Outlook abgehakt.
 */
export const OLD_MAILS_SETTLED = "pref.mail.older-than-year-settled";
export const PRE_START_MAILS_SETTLED = "pref.mail.before-start-settled";

/**
 * Persönliche Arbeitsweise: keine Regeln (kein Auslöser), sondern Ansicht/Zählung – gleiche Ebenen und Speicherung
 * wie die Standardregeln (Unternehmen setzt den Standard, jede Person kann abweichen). Voreinstellung = Florians Weise.
 */
export const PREFERENCES: { id: string; enabled: boolean }[] = [
  { id: MAILS_COUNT_AS_OPEN, enabled: true },
  { id: HIDE_ASSIGNED_IN_INBOX, enabled: true },
  { id: OLD_MAILS_SETTLED, enabled: true },
  { id: PRE_START_MAILS_SETTLED, enabled: true },
];

/** Einstellungen der Mail-Arbeitsweise in Anzeigereihenfolge (Unternehmens- und Personendialog) */
export const MAIL_BEHAVIORS = [MAILS_COUNT_AS_OPEN, OLD_MAILS_SETTLED, PRE_START_MAILS_SETTLED, HIDE_ASSIGNED_IN_INBOX, TASK_FROM_MAIL_COMPLETES_MAIL];

export function behaviorLabel(id: string): string {
  switch (id) {
    case TASK_FROM_MAIL_COMPLETES_MAIL:
      return tr("behavior.taskFromMailCompletesMail");
    case MAILS_COUNT_AS_OPEN:
      return tr("behavior.mailsCountAsOpen");
    case HIDE_ASSIGNED_IN_INBOX:
      return tr("behavior.hideAssignedInInbox");
    case OLD_MAILS_SETTLED:
      return tr("mailview.oldMailsSettled");
    case PRE_START_MAILS_SETTLED:
      return tr("mailview.preStartMailsSettled");
    default:
      return id;
  }
}

/** Ein Satz, was die Einstellung bewirkt */
export function behaviorHint(id: string): string {
  switch (id) {
    case TASK_FROM_MAIL_COMPLETES_MAIL:
      return tr("behavior.taskFromMailCompletesMailHint");
    case MAILS_COUNT_AS_OPEN:
      return tr("behavior.mailsCountAsOpenHint");
    case HIDE_ASSIGNED_IN_INBOX:
      return tr("behavior.hideAssignedInInboxHint");
    case OLD_MAILS_SETTLED:
      return tr("mailview.oldMailsSettledHint");
    case PRE_START_MAILS_SETTLED:
      return tr("mailview.preStartMailsSettledHint");
    default:
      return "";
  }
}

const rule = (id: string) => STANDARD_RULES.find((r) => r.id === id) ?? PREFERENCES.find((r) => r.id === id);

/** Unternehmensstandard (ohne persönliche Abweichung) */
export function companyBehavior(s: State, id: string): boolean {
  return s.setup?.behavior?.[id]?.enabled ?? rule(id)?.enabled ?? false;
}

/** Wirksame Einstellung für eine Person: persönlich vor Unternehmen vor Voreinstellung */
export function behaviorOn(s: State, id: string, userId: ID = s.me): boolean {
  return s.personalSetup?.[userId]?.behavior?.[id]?.enabled ?? companyBehavior(s, id);
}

/** Persönliche Abweichung (undefined = wie Unternehmen) */
export function personalBehavior(s: State, id: string, userId: ID = s.me): boolean | undefined {
  return s.personalSetup?.[userId]?.behavior?.[id]?.enabled;
}

function write(target: { behavior?: BehaviorSettings }, id: string, patch: { enabled?: boolean | null; months?: number | null }) {
  const next: BehaviorSettings = { ...(target.behavior ?? {}) };
  const entry = { ...(next[id] ?? {}) };
  for (const k of ["enabled", "months"] as const) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v === null || v === undefined) delete entry[k];
    else (entry as Record<string, unknown>)[k] = v;
  }
  if (Object.keys(entry).length) next[id] = entry;
  else delete next[id];
  if (Object.keys(next).length) target.behavior = next;
  else delete target.behavior;
}

/** Frist für „alte Mails als erledigt“ in Monaten: persönlich vor Unternehmen vor 12 */
export const OLD_MAILS_DEFAULT_MONTHS = 12;
export const OLD_MAILS_PRESETS = [3, 6, 12, 24, 36];
export function oldMailMonths(s: State, userId: ID = s.me): number {
  return s.personalSetup?.[userId]?.behavior?.[OLD_MAILS_SETTLED]?.months ?? companyOldMailMonths(s);
}
export function companyOldMailMonths(s: State): number {
  return s.setup?.behavior?.[OLD_MAILS_SETTLED]?.months ?? OLD_MAILS_DEFAULT_MONTHS;
}
/** Frist setzen (null = wie Unternehmen bzw. Voreinstellung); 1–120 Monate */
export function setOldMailMonths(s: State, months: number | null, level: "company" | "personal", userId: ID = s.me) {
  const m = months === null ? null : Math.max(1, Math.min(120, Math.round(months)));
  if (level === "company") return write(ensureSetup(s), OLD_MAILS_SETTLED, { months: m === OLD_MAILS_DEFAULT_MONTHS ? null : m });
  write(ensurePersonalSetup(s, userId), OLD_MAILS_SETTLED, { months: m === companyOldMailMonths(s) ? null : m });
}

/** Unternehmensstandard setzen (null = Voreinstellung) */
export function setCompanyBehavior(s: State, id: string, enabled: boolean | null) {
  write(ensureSetup(s), id, { enabled });
}

/** Persönlich abweichen (null = wie Unternehmen) */
export function setPersonalBehavior(s: State, id: string, enabled: boolean | null, userId: ID = s.me) {
  write(ensurePersonalSetup(s, userId), id, { enabled });
}
