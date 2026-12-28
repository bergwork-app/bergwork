// Gespeicherte Mails (.msg aus Outlook, .eml) für die Vorschau: Kopf, Text bzw. HTML und Anhänge (Bytes – sie öffnen
// sich im selben Vorschau-Baustein). msgreader (Apache-2.0), postal-mime (MIT-0). Läuft im Worker; das HTML wird im
// Fenster mit derselben Positivliste wie Mails bereinigt (domain/mail-html.ts) und ohne Skripte angezeigt.

import { mailText } from "../../../domain/mail-text";

export interface MailPerson {
  name: string;
  address: string;
}

export interface MailFileAttachment {
  name: string;
  mime: string;
  data: Uint8Array;
  /** Content-ID (klein, ohne <>) für eingebettete Bilder */
  cid?: string;
  inline?: boolean;
}

export interface MailFileData {
  subject: string;
  from?: MailPerson;
  to: MailPerson[];
  cc: MailPerson[];
  date?: string;
  html?: string;
  text?: string;
  attachments: MailFileAttachment[];
  format: "msg" | "eml";
}

const cidOf = (s: string | undefined) => s?.trim().replace(/^<|>$/g, "").toLowerCase() || undefined;

export async function emlData(bytes: Uint8Array): Promise<MailFileData> {
  const { default: PostalMime } = await import("postal-mime");
  const mail = await PostalMime.parse(bytes, { attachmentEncoding: "arraybuffer" });
  const flat = (list: unknown): MailPerson[] =>
    ((list as { name: string; address?: string; group?: MailPerson[] }[] | undefined) ?? []).flatMap((a) => (a.group ? a.group : [{ name: a.name, address: a.address ?? "" }]));
  return {
    format: "eml",
    subject: mail.subject ?? "",
    from: mail.from && "address" in mail.from && mail.from.address ? { name: mail.from.name, address: mail.from.address } : undefined,
    to: flat(mail.to),
    cc: flat(mail.cc),
    date: mail.date ?? undefined,
    html: mail.html ?? undefined,
    text: mail.text != null ? mailText(mail.text) : undefined,
    attachments: mail.attachments.map((a, i) => ({
      name: a.filename ?? `${i + 1}.${a.mimeType.split("/")[1] ?? "bin"}`,
      mime: a.mimeType,
      data: a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content as ArrayBuffer),
      cid: cidOf(a.contentId),
      inline: a.disposition === "inline" || !!a.related,
    })),
  };
}

export async function msgData(bytes: Uint8Array): Promise<MailFileData> {
  // Codepage-Texte (ältere Nicht-Unicode-Mails) über den TextDecoder (iconv-shim.ts statt iconv-lite)
  const mod = (await import("@kenjiuno/msgreader")) as unknown as { default: typeof import("@kenjiuno/msgreader").default & { default?: typeof import("@kenjiuno/msgreader").default } };
  // CommonJS mit `exports.default`: je nach Bündler steckt die Klasse eine Ebene tiefer
  const MsgReader = mod.default.default ?? mod.default;
  const reader = new MsgReader(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  reader.parserConfig = { ansiEncoding: "windows-1252" };
  const d = reader.getFileData();
  if (d.error) throw new Error(d.error);
  const recipients = d.recipients ?? [];
  const person = (r: { name?: string; email?: string; smtpAddress?: string }): MailPerson => ({ name: r.name ?? "", address: r.smtpAddress ?? r.email ?? "" });
  let html = d.bodyHtml;
  // kodierung-ok: Codepage steht in der Mail (PR_INTERNET_CPID), nur Anzeige
  if (!html && d.html) html = new TextDecoder(d.internetCodepage === 65001 || !d.internetCodepage ? "utf-8" : "windows-1252").decode(d.html);
  let text = d.body;
  // Outlook legt das HTML oft nur ins komprimierte RTF (\fromhtml1) – zurückgewinnen, sonst Klartext
  if (!html && d.compressedRtf) {
    // still: RTF nicht lesbar: die Vorschau zeigt den Text ohne Formatierung
    const rtf = await (await import("./rtf")).compressedRtfContent(d.compressedRtf).catch(() => null);
    if (rtf?.html) html = rtf.html;
    else if (rtf?.text && !text?.trim()) text = rtf.text;
  }
  const attachments: MailFileAttachment[] = [];
  for (const a of d.attachments ?? []) {
    if (a.innerMsgContent) continue; // eingebettete Mail: Outlook-Objekt ohne eigene Datei
    try {
      const file = reader.getAttachment(a);
      attachments.push({ name: file.fileName || a.fileName || "", mime: a.attachMimeTag ?? "", data: file.content, cid: cidOf(a.pidContentId), inline: !!a.attachmentHidden });
    } catch {
      // nicht lesbarer Anhang: weglassen
    }
  }
  return {
    format: "msg",
    subject: d.subject ?? "",
    from: d.senderEmail || d.senderName ? { name: d.senderName ?? "", address: d.senderSmtpAddress ?? d.senderEmail ?? "" } : undefined,
    to: recipients.filter((r) => r.recipType !== "cc" && r.recipType !== "bcc").map(person),
    cc: recipients.filter((r) => r.recipType === "cc").map(person),
    date: d.messageDeliveryTime ?? d.clientSubmitTime ?? d.creationTime,
    html,
    text: text != null ? mailText(text) : undefined,
    attachments,
  };
}
