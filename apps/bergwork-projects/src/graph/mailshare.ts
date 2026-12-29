// Geteilte Projektmails in Microsoft 365 (domain/mail-share.ts): je Projekt ein Ordner `.bergwork/mails/` im
// Projektordner mit einer .eml je Nachricht (Original-MIME aus `GET /me/messages/{id}/$value`) und `index.json`
// (Metadaten, wer zugeordnet hat, Erledigt pro Projekt). Wer den Projektordner sieht, sieht die Datei – Bergwork zeigt
// sie nur dem Projektteam. Gelesen bleibt persönlich (nicht in der Datei).

import { safeAddress } from "../domain/address-list";
import type { Address, ID, MailMessage, State } from "../domain/types";
import { shareBoxId } from "../domain/mail-share";
import { rawItems, where } from "../domain/draft";
import type { ParsedMime } from "./mime";

export const MAIL_DIR = ".bergwork/mails";
export const shareRef = (project: ID, file: string) => `m-share-${project}-${file.replace(/\.eml$/, "")}`;

export interface MailIndexEntry {
  /** Dateiname der .eml (stabil, auch Schlüssel) */
  file: string;
  /** DriveItem-ID der .eml */
  item?: string;
  messageId?: string;
  references?: string[];
  conversationId: string;
  subject: string;
  from: Address;
  replyTo?: Address[];
  to: Address[];
  cc: Address[];
  date: string;
  direction: "in" | "out";
  /** Erledigt gilt pro Projekt */
  done: boolean;
  /** wer zugeordnet hat (E-Mail-Adresse, auf allen Geräten gleich) */
  sharedBy: string;
  sharedAt: string;
  attachments: { name: string; mime: string; size: number }[];
  /** Anfang des Textes (bis die .eml gelesen ist) */
  preview: string;
}

export interface MailIndexDoc {
  format: 1;
  mails: MailIndexEntry[];
}

export function indexEntry(s: State, m: MailMessage, file: string, item?: string): MailIndexEntry {
  return {
    file,
    item,
    messageId: m.internetMessageId,
    references: m.references,
    conversationId: m.conversationId,
    subject: m.subject,
    from: m.from,
    replyTo: m.replyTo,
    to: m.to,
    cc: m.cc,
    date: m.date,
    direction: m.direction,
    done: m.done,
    sharedBy: s.people.find((p) => p.id === m.shared?.by)?.email ?? "",
    sharedAt: m.shared?.at ?? new Date().toISOString(),
    attachments: m.attachments.map((a) => ({ name: a.name, mime: a.mime, size: a.size })),
    preview: m.body.slice(0, 400),
  };
}

/**
 * Gelesene Indexe der Projekte → Kopien im Zustand (neu, Erledigt, entfernt). `free` = darf überschrieben werden (keine
 * wartende eigene Änderung). Gibt die Kopien zurück, deren Erledigt von außen kam (Original nachziehen). Läuft im
 * Entwurf nur einmal über die Rohwerte aller Mails (domain/draft.ts), nicht je Projekt.
 */
export function applyMailIndexes(s: State, pulls: { projectId: ID; doc: MailIndexDoc; emls: Record<string, ParsedMime> }[], free: (m: Pick<MailMessage, "id">) => boolean): ID[] {
  if (!pulls.length) return [];
  const projects = new Set(pulls.map((p) => p.projectId));
  const copies = where(s.mails, (m) => !!m.shared && projects.has(m.shared.projectId));
  const remoteDone: ID[] = [];
  const keep = new Map<ID, Set<string>>();
  for (const pull of pulls) keep.set(pull.projectId, applyOne(s, pull.projectId, pull.doc, pull.emls, copies, free, remoteDone));
  // nicht mehr im Index (vom Zuordner herausgenommen): weg – nur übertragene, ohne wartende Änderung
  const gone = new Set(copies.filter((m) => m.graph && m.shared!.file && !keep.get(m.shared!.projectId)?.has(m.shared!.file) && free(m)).map((m) => m.id));
  if (gone.size) s.mails = rawItems(s.mails).filter((m) => !gone.has(m.id)) as MailMessage[];
  return remoteDone;
}

function applyOne(s: State, projectId: ID, doc: MailIndexDoc, emls: Record<string, ParsedMime>, copies: MailMessage[], free: (m: Pick<MailMessage, "id">) => boolean, remoteDone: ID[]): Set<string> {
  const box = shareBoxId(projectId);
  const meEmail = s.people.find((p) => p.id === s.me)?.email.toLowerCase();
  const byFile = new Map(copies.filter((m) => m.shared!.projectId === projectId && m.shared!.file).map((m) => [m.shared!.file!, m]));
  const files = new Set<string>();
  for (const e of doc.mails ?? []) {
    files.add(e.file);
    // Ein ausstehendes Entfernen schützt auch die Lücke, wenn der Abruf die Kopie neu anlegen würde.
    const id = shareRef(projectId, e.file);
    if (!free({ id })) continue;
    const existing = byFile.get(e.file);
    if (existing) {
      if (!free(existing)) continue;
      if (existing.done !== e.done) {
        existing.done = e.done;
        remoteDone.push(existing.id);
      }
      const parsed = emls[e.file];
      existing.replyTo ??= e.replyTo ?? parsed?.replyTo;
      if (parsed?.body && existing.graph?.extra?.preview) {
        existing.body = parsed.body;
        existing.graph = { id: existing.graph.id };
      }
      if (e.item && !existing.graph) existing.graph = { id: e.item };
      continue;
    }
    const parsed = emls[e.file];
    const by = s.people.find((p) => p.email.toLowerCase() === e.sharedBy.toLowerCase())?.id ?? "";
    s.mails.push({
      id,
      mailboxId: box,
      folderId: `${box}:${e.direction === "in" ? "inbox" : "sent"}`,
      conversationId: e.conversationId,
      direction: e.direction,
      from: safeAddress(e.from),
      replyTo: e.replyTo ?? parsed?.replyTo,
      to: e.to,
      cc: e.cc,
      subject: e.subject,
      body: parsed?.body ?? e.preview,
      date: e.date,
      read: e.direction === "out" || e.sharedBy.toLowerCase() === meEmail,
      done: e.done,
      flagged: false,
      attachments: e.attachments.map((a, i) => ({ id: `att-share-${e.file}-${i}`, name: a.name, mime: a.mime, size: a.size })),
      internetMessageId: e.messageId ?? parsed?.messageId,
      references: e.references ?? parsed?.references,
      shared: { projectId, by, at: e.sharedAt, file: e.file },
      // ohne gelesene .eml nur die Vorschau – beim nächsten Abgleich nachladen
      graph: { id: e.item ?? e.file, extra: parsed ? undefined : { preview: "1" } },
    });
    s.conversations[e.conversationId] ??= projectId;
  }
  return files;
}
