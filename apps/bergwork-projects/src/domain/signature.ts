// Mail-Signatur (Audit Mail #12, 20.11.2026; mit Links und Bildern seit 27.11.2026, #158). Outlook-Signaturen gibt
// Microsoft Graph nicht heraus (keine Schnittstelle, auch nicht für „Roaming-Signaturen“; EWS ist in Exchange Online
// abgeschaltet) – der übliche Weg anderer Mail-Programme: Signatur einmal im Programm eintragen bzw. aus Outlook
// einfügen (Strg+C/Strg+V behält Links, Bilder und Schrift, features/mail/RichEditor.tsx).
//
// Eigene Signatur je Postfach in der persönlichen Einrichtung (einstellungen.json, auf allen Geräten gleich):
// `signatures[id]` bleibt Klartext wie bis 0.1.41 (ältere Stände auf anderen Geräten lesen und schreiben ihn weiter),
// HTML mit Bildern als `cid:` und die Bilder selbst (Base64, verkleinert) stehen daneben in `signaturesRich[id]` mit dem
// Text, zu dem sie gehören. Ohne eigene ein Vorschlag aus Name, Position, Firma und Telefon.
//
// Im Entwurf steht die Signatur als `<div id="Signature">` (wie Outlook im Web) im eigenen Teil; ihre Bilder werden
// eingebettete Anhänge mit einer neuen cid je Entwurf (nie dieselbe wie ein Bild im zitierten Verlauf).

// Hier nur das Leichte (liegt im Startpfad über features/dnd/targets.tsx): Klartext und Bildschlüssel. Entwurf,
// Speichern und Signaturblock: domain/signature-draft.ts.

import type { Attachment, ID, State } from "./types";
import { personalSetupOf } from "./onboarding";
import { t } from "../i18n";

/** Eingebettetes Bild einer Signatur (Inhalt Base64, damit es auf jedem Gerät da ist) */
export interface SignatureImage {
  /** so im HTML als `cid:…` verwiesen */
  contentId: string;
  name: string;
  mime: string;
  /** Inhalt Base64 */
  data: string;
}

/** Gespeicherte Signatur: HTML (Links, Schrift, Bilder als cid) und ihre Bilder */
export interface RichSignature {
  html: string;
  images: SignatureImage[];
  /**
   * Klartext dazu, wie er beim Speichern in `signatures[id]` geschrieben wurde: Die HTML-Fassung gilt nur, solange beide
   * gleich sind (sonst hat ein älterer App-Stand den Text geändert)
   */
  text?: string;
}

/** Kennung des Signaturblocks im Entwurf (Outlook im Web nennt ihn genauso) */
export const SIGNATURE_ID = "Signature";

/** Vorschlag ohne eigene Signatur (Klartext) */
export function defaultSignature(s: State, mailboxId: ID): string {
  const box = s.mailboxes.find((b) => b.id === mailboxId);
  if (!box) return "";
  const greeting = t("mail.signatureGreeting");
  if (box.kind === "shared") return [greeting, s.company.name, box.address].filter(Boolean).join("\n");
  const p = s.people.find((x) => x.id === box.ownerId);
  if (!p) return "";
  const role = [p.title, s.company.name].filter((x) => x?.trim()).join(" · ");
  return [greeting, p.name, role, p.phone ? t("mail.phone", { phone: p.phone }).trim() : ""].filter(Boolean).join("\n");
}

/** Signatur als Klartext (steht so im Text des Entwurfs: Suche, Anhang-Hinweis, Vorlagen, Klartext-Mails) */
export function mailSignature(s: State, mailboxId: ID): string {
  const v = personalSetupOf(s).signatures?.[mailboxId];
  return typeof v === "string" ? v : defaultSignature(s, mailboxId);
}

/** Kurzer, stabiler Schlüssel aus dem Inhalt (FNV-1a) – gleiches Bild, gleicher Speicherschlüssel */
function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + text.length.toString(16);
}

/** Speicherschlüssel (domain/blobs.ts) eines Signaturbilds */
export const signatureBlobKey = (img: SignatureImage) => `sig-${hashOf(img.data)}`;

/** Inhalt (Base64) eines Signaturbilds über seinen Speicherschlüssel – auf Geräten, die es noch nicht gespeichert haben */
export function signatureImageData(s: State, key: string): { data: string; mime: string } | null {
  if (!key.startsWith("sig-")) return null;
  for (const v of Object.values(personalSetupOf(s).signaturesRich ?? {})) {
    const hit = v.images?.find((i) => signatureBlobKey(i) === key);
    if (hit) return { data: hit.data, mime: hit.mime };
  }
  return null;
}

/** Eingebettetes Bild aus der Signatur (zählt nicht als „schon etwas geschrieben“) */
export const isSignatureImage = (a: Attachment) => !!a.inline && a.content?.type === "blob" && a.content.key.startsWith("sig-");

/** Bilder einer Mail, die aus Signaturen stammen (für das Speichern auf dem Gerät) */
export function signatureImagesOf(s: State, atts: Attachment[]): { key: string; data: string; mime: string }[] {
  const out: { key: string; data: string; mime: string }[] = [];
  for (const a of atts) {
    if (!isSignatureImage(a)) continue;
    const key = (a.content as { key: string }).key;
    const got = signatureImageData(s, key);
    if (got && !out.some((o) => o.key === key)) out.push({ key, ...got });
  }
  return out;
}

/** Entwurfstext mit neuer Signatur: steht die alte am Ende, wird sie ersetzt, sonst bleibt der Text */
export function swapSignature(body: string, before: string, after: string): string {
  const old = before.trim();
  if (!old) return body;
  const at = body.lastIndexOf(old);
  return at >= 0 ? `${body.slice(0, at)}${after.trim()}${body.slice(at + old.length)}` : body;
}
