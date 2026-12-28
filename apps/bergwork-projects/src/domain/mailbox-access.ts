// Sichtbarkeit der Firmenpostfächer in Bergwork (Chef-/Unternehmenseinstellungen › Team und Postfach). Den Zugriff
// selbst vergibt Exchange (Vollzugriff auf das freigegebene Postfach); Bergwork kann ihn nur einschränken, nie
// erweitern – wer in Exchange keinen Zugriff hat, sieht das Postfach in keinem Programm.

import type { ID, MailboxAccess, State } from "./types";

/** Regel eines Firmenpostfachs (fehlt = alle, die in Exchange Zugriff haben) */
export function mailboxAccessOf(s: Pick<State, "setup">, mailboxId: ID): MailboxAccess {
  return s.setup?.mailboxAccess?.[mailboxId] ?? { policy: "all", personIds: [] };
}

/** Sieht diese Person das Firmenpostfach in Bergwork? Eigene Postfächer immer. */
export function seesMailbox(s: State, mailboxId: ID, userId: ID = s.me): boolean {
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  if (!box) return false;
  if (box.kind === "personal") return box.ownerId === userId;
  const rule = mailboxAccessOf(s, mailboxId);
  return rule.policy === "all" || rule.personIds.includes(userId);
}

/** Firmenpostfach des Unternehmens, falls diese Person es sieht */
export function visibleCompanyMailbox(s: State, userId: ID = s.me): ID | undefined {
  return seesMailbox(s, s.company.sharedMailboxId, userId) ? s.company.sharedMailboxId : undefined;
}

/**
 * Firmenpostfach per Adresse festlegen (z. B. info@…, Mail #6): Der Abgleich liest nur Postfächer, die er kennt – ein
 * noch nie gelesenes legt diese Funktion an, der nächste Abgleich liest es (Vollzugriff in Exchange vorausgesetzt,
 * Berechtigung Mail.ReadWrite.Shared ist schon da). Ungültige Adresse oder das eigene Postfach: false.
 */
export function setCompanyMailboxAddress(s: State, address: string): boolean {
  const a = address.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) return false;
  let box = s.mailboxes.find((m) => m.address.toLowerCase() === a);
  if (box?.kind === "personal") return false;
  if (!box) {
    box = { id: `mb-shared-${a}`, kind: "shared", name: a, address: a };
    s.mailboxes.push(box);
  }
  s.company.sharedMailboxId = box.id;
  return true;
}

/** Regel setzen (Einrichtung muss bestehen, `ensureSetup`); „alle“ wird nicht gespeichert (Voreinstellung) */
export function setMailboxAccess(s: State, mailboxId: ID, rule: MailboxAccess) {
  if (!s.setup) return;
  const next = { ...(s.setup.mailboxAccess ?? {}) };
  if (rule.policy === "all") delete next[mailboxId];
  else next[mailboxId] = { policy: "selected", personIds: [...new Set(rule.personIds)] };
  if (Object.keys(next).length) s.setup.mailboxAccess = next;
  else delete s.setup.mailboxAccess;
}
