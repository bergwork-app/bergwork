// Offenes Schreibfenster und Abgleich: Das Fenster hält seinen eigenen Inhalt. Übernimmt der Abgleich inzwischen etwas aus Outlook in
// die gespeicherte Mail, darf das nächste Speichern es nicht mit dem älteren Inhalt des Fensters überschreiben. Darum gibt das Fenster
// mit, welchen Stand der Mail es kennt (`DraftInput.kennt`).

import type { Address, MailMessage } from "./types";
import { htmlToText } from "./mail-compose";

export interface Kenntnis {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  html?: string;
  attachments: string[];
}

export type Teil = "attachments" | "recipients" | "subject" | "text";
type Inhalt = Pick<MailMessage, "to" | "cc" | "subject" | "body" | "html" | "attachments"> & { bcc?: Address[] };

const key = (a: Pick<Address, "email">) => a.email.trim().toLowerCase();
const adressen = (l: readonly Address[] | undefined) => (l ?? []).map(key).sort();
const eng = (x: string) => x.replace(/\s+/g, "");
const gleich = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const kenntnisVon = (m: Inhalt): Kenntnis => ({ to: adressen(m.to), cc: adressen(m.cc), bcc: adressen(m.bcc), subject: m.subject, body: m.body, ...(m.html !== undefined ? { html: m.html } : {}), attachments: m.attachments.map((a) => a.id) });

/** derselbe Text? Klartext und seine Wandlung in HTML zählen gleich, Leerraum nicht */
const gleicherText = (k: Kenntnis, m: Inhalt) => (k.html !== undefined && m.html !== undefined ? k.html === m.html || eng(htmlToText(k.html)) + k.html.replace(/[^<]/g, "").length === eng(htmlToText(m.html)) + m.html.replace(/[^<]/g, "").length : eng(k.body) === eng(m.body));

/** Was steht in der gespeicherten Mail anders, als das Fenster es kennt? */
export function unbekannt(k: Kenntnis, m: Inhalt): Teil[] {
  const out: Teil[] = [];
  if (!gleich([...k.attachments].sort(), m.attachments.map((a) => a.id).sort())) out.push("attachments");
  if (!gleich(k.to, adressen(m.to)) || !gleich(k.cc, adressen(m.cc)) || !gleich(k.bcc, adressen(m.bcc))) out.push("recipients");
  if (k.subject !== m.subject) out.push("subject");
  if (!gleicherText(k, m)) out.push("text");
  return out;
}

function liste(kennt: readonly string[], fenster: Address[], mail: readonly Address[] | undefined): Address[] {
  const da = new Set(adressen(mail));
  const hat = new Set(fenster.map(key));
  return [...fenster.filter((a) => !kennt.includes(key(a)) || da.has(key(a))), ...(mail ?? []).filter((a) => !kennt.includes(key(a)) && !hat.has(key(a)))];
}

/** Inhalt des Fensters auf die gespeicherte Mail; `null` = Text (bzw. Betreff) auf beiden Seiten verschieden geändert */
export function zusammen<T extends Inhalt & { quoted?: boolean }>(k: Kenntnis, fenster: T, m: Inhalt & { quoted?: boolean }): T | null {
  const neu = unbekannt(k, m);
  if (!neu.length) return fenster;
  const eigenerText = !gleicherText(k, fenster);
  if (neu.includes("text") && eigenerText && eng(m.body) !== eng(fenster.body)) return null;
  if (neu.includes("subject") && fenster.subject !== k.subject && fenster.subject !== m.subject) return null;
  const out = { ...fenster, to: liste(k.to, fenster.to, m.to), cc: liste(k.cc, fenster.cc, m.cc), bcc: liste(k.bcc, fenster.bcc ?? [], m.bcc) };
  if (neu.includes("subject") && fenster.subject === k.subject) out.subject = m.subject;
  if (neu.includes("text") && !eigenerText) Object.assign(out, { body: m.body, html: m.html, quoted: m.quoted });
  const dort = new Set(m.attachments.map((a) => a.id));
  out.attachments = [...fenster.attachments.filter((a) => !k.attachments.includes(a.id) || dort.has(a.id)), ...m.attachments.filter((a) => !k.attachments.includes(a.id) && !fenster.attachments.some((b) => b.id === a.id))];
  return out;
}
