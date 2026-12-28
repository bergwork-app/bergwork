// Mails als MIME (RFC 5322/2045): geteilte Projektmails liegen als .eml im Projektordner (`GET …/messages/{id}/$value`),
// Antworten auf geteilte Kopien gehen als MIME-Entwurf (`POST /me/messages`, Content-Type text/plain, Base64) – nur
// so lassen sich `In-Reply-To`/`References` setzen (JSON-Körper erlauben nur eigene X-Header). Bewusst klein:
// Text-Teil lesen (auch multipart, quoted-printable, Base64), Text-Mail schreiben.

import { mailText } from "../domain/mail-text";
import type { Address } from "../domain/types";
import { textToBase64 } from "./util";

export interface ParsedMime {
  headers: Record<string, string>;
  from?: Address;
  replyTo?: Address[];
  to: Address[];
  cc: Address[];
  subject: string;
  date?: string;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  body: string;
}

// kodierung-ok: nur Anzeige einer Mail (Text, Betreff); geschrieben wird nie aus dem Ergebnis
const utf8 = new TextDecoder();

/** Nur Anzeige: Zeichensatz aus der Kopfzeile (ISO-8859-1, windows-1252 …), unbekannt → UTF-8 */
function decoderFor(charset: string | undefined): TextDecoder {
  try {
    // kodierung-ok: nur Anzeige, Zeichensatz aus der Mail-Kopfzeile
    return charset ? new TextDecoder(charset.trim().replace(/^"|"$/g, "")) : utf8;
  } catch {
    return utf8;
  }
}

function bytesOfBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function decodeQp(text: string): Uint8Array {
  const clean = text.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (ch === "=" && /^[0-9A-F]{2}$/i.test(clean.slice(i + 1, i + 3))) {
      out.push(parseInt(clean.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(...new TextEncoder().encode(ch));
  }
  return Uint8Array.from(out);
}

/** RFC 2047 („=?UTF-8?B?…?=“, „=?UTF-8?Q?…?=“) */
export function decodeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=\s*(?==\?)?/g, (_m, cs: string, enc: string, data: string) => {
    try {
      return decoderFor(cs).decode(enc.toUpperCase() === "B" ? bytesOfBase64(data) : decodeQp(data.replace(/_/g, " ")));
    } catch {
      return data;
    }
  });
}

function splitHead(raw: string): { headers: Record<string, string>; body: string } {
  const text = raw.replace(/\r\n/g, "\n");
  const at = text.indexOf("\n\n");
  const head = at < 0 ? text : text.slice(0, at);
  const body = at < 0 ? "" : text.slice(at + 2);
  const headers: Record<string, string> = {};
  let last = "";
  for (const line of head.split("\n")) {
    if (/^[ \t]/.test(line) && last) headers[last] += ` ${line.trim()}`;
    else {
      const i = line.indexOf(":");
      if (i <= 0) continue;
      last = line.slice(0, i).trim().toLowerCase();
      headers[last] = line.slice(i + 1).trim();
    }
  }
  return { headers, body };
}

function partText(headers: Record<string, string>, body: string): string | null {
  const type = (headers["content-type"] ?? "text/plain").toLowerCase();
  const boundary = /boundary="?([^";]+)"?/i.exec(headers["content-type"] ?? "")?.[1];
  if (type.startsWith("multipart/") && boundary) {
    const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--"));
    let html: string | null = null;
    for (const p of parts) {
      const inner = splitHead(p.replace(/^\n/, ""));
      const t = (inner.headers["content-type"] ?? "text/plain").toLowerCase();
      if (/attachment/i.test(inner.headers["content-disposition"] ?? "")) continue;
      const text = partText(inner.headers, inner.body);
      if (text === null) continue;
      if (t.startsWith("text/html")) html ??= text;
      else return text;
    }
    return html;
  }
  if (!type.startsWith("text/")) return null;
  const enc = (headers["content-transfer-encoding"] ?? "").toLowerCase();
  const bytes = enc === "base64" ? bytesOfBase64(body) : enc === "quoted-printable" ? decodeQp(body) : new TextEncoder().encode(body);
  // 8bit-Teile stehen schon als Text da; base64/quoted-printable nach ihrem Zeichensatz
  const text = enc === "base64" || enc === "quoted-printable" ? decoderFor(/charset="?([^";]+)"?/i.exec(headers["content-type"] ?? "")?.[1]).decode(bytes) : body;
  return type.startsWith("text/html") ? text.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : text;
}

function addresses(value: string | undefined): Address[] {
  if (!value) return [];
  const out: Address[] = [];
  // Erst trennen, dann entschlüsseln: ein Komma im verschlüsselten Namen („Müller, Eva“) trennt keine Empfänger
  const sicher = value.replace(/=\?[^?]+\?[bBqQ]\?[^?]*\?=/g, (w) => w.replace(/,/g, "=2C"));
  for (const raw of sicher.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(raw);
    if (m) out.push({ name: decodeWords(m[1]!).trim(), email: m[2]!.trim() });
    else if (raw.trim()) out.push({ name: "", email: raw.trim() });
  }
  return out;
}

const ids = (value: string | undefined) => (value?.match(/<[^>]+>/g) ?? []).map((x) => x.trim());

export function parseMime(raw: string): ParsedMime {
  const { headers, body } = splitHead(raw);
  return {
    headers,
    from: addresses(headers.from)[0],
    replyTo: addresses(headers["reply-to"]),
    to: addresses(headers.to),
    cc: addresses(headers.cc),
    subject: decodeWords(headers.subject ?? ""),
    date: headers.date && !Number.isNaN(Date.parse(headers.date)) ? new Date(headers.date).toISOString() : undefined,
    messageId: ids(headers["message-id"])[0],
    inReplyTo: ids(headers["in-reply-to"])[0],
    references: ids(headers.references),
    body: mailText((partText(headers, body) ?? "").replace(/\r\n/g, "\n").trim()),
  };
}

const word = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${textToBase64(v)}?=`);
const addr = (a: Address) => (a.name ? `${word(a.name.includes(",") ? `"${a.name}"` : a.name)} <${a.email}>` : a.email);

/** Text-Mail als MIME (UTF-8, Base64-Körper) mit Antwort-Headern */
export function buildMime(m: { from: Address; to: Address[]; cc: Address[]; bcc?: Address[]; subject: string; body: string; date?: string; messageId?: string; inReplyTo?: string; references?: string[] }): string {
  const lines = [
    `From: ${addr(m.from)}`,
    m.to.length ? `To: ${m.to.map(addr).join(", ")}` : "",
    m.cc.length ? `Cc: ${m.cc.map(addr).join(", ")}` : "",
    m.bcc?.length ? `Bcc: ${m.bcc.map(addr).join(", ")}` : "",
    `Subject: ${word(m.subject)}`,
    m.date ? `Date: ${new Date(m.date).toUTCString()}` : "",
    m.messageId ? `Message-ID: ${m.messageId}` : "",
    m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}` : "",
    m.references?.length ? `References: ${m.references.join(" ")}` : "",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
  ].filter(Boolean);
  const b64 = textToBase64(m.body.replace(/\r?\n/g, "\r\n"));
  return `${lines.join("\r\n")}\r\n\r\n${b64.replace(/(.{76})/g, "$1\r\n")}\r\n`;
}

// ---------------------------------------------------------------- Anhänge aus einer .eml (geteilte Projektmails)

/** Bytes 1:1 als Zeichen (latin1): Kopfzeilen lesen, ohne den Körper umzukodieren */
const latin1 = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
};
const bytesOfLatin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

/** Dateiname eines Teils: `filename*=UTF-8''…` (RFC 2231, auch gestückelt), `filename="…"`, sonst `name=` aus dem Typ */
function partFileName(headers: Record<string, string>): string | null {
  // Kopfzeilen stehen als latin1 da: UTF-8-Namen ohne Kodierung (8bit) zurück in UTF-8 lesen
  const utf = (v: string) => {
    try {
      // kodierung-ok: nur der Dateiname aus der Kopfzeile (fatal: kein UTF-8 → unverändert), nie Dateiinhalt
      return /[\x80-\xff]/.test(v) ? new TextDecoder("utf-8", { fatal: true }).decode(bytesOfLatin1(v)) : v;
    } catch {
      return v;
    }
  };
  for (const h of [headers["content-disposition"] ?? "", headers["content-type"] ?? ""]) {
    const key = h === headers["content-type"] ? "name" : "filename";
    // RFC 2231: filename*=charset''%xx oder filename*0*=…; filename*1*=…
    const pieces = [...h.matchAll(new RegExp(`${key}\\*(\\d+)?\\*?=\\s*("?)([^";]*)\\2`, "gi"))];
    if (pieces.length) {
      const joined = pieces.sort((a, b) => Number(a[1] ?? 0) - Number(b[1] ?? 0)).map((p) => p[3]!).join("");
      const m = /^([^']*)'[^']*'(.*)$/.exec(joined);
      const cs = m?.[1] || "utf-8";
      const raw = m ? m[2]! : joined;
      try {
        const bytes = Uint8Array.from((raw.match(/%[0-9a-f]{2}|[^%]/gi) ?? []).map((x) => (x.length === 3 ? parseInt(x.slice(1), 16) : x.charCodeAt(0))));
        return decoderFor(cs).decode(bytes);
      } catch {
        return raw;
      }
    }
    const plain = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|([^;]+))`, "i").exec(h);
    if (plain) return decodeWords(utf((plain[1] ?? plain[2] ?? "").replace(/\\(.)/g, "$1").trim()));
  }
  return null;
}

/** Inhalt eines Teils als Bytes (base64, quoted-printable, sonst unverändert) */
function partBytes(headers: Record<string, string>, body: string): Uint8Array {
  const enc = (headers["content-transfer-encoding"] ?? "").toLowerCase();
  if (enc === "base64") return bytesOfBase64(body);
  if (enc === "quoted-printable") return Uint8Array.from(body.replace(/\r?\n$/, "").replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0) & 0xff);
  // 8bit/binary: Zeilenende vor der nächsten Grenze gehört zur Grenze
  return bytesOfLatin1(body.replace(/\r?\n$/, ""));
}

/** Alle Dateien einer Nachricht (auch in verschachtelten multipart-Teilen) mit Namen und Bytes */
export function mimeAttachments(raw: Uint8Array): { name: string; mime: string; bytes: Uint8Array }[] {
  const out: { name: string; mime: string; bytes: Uint8Array }[] = [];
  const walk = (text: string, depth: number) => {
    const at = text.search(/\r?\n\r?\n/);
    if (at < 0 || depth > 8) return;
    const sepLen = /^\r?\n\r?\n/.exec(text.slice(at))![0].length;
    const headers: Record<string, string> = {};
    let last = "";
    for (const line of text.slice(0, at).split(/\r?\n/)) {
      if (/^[ \t]/.test(line) && last) headers[last] += ` ${line.trim()}`;
      else {
        const i = line.indexOf(":");
        if (i <= 0) continue;
        last = line.slice(0, i).trim().toLowerCase();
        headers[last] = line.slice(i + 1).trim();
      }
    }
    const body = text.slice(at + sepLen);
    const type = (headers["content-type"] ?? "text/plain").toLowerCase();
    const boundary = /boundary="?([^";]+)"?/i.exec(headers["content-type"] ?? "")?.[1];
    if (type.startsWith("multipart/") && boundary) {
      const parts = body.split(`--${boundary}`).slice(1);
      for (const p of parts) {
        if (p.startsWith("--")) break;
        walk(p.replace(/^\r?\n/, ""), depth + 1);
      }
      return;
    }
    const name = partFileName(headers);
    if (name) out.push({ name, mime: type.split(";")[0]!.trim(), bytes: partBytes(headers, body) });
  };
  walk(latin1(raw), 0);
  return out;
}
