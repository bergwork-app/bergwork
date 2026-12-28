// Neues Projekt aus einer Mail (Kern-Paket A, Rückmeldung 12.11.: ein Projekt direkt aus einer Mail anlegen, per Ziehen
// in die linke Leiste, vorausgefüllt mit dem, was sicher aus der Mail hervorgeht). Nur, was sich ohne
// Raten aus der Mail ergibt: Name = Betreff ohne Antwort-/Weiterleitungs-Präfix, Absender = Kontakt in der ersten
// Kontaktrolle der Vorlage, die Konversation wird zugeordnet (Anhänge nach der Anhangsregel in den Eingangsordner),
// Nummer nach dem Schema (macht der Dialog wie immer). Kein Erkennen von Adressen o. Ä. im Text.

import type { Address, ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { findIn } from "./draft";
import { mailIndex } from "./indexes";
import { assignConversation } from "./mail";
import { stripPrefix } from "./mail-actions";

export interface MailProjectSeed {
  conversationId: ID;
  /** Projektname aus dem Betreff */
  name: string;
  /** Gegenüber: Absender der ersten eingehenden Nachricht (bei nur Gesendetem der erste Empfänger) */
  party?: Address;
  /** vorhandener Kontakt zu dieser Adresse */
  contactId?: ID;
  attachments: number;
}

function conversation(s: State, conversationId: ID): MailMessage[] {
  const list = mailIndex(s)?.byConversation.get(conversationId) ?? s.mails.filter((m) => m.conversationId === conversationId);
  return list.filter((m) => !m.isDraft && !m.folderId.endsWith(":trash")).sort((a, b) => a.date.localeCompare(b.date));
}

/** Was aus der Mail ins neue Projekt übernommen wird (null = Konversation unbekannt) */
export function mailProjectSeed(s: State, conversationId: ID): MailProjectSeed | null {
  const mails = conversation(s, conversationId);
  const first = mails[0];
  if (!first) return null;
  const domain = s.company.domain.toLowerCase();
  const own = (a: Address) => s.people.some((p) => p.email.toLowerCase() === a.email.toLowerCase()) || (!!domain && a.email.toLowerCase().endsWith(`@${domain}`));
  const incoming = mails.find((m) => m.direction === "in" && !own(m.from));
  const party = incoming?.from ?? mails.flatMap((m) => [...m.to, ...m.cc]).find((a) => !own(a));
  const email = party?.email.toLowerCase();
  const contact = email ? s.contacts.find((c) => c.emails.some((e) => e.toLowerCase() === email)) : undefined;
  return {
    conversationId,
    name: stripPrefix(first.subject),
    party,
    contactId: contact?.id,
    attachments: mails.filter((m) => !m.shared).reduce((n, m) => n + m.attachments.length, 0),
  };
}

/** Erste Kontaktrolle einer Vorlage (dort steht das Gegenüber) */
export function firstContactRole(s: State, templateId: ID | null): { key: string; label: string } | undefined {
  const t = s.templates.find((x) => x.id === templateId);
  const r = t?.roles.find((x) => (x.kind ?? "contact") === "contact");
  return r ? { key: r.key, label: r.label } : undefined;
}

/**
 * Nach dem Anlegen: Gegenüber als Kontakt (vorhanden oder neu, bestätigt) ins Projekt und – falls noch frei – in die
 * erste Kontaktrolle, dann die Konversation zuordnen (Anhänge, Outlook-Projektordner, Teilen wie beim Zuordnen).
 */
export function attachMailToProject(s: State, projectId: ID, seed: MailProjectSeed, now = new Date()) {
  const project = findIn(s.projects, (p) => p.id === projectId);
  if (!project) return;
  if (seed.party?.email) {
    const email = seed.party.email.toLowerCase();
    let contact = findIn(s.contacts, (c) => c.emails.some((e) => e.toLowerCase() === email));
    if (!contact) {
      s.contacts.push({ id: uid("c"), name: seed.party.name || seed.party.email, emails: [seed.party.email], phones: [], status: "confirmed", projectIds: [], source: "mail", createdAt: now.toISOString() });
      contact = s.contacts[s.contacts.length - 1]!;
    } else if (contact.status === "suggested") contact.status = "confirmed";
    if (!contact.projectIds.includes(projectId)) contact.projectIds.push(projectId);
    const role = project.roles.find((r) => (r.kind ?? "contact") === "contact");
    if (role && !role.contactIds.length) role.contactIds.push(contact.id);
  }
  assignConversation(s, seed.conversationId, projectId);
}
