// Kontakte: anlegen/bearbeiten, Vorschläge aus Mails bestätigen/verwerfen/zusammenführen,
// Projektzuordnung mit Rollen (`project.roles` → f{rollen.<key>.…}), Löschen mit Referenzprüfung.

import type { Contact, ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { t } from "../i18n";
import { findIn, rawItems, where } from "./draft";

export type ContactPatch = Partial<Pick<Contact, "name" | "organization" | "jobTitle" | "emails" | "phones" | "address" | "notes" | "ownerId">>;

export function createContact(s: State, input: ContactPatch & { projectId?: ID; roleKey?: string }, now = new Date()): ID {
  const id = uid("c");
  s.contacts.push({
    id,
    name: input.name?.trim() || t("contacts.newContact"),
    organization: input.organization,
    jobTitle: input.jobTitle,
    emails: (input.emails ?? []).map((e) => e.trim()).filter(Boolean),
    phones: (input.phones ?? []).map((e) => e.trim()).filter(Boolean),
    address: input.address,
    notes: input.notes,
    status: "confirmed",
    ownerId: input.ownerId,
    projectIds: [],
    source: "manual",
    createdAt: now.toISOString(),
  });
  if (input.projectId) assignToProject(s, id, input.projectId, input.roleKey);
  return id;
}

/**
 * Persönlicher Projektkontakt eines Kollegen (`fromProject`, aus projekt-team.json): auf ausdrücklichen Wunsch als
 * eigener Kontakt ins eigene Adressbuch. Neue ID, ohne Projekt (geteilt bleibt nur die Karte des Kollegen).
 */
export function copyToMine(s: State, id: ID, now = new Date()): ID | undefined {
  const c = s.contacts.find((x) => x.id === id);
  if (!c?.fromProject) return undefined;
  return createContact(s, { name: c.name, organization: c.organization, jobTitle: c.jobTitle, emails: [...c.emails], phones: [...c.phones], address: c.address, ownerId: s.me }, now);
}

export function updateContact(s: State, id: ID, patch: ContactPatch) {
  const c = findIn(s.contacts, (x) => x.id === id);
  if (!c) return;
  Object.assign(c, patch);
  if (patch.emails) c.emails = patch.emails.map((e) => e.trim()).filter(Boolean);
  if (patch.phones) c.phones = patch.phones.map((e) => e.trim()).filter(Boolean);
}

export function confirmContact(s: State, id: ID) {
  const c = findIn(s.contacts, (x) => x.id === id);
  if (c) c.status = "confirmed";
}

/** Projekte und Rollen, in denen ein Kontakt verwendet wird */
export function contactReferences(s: State, id: ID): { projectId: ID; roleKey?: string; roleLabel?: string }[] {
  const out: { projectId: ID; roleKey?: string; roleLabel?: string }[] = [];
  for (const p of s.projects) {
    const roles = p.roles.filter((r) => r.contactIds.includes(id));
    for (const r of roles) out.push({ projectId: p.id, roleKey: r.key, roleLabel: r.label });
    const c = findIn(s.contacts, (x) => x.id === id);
    if (!roles.length && c?.projectIds.includes(p.id)) out.push({ projectId: p.id });
  }
  return out;
}

/** Löscht den Kontakt und löst ihn aus allen Rollen (Rollen bleiben unbesetzt sichtbar) */
export function deleteContact(s: State, id: ID) {
  for (const p of s.projects) for (const r of p.roles) r.contactIds = r.contactIds.filter((x) => x !== id);
  s.contacts = rawItems(s.contacts).filter((c) => c.id !== id);
}

/** Vorschlag verwerfen = Kontakt entfernen (nur Vorschläge) */
export function dismissSuggestion(s: State, id: ID) {
  const c = findIn(s.contacts, (x) => x.id === id);
  if (c?.status === "suggested") deleteContact(s, id);
}

/**
 * Führt `dropId` in `keepId` zusammen: Adressen, Telefonnummern, fehlende Felder, Projekte und Rollen
 * gehen über; gepflegte Werte von `keepId` bleiben. Ergebnis ist bestätigt.
 */
export function mergeContacts(s: State, keepId: ID, dropId: ID) {
  if (keepId === dropId) return;
  const keep = findIn(s.contacts, (c) => c.id === keepId);
  const drop = findIn(s.contacts, (c) => c.id === dropId);
  if (!keep || !drop) return;
  const lower = new Set(keep.emails.map((e) => e.toLowerCase()));
  for (const e of drop.emails) if (!lower.has(e.toLowerCase())) keep.emails.push(e);
  for (const p of drop.phones) if (!keep.phones.includes(p)) keep.phones.push(p);
  keep.organization ||= drop.organization;
  keep.jobTitle ||= drop.jobTitle;
  keep.address ||= drop.address;
  if (drop.notes) keep.notes = keep.notes ? `${keep.notes}\n${drop.notes}` : drop.notes;
  for (const p of drop.projectIds) if (!keep.projectIds.includes(p)) keep.projectIds.push(p);
  for (const p of s.projects)
    for (const r of p.roles)
      if (r.contactIds.includes(dropId)) r.contactIds = Array.from(new Set(r.contactIds.map((x) => (x === dropId ? keepId : x))));
  keep.status = "confirmed";
  s.contacts = rawItems(s.contacts).filter((c) => c.id !== dropId);
}

/** Kontakte, die wahrscheinlich dieselbe Person/Firma sind (gleiche Domain oder ähnlicher Name) */
export function mergeCandidates(s: State, id: ID): Contact[] {
  const c = findIn(s.contacts, (x) => x.id === id);
  if (!c) return [];
  const domains = new Set(c.emails.map((e) => e.split("@")[1]?.toLowerCase()).filter(Boolean));
  const words = new Set(c.name.toLowerCase().split(/\s+/).filter((w) => w.length > 3));
  const generic = /^(gmail|gmx|web|posteo-mail|mailbox|landpost|t-online)\./;
  return s.contacts
    .filter((o) => o.id !== id)
    .map((o) => {
      let score = 0;
      for (const e of o.emails) {
        const d = e.split("@")[1]?.toLowerCase();
        if (d && domains.has(d) && !generic.test(d)) score += 2;
      }
      for (const w of o.name.toLowerCase().split(/\s+/)) if (words.has(w)) score += 1;
      if (o.organization && c.organization && o.organization.toLowerCase() === c.organization.toLowerCase()) score += 1;
      return { o, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.o);
}

// ---------------------------------------------------------------- Projekte und Rollen

export function assignToProject(s: State, contactId: ID, projectId: ID, roleKey?: string) {
  const c = findIn(s.contacts, (x) => x.id === contactId);
  if (!c) return;
  if (!c.projectIds.includes(projectId)) c.projectIds.push(projectId);
  if (roleKey !== undefined) setContactRole(s, projectId, contactId, roleKey);
}

/** Entfernt die Projektzuordnung (und Rollen im Projekt). Der Kontakt selbst bleibt. */
export function removeFromProject(s: State, contactId: ID, projectId: ID) {
  const c = findIn(s.contacts, (x) => x.id === contactId);
  if (c) c.projectIds = c.projectIds.filter((p) => p !== projectId);
  const p = s.projects.find((x) => x.id === projectId);
  for (const r of p?.roles ?? []) r.contactIds = r.contactIds.filter((x) => x !== contactId);
}

/**
 * Setzt die Rolle eines Kontakts im Projekt. Eine Rolle hat genau einen Kontakt: der bisherige wird
 * ersetzt (bleibt aber Projektkontakt). `roleKey = ""` entfernt nur die Rolle.
 */
export function setContactRole(s: State, projectId: ID, contactId: ID, roleKey: string) {
  const p = s.projects.find((x) => x.id === projectId);
  const c = findIn(s.contacts, (x) => x.id === contactId);
  if (!p || !c) return;
  if (!c.projectIds.includes(projectId)) c.projectIds.push(projectId);
  for (const r of p.roles) {
    if (r.key === roleKey) {
      for (const prev of r.contactIds) {
        const pc = findIn(s.contacts, (x) => x.id === prev);
        if (pc && !pc.projectIds.includes(projectId)) pc.projectIds.push(projectId);
      }
      r.contactIds = [contactId];
    } else r.contactIds = r.contactIds.filter((x) => x !== contactId);
  }
}

/** Rollen eines Kontakts in einem Projekt */
export function rolesOf(s: State, projectId: ID, contactId: ID) {
  return s.projects.find((p) => p.id === projectId)?.roles.filter((r) => r.contactIds.includes(contactId)) ?? [];
}

// ---------------------------------------------------------------- Sichtbarkeit und Mails

/** Persönlich: meine + Unternehmenskontakte; Unternehmen: nur Unternehmenskontakte */
export function visibleContacts(s: State, scope: "personal" | "company"): Contact[] {
  return where(s.contacts, (c) => (scope === "company" ? !c.ownerId : !c.ownerId || c.ownerId === s.me));
}

/** Letzte Mails mit einem Kontakt (in meinen Postfächern) */
export function mailsWith(s: State, emails: string[], mailboxIds: ID[], limit = 8): MailMessage[] {
  const set = new Set(emails.map((e) => e.toLowerCase()));
  return s.mails
    .filter(
      (m) =>
        mailboxIds.includes(m.mailboxId) &&
        !m.isDraft &&
        !m.folderId.endsWith(":trash") &&
        (set.has(m.from.email.toLowerCase()) || [...m.to, ...m.cc].some((a) => set.has(a.email.toLowerCase()))),
    )
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}
