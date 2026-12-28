// Mails mit Formatierung und eingebetteten Bildern schreiben wie in Outlook (#177, #187): Der Verfasser bearbeitet nur
// den eigenen Teil (`MailMessage.html`, Bilder als `cid:`), der zitierte Verlauf der Antwort/Weiterleitung hängt
// unverändert darunter. In Microsoft 365 liefert createReply/createForward den Verlauf samt Kopf (Outlook-Marken
// `appendonsend`/`divRplyFwdMsg`); berg:work setzt seinen Teil davor, wie Outlook, statt den Text zu ersetzen.
// Ohne DOM (läuft auch in Node-Tests und im Abgleich).

import type { Attachment, MailMessage } from "./types";
import type { DraftInput } from "./mail-actions";
import { fmtDate, fmtTime } from "./dates";
import { t as tr } from "../i18n";
import { cidKey, cidRefs } from "./mail-html";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Klartext → HTML wie Outlook im Web (eine Zeile je <div>, Leerzeile als <div><br></div>) */
export function textToHtml(text: string): string {
  if (!text.trim()) return "";
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => (line.trim() ? `<div>${esc(line)}</div>` : "<div><br></div>"))
    .join("");
}

/** HTML → Klartext (Suche, Vorschau, Anhang-Hinweis, MIME-Text): Blöcke als Zeilen, Bilder fallen weg */
export function htmlToText(html: string): string {
  return decode(
    html
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<div>\s*<br\s*\/?>\s*<\/div>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h[1-6]|li|tr|blockquote|pre)\s*>/gi, "\n\n")
      .replace(/<\/div\s*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Kopf des zitierten Verlaufs wie Outlook (Von/Gesendet/An/Betreff) */
export function quoteHeader(m: MailMessage): string {
  return tr("mail.fromSentToSubject", { name: m.from.name, email: m.from.email, date: fmtDate(m.date, { weekday: true, year: true }), time: fmtTime(m.date), join: m.to.map((a) => a.name || a.email).join("; "), subject: m.subject });
}

/** Zitierter Verlauf als HTML (ohne Microsoft 365: Demo, geteilte Kopien) – mit Outlooks Marken */
export function quoteHtml(m: MailMessage, originalHtml?: string): string {
  return `${quoteHeadHtml(m)}${originalHtml ? bodyInner(originalHtml) : textToHtml(m.body)}`;
}

/** Kopf des Verlaufs wie Outlook (Marke, Trennlinie, Von/Gesendet/An/Betreff) – auch ohne `id` als Verlauf erkennbar */
export function quoteHeadHtml(m: MailMessage): string {
  const head = esc(quoteHeader(m)).replace(/\n/g, "<br>");
  return `<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" color="#000000" style="font-size:11pt">${head}</font><div>&nbsp;</div></div>`; // i18n-ignore (Outlook-HTML-Marken, kein UI-Text)
}

/** Inhalt von <body> (oder alles, wenn es keinen gibt) */
export function bodyInner(html: string): string {
  const m = /<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html);
  return m ? m[1]! : html;
}

/**
 * Wo der zitierte Verlauf beginnt (Index im HTML) – Outlook: `appendonsend`, `divRplyFwdMsg`, sonst die Trennlinie
 * über „Von:/From:“; Gmail: `gmail_quote`; Apple Mail/Thunderbird: `<blockquote type="cite">`. -1 = keiner.
 */
export function quoteStart(html: string): number {
  const marks = [
    /<div\b[^>]*\bid\s*=\s*["']?appendonsend\b/i,
    /<div\b[^>]*\bid\s*=\s*["']?divRplyFwdMsg\b/i,
    /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote\b/i,
    /<blockquote\b[^>]*\btype\s*=\s*["']?cite\b/i,
    /<div\b[^>]*\bid\s*=\s*["']?(?:mail-editor-reference-message-container|x_divRplyFwdMsg)\b/i,
  ];
  let at = -1;
  for (const re of marks) {
    const m = re.exec(html);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  // Outlook (Desktop): Trennlinie, dann „Von:“/„From:“ – ohne eigene Marke
  const hr = /<(?:hr\b[^>]*>|div\b[^>]*border-top:\s*solid[^>]*>)/gi;
  for (let m = hr.exec(html); m; m = hr.exec(html)) {
    if (at >= 0 && m.index >= at) break;
    const after = htmlToText(html.slice(m.index, m.index + 1200));
    if (/^\s*(Von|From|De|Da)\s*:/i.test(after)) {
      at = m.index;
      break;
    }
  }
  return at;
}

/** Eigener Teil und zitierter Verlauf einer HTML-Mail (für „…“ im Lesebereich) */
export function splitQuotedHtml(html: string): { own: string; quoted: string } {
  const inner = bodyInner(html);
  const at = quoteStart(inner);
  if (at < 0) return { own: inner, quoted: "" };
  const own = inner.slice(0, at);
  // Nur Verlauf ohne eigenen Text (z. B. reine Weiterleitung): nichts verstecken
  if (!htmlToText(own).trim() && !/<img\b/i.test(own)) return { own: inner, quoted: "" };
  return { own, quoted: inner.slice(at) };
}

/** Zitierter Verlauf als Text in eigenen Teil und Verlauf geteilt („Von: …“ nach einer Leerzeile) */
export function splitQuotedText(text: string): { own: string; quoted: string } {
  const at = text.search(/\n\s*\n\s*\n?(Von|From): /);
  return at > 0 ? { own: text.slice(0, at).trimEnd(), quoted: text.slice(at).trim() } : { own: text, quoted: "" };
}

/** Absender und Zeit aus dem Kopf eines zitierten Verlaufs (für „Weitergeleitete Nachricht von …“) */
export function quotedFrom(quotedText: string): { name: string; date?: string } | null {
  const text = htmlToText(quotedText.includes("<") ? quotedText : quotedText.replace(/&/g, "&amp;"));
  const from = /^\s*(?:Von|From)\s*:\s*(.+)$/im.exec(text)?.[1]?.trim();
  if (!from) return null;
  const date = /^\s*(?:Gesendet|Sent|Datum|Date)\s*:\s*(.+)$/im.exec(text)?.[1]?.trim();
  return { name: from.replace(/\s*<[^>]*>\s*$/, "").replace(/^"|"$/g, "") || from, date };
}

/**
 * Eigenen Teil vor den Verlauf eines Outlook-Entwurfs setzen (createReply/createForward, gespeicherter Entwurf): was vor
 * dem Verlauf stand (eigener Teil des letzten Speicherns), wird ersetzt; der Verlauf mit seinen cid-Bildern bleibt.
 * Ohne Verlauf im Entwurf: nur der eigene Teil.
 */
export function spliceOwn(draftHtml: string, own: string): string {
  const open = /<body\b[^>]*>/i.exec(draftHtml);
  const start = open ? open.index + open[0].length : 0;
  const closeAt = open ? draftHtml.search(/<\/body\s*>/i) : -1;
  const end = closeAt >= start ? closeAt : draftHtml.length;
  const inner = draftHtml.slice(start, end);
  const at = quoteStart(inner);
  const quoted = at >= 0 ? inner.slice(at) : "";
  const body = `${own}${quoted}`;
  return open ? `${draftHtml.slice(0, start)}${body}${draftHtml.slice(end)}` : wrapHtml(body);
}

/** Vollständiges Dokument wie Outlook es schreibt */
export const wrapHtml = (inner: string) => `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>${inner}</body></html>`;

/** Platzhalter (f{…}) nur im Text des HTML einsetzen, Werte maskiert */
export function resolveHtmlText(html: string, resolveText: (text: string) => string): string {
  return html.replace(/(^|>)([^<]+)/g, (_m, lead: string, text: string) => (text.includes("f{") ? `${lead}${esc(resolveText(decode(text)))}` : `${lead}${text}`));
}

/** cid-Verweise eines HTML (normalisiert) */
export const cidsOf = (html: string): Set<string> => new Set(cidRefs(html));

/** Eingebettete Bilder des eigenen Teils (Anhänge mit `contentId`, die das HTML verweist) */
export const inlineOf = (atts: Attachment[], html: string | undefined) => {
  if (!html) return [];
  const refs = cidsOf(html);
  return atts.filter((a) => a.inline && a.contentId && refs.has(cidKey(a.contentId)));
};

/** Neue cid für ein eingefügtes Bild (Outlook-Form „image001.png@01DA….“) */
export function newContentId(name: string, n: number): string {
  const ext = /\.(png|jpe?g|gif|webp|bmp)$/i.exec(name)?.[1]?.toLowerCase() ?? "png";
  const stamp = Date.now().toString(16).toUpperCase().padStart(12, "0");
  return `image${String(n).padStart(3, "0")}.${ext}@${stamp}.${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
}

/**
 * Entwurf für den Editor mit Bildern: Klartext (neue Mail, Antwort, alter Entwurf) wird HTML, der zitierte Verlauf
 * bleibt draußen (hängt eingeklappt darunter). Vorlagen-Entwürfe (f{}-Quelltext) bleiben Text.
 */
export function toRich(input: DraftInput, quoteText: string): DraftInput {
  if (input.html !== undefined || input.templateSource) return input;
  let own = input.body;
  if (input.quoted) {
    if (quoteText && own.endsWith(quoteText)) own = own.slice(0, own.length - quoteText.length);
    else if (quoteText) own = splitQuotedText(own).own;
    else return { ...input, quoted: undefined, html: textToHtml(own) };
  }
  return { ...input, html: textToHtml(own) || "", body: `${own}${input.quoted ? quoteText : ""}` };
}

