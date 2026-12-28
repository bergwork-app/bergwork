// Monatsfunktionen aus Outlook, die Bergwork selbst kann: Kennzeichnen mit Fälligkeit, Kategorien,
// Weiterleiten als Anlage, alle als gelesen markieren, Ordner leeren, Anhänge an einen gewählten Ort speichern.

import type { Attachment, FileNode, ID, MailMessage, OutlookCategory, OutlookPreset, State, TaskColor } from "./types";
import { uid } from "./id";
import { addDays, dayKey, fmtDate, fmtTime, startOfDay } from "./dates";
import { inFolder, isTrash, senderOf, stripPrefix, type DraftInput } from "./mail-actions";
import { uniqueName, type Target } from "./files";
import { t as tr } from "../i18n";

const convMails = (s: State, conversationId: ID, mailboxIds: ID[]) =>
  s.mails.filter((m) => m.conversationId === conversationId && mailboxIds.includes(m.mailboxId) && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date));

// ---------------------------------------------------------------- Kennzeichnen mit Fälligkeit

export type FlagPreset = "today" | "tomorrow" | "thisWeek" | "nextWeek" | "none";

export const FLAG_PRESETS: { value: FlagPreset; label: string }[] = [
  { value: "today", get label() { return tr("common.today"); } },
  { value: "tomorrow", get label() { return tr("common.tomorrow"); } },
  { value: "thisWeek", get label() { return tr("common.thisWeek"); } },
  { value: "nextWeek", get label() { return tr("mail.nextWeek"); } },
  { value: "none", get label() { return tr("mail.noDate"); } },
];

/** Fälligkeitstag wie in Outlook: „Diese Woche“ = Freitag (bzw. heute, wenn schon Wochenende), „Nächste Woche“ = Montag */
export function flagDueFor(preset: FlagPreset, now = new Date()): string | undefined {
  const today = startOfDay(now);
  const dow = (today.getDay() + 6) % 7; // Mo = 0
  switch (preset) {
    case "today":
      return dayKey(today);
    case "tomorrow":
      return dayKey(addDays(today, 1));
    case "thisWeek":
      return dayKey(dow >= 4 ? today : addDays(today, 4 - dow));
    case "nextWeek":
      return dayKey(addDays(today, 7 - dow));
    default:
      return undefined;
  }
}

/** Konversation kennzeichnen (neueste Nachricht trägt die Kennzeichnung) mit optionaler Fälligkeit */
export function flagConversation(s: State, conversationId: ID, mailboxIds: ID[], due: string | undefined) {
  const mails = convMails(s, conversationId, mailboxIds);
  const last = mails.at(-1);
  if (!last) return;
  for (const m of mails) if (m !== last && m.flagged) {
    m.flagged = false;
    delete m.flagDue;
  }
  last.flagged = true;
  if (due) last.flagDue = due;
  else delete last.flagDue;
}

export function unflagConversation(s: State, conversationId: ID, mailboxIds: ID[]) {
  for (const m of convMails(s, conversationId, mailboxIds)) {
    m.flagged = false;
    delete m.flagDue;
  }
}

/** Fälligkeit einer Konversation (früheste der gekennzeichneten Nachrichten) */
export function conversationDue(mails: MailMessage[]): string | undefined {
  return mails.filter((m) => m.flagged && m.flagDue).map((m) => m.flagDue!).sort()[0];
}

export type DueState = "overdue" | "today" | "later";

export function dueState(due: string, now = new Date()): DueState {
  const today = dayKey(now);
  return due < today ? "overdue" : due === today ? "today" : "later";
}

// ---------------------------------------------------------------- Kategorien

// Kategorien kommen aus Outlook (Hauptkategorienliste je Postfach, `/outlook/masterCategories`) und werden an der
// Mail mit ihrem Outlook-Namen gespeichert – wie Outlook selbst. Verwalten (anlegen, umbenennen, Farbe) geschieht in
// Outlook; Bergwork zeigt die Liste und setzt/entfernt Kategorien.

/** Outlook-Farbvoreinstellungen preset0 … preset24 → Notion-Palette */
const PRESET_COLORS: TaskColor[] = [
  "red", "orange", "brown", "yellow", "green", "green", "yellow", "blue", "purple", "pink", "blue", "grey", "grey",
  "grey", "grey", "red", "orange", "brown", "yellow", "green", "green", "yellow", "blue", "purple", "pink",
];

export function presetColor(preset: OutlookPreset | undefined): TaskColor {
  const n = Number(preset?.replace("preset", ""));
  return preset && preset !== "none" && Number.isInteger(n) ? PRESET_COLORS[n] ?? "grey" : "grey";
}

/** Hauptkategorien der Postfächer einer Ansicht (gleichnamige nur einmal, Reihenfolge wie in Outlook) */
export function mailCategories(s: State, mailboxIds: ID[]): OutlookCategory[] {
  const out: OutlookCategory[] = [];
  for (const box of s.mailboxes.filter((m) => mailboxIds.includes(m.id)))
    for (const c of box.categories ?? []) if (!out.some((x) => x.displayName.toLowerCase() === c.displayName.toLowerCase())) out.push(c);
  return out;
}

/** Farbe einer Kategorie (nicht in der Hauptliste, z. B. von einem anderen Gerät gesetzt: grau) */
export function categoryColor(s: State, name: string, mailboxIds: ID[] = s.mailboxes.map((m) => m.id)): TaskColor {
  return presetColor(mailCategories(s, mailboxIds).find((c) => c.displayName.toLowerCase() === name.toLowerCase())?.color);
}

/** Kategorien einer Konversation in der Reihenfolge der Hauptliste (unbekannte zuletzt) */
export function conversationCategories(mails: MailMessage[], order: OutlookCategory[] = []): string[] {
  const rank = (n: string) => {
    const i = order.findIndex((c) => c.displayName.toLowerCase() === n.toLowerCase());
    return i < 0 ? order.length : i;
  };
  return Array.from(new Set(mails.flatMap((m) => m.categories ?? []))).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// Ältere Stände (vor Outlook-Hauptkategorien): feste Liste, an der Mail als übersetzter Name gespeichert.
// i18n-ignore-start – gespeicherte Namen älterer Stände (Migration)
const LEGACY_CATEGORIES: { de: string; en: string; color: OutlookPreset }[] = [
  { de: "Rechnung", en: "Invoice", color: "preset4" },
  { de: "Behörde", en: "Authority", color: "preset7" }, // overfit-ok: Migration der früher festen Liste
  { de: "Termin", en: "Event", color: "preset1" },
  { de: "Wichtig", en: "Important", color: "preset0" },
  { de: "Warten auf Antwort", en: "Waiting for reply", color: "preset3" },
  { de: "Privat", en: "Private", color: "preset8" },
];
// i18n-ignore-end

/**
 * Einmalig: Postfächer ohne Hauptliste bekommen die frühere feste Liste (so wie sie bisher angezeigt wurde), an den
 * Mails gespeicherte Namen der anderen Sprache werden auf den Namen dieser Liste abgebildet. Nichts geht verloren.
 */
export function migrateMailCategories(s: State) {
  if (!s.mailboxes) return;
  const fresh = new Set<ID>();
  for (const box of s.mailboxes) {
    if (box.categories) continue;
    box.categories = LEGACY_CATEGORIES.map((c) => ({ displayName: c.de, color: c.color }));
    fresh.add(box.id);
  }
  // Mails erst lesen, wenn es etwas umzustellen gibt (großer Stand: Mails werden erst bei Bedarf geparst)
  if (!fresh.size || !s.mails) return;
  for (const m of s.mails) {
    if (!m.categories?.length || !fresh.has(m.mailboxId)) continue;
    m.categories = Array.from(new Set(m.categories.map((n) => LEGACY_CATEGORIES.find((c) => c.en === n || c.de === n)?.de ?? n)));
  }
}

/** Kategorie an allen Nachrichten der Konversation setzen oder entfernen */
export function setConversationCategory(s: State, conversationId: ID, mailboxIds: ID[], category: string, on: boolean) {
  for (const m of convMails(s, conversationId, mailboxIds)) {
    const list = (m.categories ?? []).filter((c) => c !== category);
    if (on) list.push(category);
    if (list.length) m.categories = list;
    else delete m.categories;
  }
}

export function clearConversationCategories(s: State, conversationId: ID, mailboxIds: ID[]) {
  for (const m of convMails(s, conversationId, mailboxIds)) delete m.categories;
}

// ---------------------------------------------------------------- Ordner-Befehle

/** Alle Nachrichten eines Ordners als gelesen markieren; gibt die Anzahl zurück */
export function markFolderRead(s: State, mailboxIds: ID[], folder: ID, projectId: ID | null): number {
  let n = 0;
  for (const m of s.mails) {
    if (!mailboxIds.includes(m.mailboxId) || m.read || m.isDraft || !inFolder(s, m, folder, projectId)) continue;
    m.read = true;
    n += 1;
  }
  return n;
}

/** „Gelöschte Elemente“ leeren (nur Nachrichten der Postfächer der Ansicht) */
export function emptyTrashFolder(s: State, mailboxIds: ID[], projectId: ID | null = null): number {
  const before = s.mails.length;
  s.mails = s.mails.filter((m) => !(mailboxIds.includes(m.mailboxId) && isTrash(m) && (!projectId || s.conversations[m.conversationId] === projectId)));
  return before - s.mails.length;
}

// ---------------------------------------------------------------- Weiterleiten als Anlage

/** Nachricht als .eml-Datei (RFC 822, Klartext) */
export function mailAsEml(m: MailMessage): Attachment {
  const addr = (list: { name: string; email: string }[]) => list.map((a) => (a.name ? `"${a.name}" <${a.email}>` : a.email)).join(", ");
  const head = [
    `From: ${addr([m.from])}`,
    `To: ${addr(m.to)}`,
    m.cc.length ? `Cc: ${addr(m.cc)}` : "",
    `Subject: ${m.subject}`,
    `Date: ${new Date(m.date).toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
  ].filter(Boolean);
  const text = `${head.join("\r\n")}\r\n\r\n${m.body.replace(/\r?\n/g, "\r\n")}`;
  const name = `${(stripPrefix(m.subject) || tr("common.message")).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}.eml`;
  return { id: uid("att"), name, mime: "message/rfc822", size: new TextEncoder().encode(text).length, content: { type: "text", text } };
}

/** Entwurf „Als Anlage weiterleiten“ (neue Konversation, Original als .eml) */
export function forwardAsAttachmentInput(s: State, m: MailMessage, mailboxId = m.mailboxId): DraftInput {
  return {
    mailboxId,
    to: [],
    cc: [],
    bcc: [],
    subject: `WG: ${stripPrefix(m.subject)}`,
    body: "",
    attachments: [mailAsEml(m)],
    projectId: s.conversations[m.conversationId] ?? null,
  };
}

// ---------------------------------------------------------------- Anhänge speichern unter …

/** Anhang in einen gewählten Ordner der Ablage speichern (Name bei Kollision eindeutig). Gibt die Datei zurück. */
export function saveAttachmentTo(s: State, mailId: ID, attachmentId: ID, target: Target, now = new Date()): FileNode | null {
  const mail = s.mails.find((m) => m.id === mailId);
  const att = mail?.attachments.find((a) => a.id === attachmentId);
  if (!mail || !att || !s.fileRoots.some((r) => r.id === target.rootId)) return null;
  const iso = now.toISOString();
  const file: FileNode = {
    id: uid("f"),
    rootId: target.rootId,
    parentId: target.parentId,
    name: uniqueName(s, target.rootId, target.parentId, att.name),
    kind: "file",
    mime: att.mime,
    size: att.size,
    createdAt: iso,
    modifiedAt: iso,
    modifiedBy: s.me,
    content: att.content,
    sourceMailId: mail.id,
  };
  s.files.push(file);
  return file;
}

// ---------------------------------------------------------------- Drucken

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Druckansicht einer Konversation (eigenständiges HTML; Druckdialog bietet auch „Als PDF speichern“) */
export function printableHtml(s: State, mails: MailMessage[]): string {
  const title = esc(stripPrefix(mails[0]?.subject ?? "") || tr("common.noSubject"));
  const list = (label: string, items: { name: string; email: string }[]) =>
    items.length ? `<tr><th>${label}</th><td>${esc(items.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join("; "))}</td></tr>` : "";
  const body = mails
    .map(
      (m) => tr("mail.articleTableTrThFrom", { esc: esc(m.from.name ? `${m.from.name} <${m.from.email}>` : m.from.email), esc2: esc(`${fmtDate(m.date, { weekday: true, year: true })} ${fmtTime(m.date)}`), list: list("An", m.to), list2: list("Cc", m.cc), esc3: esc(m.subject), value: m.attachments.length ? `<tr><th>Anlagen</th><td>${esc(m.attachments.map((a) => a.name).join("; "))}</td></tr>` : "", join: m.body.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("") }),
    )
    .join("<hr>");
  const who = senderOf(s, s.mailboxes.find((b) => b.ownerId === s.me)?.id ?? s.company.sharedMailboxId).name;
  return tr("mail.doctypeHtmlHtmlLangEn", { title, esc: esc(who), esc2: esc(fmtDate(new Date(), { year: true })), body });
}
