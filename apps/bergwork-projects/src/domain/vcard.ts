// vCard 3.0 (Outlook, iPhone, Android): Kontakte exportieren, senden und importieren.

import type { Attachment, Contact, ID, Person, State } from "./types";
import { uid } from "./id";
import { createContact, type ContactPatch } from "./contacts";
import { t } from "../i18n";

const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
const unescape = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
/** An nicht maskierten Semikolons teilen */
const fields = (v: string) => v.split(/(?<!\\);/);

/** Zeilen auf 75 Zeichen falten (RFC 6350) */
function fold(line: string): string {
  const out: string[] = [];
  for (let i = 0; i < line.length; i += 74) out.push((i ? " " : "") + line.slice(i, i + 74));
  return out.join("\r\n");
}

function nameParts(full: string): { family: string; given: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return { family: parts[0] ?? "", given: "" };
  return { family: parts.at(-1)!, given: parts.slice(0, -1).join(" ") };
}

export function toVCard(c: Pick<Contact, "name" | "organization" | "jobTitle" | "emails" | "phones" | "address" | "notes">): string {
  const n = nameParts(c.name);
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `N:${escape(n.family)};${escape(n.given)};;;`,
    `FN:${escape(c.name)}`,
    c.organization && `ORG:${escape(c.organization)}`,
    c.jobTitle && `TITLE:${escape(c.jobTitle)}`,
    ...c.emails.map((e, i) => `EMAIL;TYPE=INTERNET${i === 0 ? ",PREF" : ""}:${e}`),
    ...c.phones.map((p, i) => `TEL;TYPE=${i === 0 ? "WORK,VOICE" : "CELL"}:${p}`),
    c.address && `ADR;TYPE=WORK:;;${escape(c.address.replace(/,\s*/g, "\n"))};;;;`,
    c.notes && `NOTE:${escape(c.notes)}`,
    "END:VCARD",
  ].filter(Boolean) as string[];
  return lines.map(fold).join("\r\n");
}

export function personAsContact(s: State, p: Person): Pick<Contact, "name" | "organization" | "jobTitle" | "emails" | "phones"> {
  return { name: p.name, organization: s.company.name, jobTitle: p.title, emails: [p.email], phones: p.phone ? [p.phone] : [] };
}

export function vCardFile(name: string, cards: string[]): Attachment {
  const text = `${cards.join("\r\n")}\r\n`;
  const safe = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || t("common.contacts");
  return { id: uid("att"), name: `${safe}.vcf`, mime: "text/vcard", size: new TextEncoder().encode(text).length, content: { type: "text", text } };
}

/** vCards (auch mehrere in einer Datei) lesen */
export function parseVCards(text: string): ContactPatch[] {
  // Faltung aufheben
  const lines = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const out: ContactPatch[] = [];
  let cur: ContactPatch | null = null;
  let n: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^BEGIN:VCARD$/i.test(line)) {
      cur = { emails: [], phones: [] };
      n = null;
      continue;
    }
    if (!cur) continue;
    if (/^END:VCARD$/i.test(line)) {
      if (!cur.name && n) {
        const [family = "", given = ""] = fields(n).map(unescape);
        cur.name = [given, family].filter(Boolean).join(" ");
      }
      if (cur.name?.trim() || cur.emails?.length) {
        cur.name = cur.name?.trim() || cur.emails![0]!;
        out.push(cur);
      }
      cur = null;
      continue;
    }
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).split(";")[0]!.split(".").pop()!.toUpperCase();
    const value = line.slice(i + 1);
    switch (key) {
      case "FN":
        cur.name = unescape(value);
        break;
      case "N":
        n = value;
        break;
      case "ORG":
        cur.organization = unescape(fields(value)[0]!);
        break;
      case "TITLE":
        cur.jobTitle = unescape(value);
        break;
      case "EMAIL":
        if (value.trim()) cur.emails!.push(value.trim().toLowerCase());
        break;
      case "TEL":
        if (value.trim()) cur.phones!.push(value.trim());
        break;
      case "ADR": {
        const parts = fields(value).map(unescape).map((x) => x.replace(/\n/g, ", ").trim()).filter(Boolean);
        if (parts.length) cur.address = parts.join(", ");
        break;
      }
      case "NOTE":
        cur.notes = unescape(value);
        break;
    }
  }
  return out;
}

/** Importieren; vorhandene Kontakte (gleiche E-Mail) werden ergänzt statt doppelt angelegt */
export function importVCards(s: State, text: string, opts: { ownerId?: ID; projectId?: ID } = {}, now = new Date()): { created: ID[]; updated: ID[] } {
  const created: ID[] = [];
  const updated: ID[] = [];
  for (const card of parseVCards(text)) {
    const existing = s.contacts.find((c) => c.emails.some((e) => card.emails?.includes(e.toLowerCase())));
    if (existing) {
      for (const e of card.emails ?? []) if (!existing.emails.includes(e)) existing.emails.push(e);
      for (const p of card.phones ?? []) if (!existing.phones.includes(p)) existing.phones.push(p);
      existing.organization ||= card.organization;
      existing.jobTitle ||= card.jobTitle;
      existing.address ||= card.address;
      if (opts.projectId && !existing.projectIds.includes(opts.projectId)) existing.projectIds.push(opts.projectId);
      updated.push(existing.id);
    } else created.push(createContact(s, { ...card, ownerId: opts.ownerId, projectId: opts.projectId }, now));
  }
  return { created, updated };
}
