// Signatur im Entwurf und beim Speichern (#158): Signaturblock mit Bildern, Tauschen im Entwurf, Speichern samt
// Klartext. Leichter Teil (Typen, Klartext, Bildschlüssel): domain/signature.ts.

import type { Attachment, ID, State } from "./types";
import type { DraftInput } from "./mail-actions";
import { personalSetupOf, updatePersonalSetup } from "./onboarding";
import { cidsOf, htmlToText, newContentId, textToHtml } from "./mail-compose";
import { cidKey } from "./mail-html";
import { uid } from "./id";
import { defaultSignature, mailSignature, signatureBlobKey, SIGNATURE_ID, type RichSignature } from "./signature";

/** Größte gespeicherte Signatur (Zeichen samt Bildern) – einstellungen.json bleibt klein */
export const SIGNATURE_MAX = 600_000;

/** Klartext (älterer Stand) → Signatur ohne Bilder */
export const asRich = (text: string): RichSignature => ({ html: textToHtml(text), images: [], text });

/**
 * Eigene Signatur dieses Postfachs (undefined = keine eingetragen; leeres HTML = bewusst ohne Signatur): die HTML-Fassung,
 * solange sie zum Klartext gehört, sonst der Klartext (von einem älteren App-Stand geändert oder nur dort eingetragen)
 */
export function ownSignature(s: State, mailboxId: ID): RichSignature | undefined {
  const setup = personalSetupOf(s);
  const text = setup.signatures?.[mailboxId];
  if (typeof text !== "string") return undefined;
  const rich = setup.signaturesRich?.[mailboxId];
  return rich && rich.text === text ? { html: rich.html ?? "", images: rich.images ?? [], text } : asRich(text);
}

/** Signatur für neue Mails, Antworten und Weiterleitungen (eigene, sonst Vorschlag) */
export const richSignature = (s: State, mailboxId: ID): RichSignature => ownSignature(s, mailboxId) ?? { html: textToHtml(defaultSignature(s, mailboxId)), images: [] };

/** Leer bis auf Leerzeilen (kein Text, kein Bild)? */
const blank = (html: string) => !htmlToText(html).trim() && !/<img\b/i.test(html);

/**
 * Eigene Signatur speichern; `null` = zurück zum Vorschlag. Klartext immer in `signatures` (wie bis 0.1.41), HTML mit
 * Bildern daneben in `signaturesRich` – nur Bilder, die das HTML verweist; Leerzeilen am Rand weg. Klartext als Wert
 * (Schnittstelle) ersetzt die HTML-Fassung.
 */
export function setSignature(s: State, mailboxId: ID, value: RichSignature | string | null) {
  const texts = { ...(personalSetupOf(s).signatures ?? {}) };
  const rich = { ...(personalSetupOf(s).signaturesRich ?? {}) };
  delete rich[mailboxId];
  if (value === null) delete texts[mailboxId];
  else if (typeof value === "string") texts[mailboxId] = value.replace(/\s+$/, "");
  else {
    const html = blank(value.html) ? "" : trimHtml(value.html);
    const refs = cidsOf(html);
    const images = value.images.filter((i, n, all) => refs.has(cidKey(i.contentId)) && all.findIndex((x) => cidKey(x.contentId) === cidKey(i.contentId)) === n);
    const text = htmlToText(html);
    texts[mailboxId] = text;
    rich[mailboxId] = { html, images, text };
  }
  updatePersonalSetup(s, { signatures: texts, signaturesRich: rich });
}

/** Leerzeilen am Anfang und Ende (wie sie beim Einfügen aus Outlook mitkommen) */
function trimHtml(html: string): string {
  const empty = /^(\s|&nbsp;|<br\s*\/?>|<(div|p)>(\s|&nbsp;|<br\s*\/?>)*<\/(div|p)>)+/i;
  const emptyEnd = /(\s|&nbsp;|<br\s*\/?>|<(div|p)>(\s|&nbsp;|<br\s*\/?>)*<\/(div|p)>)+$/i;
  return html.replace(empty, "").replace(emptyEnd, "");
}

/** Gesamtgröße (Zeichen) einer Signatur samt Bildern */
export const signatureSize = (sig: RichSignature) => sig.html.length + sig.images.reduce((n, i) => n + i.data.length, 0);

const escAttr = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const escRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Signaturblock für einen Entwurf: HTML in `<div id="Signature">`, je Bild eine neue cid (eindeutig in dieser Mail) und
 * ein eingebetteter Anhang. `n0` = Zahl der schon eingebetteten Bilder (Name „image00n“ wie Outlook).
 */
export function signatureBlock(sig: RichSignature, n0 = 0): { html: string; attachments: Attachment[] } {
  if (blank(sig.html)) return { html: "", attachments: [] };
  let html = sig.html;
  const attachments: Attachment[] = [];
  const refs = cidsOf(html);
  for (const img of sig.images) {
    if (!refs.has(cidKey(img.contentId))) continue;
    const cid = newContentId(img.name, n0 + attachments.length + 1);
    html = html.replace(new RegExp(`(["'(\\s=])cid:${escRe(img.contentId)}(?=["')\\s>])`, "gi"), `$1cid:${escAttr(cid)}`);
    const size = Math.floor((img.data.length * 3) / 4);
    attachments.push({ id: uid("att"), name: img.name, mime: img.mime, size, inline: true, contentId: cid, content: { type: "blob", key: signatureBlobKey(img) } });
  }
  return { html: `<div id="${SIGNATURE_ID}">${html}</div>`, attachments };
}

/** Stelle des Signaturblocks im HTML (Anfang, Ende) – auch mit verschachtelten <div> darin; null = keiner */
export function findSignatureBlock(html: string): { start: number; end: number } | null {
  const open = new RegExp(`<div\\b[^>]*\\bid\\s*=\\s*["']?${SIGNATURE_ID}["'\\s>]`, "i").exec(html);
  if (!open) return null;
  const tag = /<(\/?)div\b[^>]*>/gi;
  tag.lastIndex = open.index;
  let depth = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return { start: open.index, end: m.index + m[0].length };
  }
  return { start: open.index, end: html.length };
}

/**
 * Neuer Entwurf (neue Mail, Antwort, Weiterleitung) mit der Signatur als HTML samt Bildern: Die Aufrufer setzen die
 * Signatur als Klartext ans Ende des eigenen Teils (`mailSignature`); hier wird sie im Editor-HTML durch den Block
 * ersetzt. Ohne Klartext (Signatur nur ein Bild) kommt der Block an das Ende eines sonst leeren Entwurfs.
 * Gespeicherte Entwürfe und Vorlagen (f{}) bleiben, wie sie sind.
 */
export function withRichSignature(s: State, input: DraftInput, plain = false): DraftInput {
  if (input.id || input.html === undefined || input.templateSource || findSignatureBlock(input.html)) return input;
  const block = editorSignature(s, input.mailboxId, plain, input.attachments.filter((a) => a.inline).length);
  if (!block.html) return input;
  const text = mailSignature(s, input.mailboxId).trim();
  let html: string | null = null;
  if (text) {
    const asHtml = textToHtml(text);
    const at = input.html.lastIndexOf(asHtml);
    if (at >= 0) html = `${input.html.slice(0, at)}${block.html}${input.html.slice(at + asHtml.length)}`;
  } else if (blank(input.html)) html = `${input.html}${block.html}`;
  if (html === null) return input;
  return { ...input, html, attachments: [...input.attachments, ...block.attachments] };
}

/**
 * Signatur im Entwurf tauschen (nach „Signatur bearbeiten“): Block ersetzen, sonst die alte Signatur als Klartext-HTML
 * (Entwürfe von vor dem Block). Liefert das neue HTML und die neuen Anhänge; null = Signatur steht nicht im Entwurf.
 */
export function swapRichSignature(html: string, before: string, after: RichSignature, n0 = 0): { html: string; attachments: Attachment[] } | null {
  const block = signatureBlock(after, n0);
  const at = findSignatureBlock(html);
  if (at) return { html: `${html.slice(0, at.start)}${block.html}${html.slice(at.end)}`, attachments: block.attachments };
  // bisher ohne Signatur: neue unter den eigenen Text
  if (!before.trim()) return block.html ? { html: appendSignature(html, block.html), attachments: block.attachments } : null;
  const old = textToHtml(before.trim());
  const i = html.lastIndexOf(old);
  if (i < 0) return null;
  return { html: `${html.slice(0, i)}${block.html}${html.slice(i + old.length)}`, attachments: block.attachments };
}


/**
 * Signaturblock, wie er im Editor steht und so beim Empfänger ankommt (#287): mit Formatierung und Bildern, beim
 * Klartext-Versand („Mails mit Formatierung“ aus, features/mail/sendMode.ts) nur der Text – die Bilder gingen dort nicht mit
 */
export function editorSignature(s: State, mailboxId: ID, plain: boolean, n0 = 0): { html: string; attachments: Attachment[] } {
  return signatureBlock(plain ? asRich(mailSignature(s, mailboxId)) : richSignature(s, mailboxId), n0);
}

/** Leerzeilen über der Signatur in einem neuen Entwurf (eigener Text kommt in die erste, wie Outlook) */
export const SIGNATURE_GAP = "<div><br></div><div><br></div>";

/** Entwurf ohne Signaturblock (eigener Teil) */
export function withoutSignature(html: string): string {
  const at = findSignatureBlock(html);
  return at ? `${html.slice(0, at.start)}${html.slice(at.end)}` : html;
}

/** Steht eine Signatur im Entwurf (Block mit Text oder Bild)? Ein leer gelöschter Block zählt nicht */
export function hasSignature(html: string): boolean {
  const at = findSignatureBlock(html);
  return !!at && !blank(html.slice(at.start, at.end));
}

/** Entwurf ohne leer gelöschten Signaturblock (bleibt im Editor stehen, wenn man nur ihren Inhalt löscht) */
export const withoutBlankSignature = (html: string) => (findSignatureBlock(html) && !hasSignature(html) ? withoutSignature(html) : html);

/** Text und Bilderzahl eines Signaturblocks – cid und Schreibweise des Editors zählen nicht */
const sigKey = (html: string) => `${htmlToText(html).replace(/\s+/g, " ").trim()}|${(html.match(/<img\b/gi) ?? []).length}`;

/**
 * Steht die Signatur unverändert im Entwurf (wie `inserted` eingesetzt)? Nur dann tauscht ein Absenderwechsel sie aus;
 * bearbeitet oder gelöscht bleibt, was im Editor steht. Hatte der bisherige Absender keine Signatur (`inserted` leer),
 * gilt der Entwurf als unverändert, solange niemand selbst einen Signaturblock eingefügt hat
 */
export function signatureUntouched(html: string, inserted: string): boolean {
  const was = findSignatureBlock(inserted);
  if (!was || blank(inserted.slice(was.start, was.end))) return !hasSignature(html);
  const at = findSignatureBlock(html);
  if (!at) return false;
  return sigKey(html.slice(at.start, at.end)) === sigKey(inserted.slice(was.start, was.end));
}

/**
 * Signaturblock unter den eigenen Text setzen (Entwurf ohne Block): leerer Entwurf bekommt die Leerzeilen davor, sonst
 * eine Leerzeile zwischen Text und Signatur
 */
export function appendSignature(html: string, block: string): string {
  if (!block) return html;
  const base = withoutSignature(html);
  if (!htmlToText(base).trim() && !/<img\b/i.test(base)) return `${SIGNATURE_GAP}${block}`;
  return /<div>\s*<br\s*\/?>\s*<\/div>\s*$/i.test(base) ? `${base}${block}` : `${base}<div><br></div>${block}`;
}

/** Signaturblock im Entwurf durch `block` ersetzen (leer = entfernen); null = kein Block im Entwurf */
export function replaceSignatureBlock(html: string, block: string): { html: string; removedCids: Set<string> } | null {
  const at = findSignatureBlock(html);
  if (!at) return null;
  return { html: `${html.slice(0, at.start)}${block}${html.slice(at.end)}`, removedCids: cidsOf(html.slice(at.start, at.end)) };
}

/**
 * Neues Antwortfeld mit der Signatur im Editor (#287, Rückmeldung 30.11.: ohne sichtbare Signatur ist unklar, was beim
 * Empfänger ankommt): Leerzeilen, darunter der Signaturblock wie Outlook; ihre Bilder
 * als eingebettete Anhänge. Was danach im Editor steht, wird gesendet – beim Senden kommt nichts dazu.
 */
export function signedDraft(s: State, input: DraftInput, plain: boolean): { input: DraftInput; html: string } {
  const block = editorSignature(s, input.mailboxId, plain, input.attachments.filter((a) => a.inline).length);
  if (!block.html) return { input, html: "" };
  return { input: { ...input, attachments: [...input.attachments, ...block.attachments] }, html: `${SIGNATURE_GAP}${block.html}` };
}
