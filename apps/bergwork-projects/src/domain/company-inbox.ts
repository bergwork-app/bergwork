// Firmen-Eingang für die Firmenpostfach-Variante „Weiterleitung/Verteiler“ (Einrichtung, ABLAUF.md Frage 3: Mails an
// info@ landen bei einem oder mehreren von euch im eigenen Posteingang). Bergwork zeigt sie gesammelt als
// „Firmen-Eingang (info@…)“: ein Filter auf den eigenen Posteingang (Empfänger = Firmenadresse in An/Cc). Nur das eigene
// Postfach – auch bei mehreren Mitgliedern keine fremden Postfächer, keine neuen Rechte.

import type { ID, MailMessage, State } from "./types";

/**
 * Wahl im Firmenpostfach-Schritt der Einrichtung (`CompanySetup.companyMailbox`, Teilauftrag A). Strukturgleich gelesen,
 * damit dieser Zweig ohne A's Typen auskommt; nach dem Zusammenführen ist es dasselbe Feld.
 */
export interface CompanyMailboxChoice {
  kind: "mailbox" | "list" | "none";
  address?: string;
}

export function companyMailboxChoice(s: Pick<State, "setup">): CompanyMailboxChoice | undefined {
  return (s.setup as { companyMailbox?: CompanyMailboxChoice } | undefined)?.companyMailbox;
}

/** Firmenadresse des Firmen-Eingangs (nur Variante „Weiterleitung/Verteiler“), klein geschrieben; sonst undefined */
export function companyInboxAddress(s: Pick<State, "setup">): string | undefined {
  const c = companyMailboxChoice(s);
  return c?.kind === "list" && c.address ? c.address.trim().toLowerCase() : undefined;
}

/** Virtueller Ordner im eigenen Postfach */
export const COMPANY_INBOX = "company-inbox";
export const companyInboxFolder = (mailboxId: ID) => `${mailboxId}:${COMPANY_INBOX}`;

/** Eingegangene Mail an die Firmenadresse (An oder Cc) */
export function toCompanyAddress(m: MailMessage, address: string): boolean {
  if (m.direction !== "in" || m.isDraft) return false;
  return m.to.some((a) => a.email.toLowerCase() === address) || m.cc.some((a) => a.email.toLowerCase() === address);
}
