// Kleiner MIME-Leser für als Anlage weitergeleitete Mails (.eml, message/rfc822) und die Korpus-Prüfung: Kopfzeilen
// (RFC 5322, RFC 2047), multipart (auch verschachtelt), base64/quoted-printable, Zeichensatz je Teil. Nur Anzeige –
// geschrieben wird aus dem Ergebnis nie. Ohne DOM; linear in der Eingabelänge.

import { mailText } from "../mail-text";

export interface EmlTeil {
  mime: string;
  name?: string;
  /** roher Inhalt (Bytes als Zeichen 0–255) bei message/rfc822 */
  roh?: string;
}

export interface Eml {
  kopf: Map<string, string>;
  /** Kopfzeilen in Reihenfolge (Name wie geschrieben, Wert entfaltet) */
  zeilen: [string, string][];
  html?: string;
  text?: string;
  anlagen: EmlTeil[];
}

const MAX_TEILE = 200;

/** Zeichenkette mit Bytes (Codes 0–255) → Uint8Array; Zeichen > 255 werden UTF-8 */
function bytesVon(s: string): Uint8Array {
  let binaer = true;
  for (let i = 0; i < s.length; i++)
    if (s.charCodeAt(i) > 255) {
      binaer = false;
      break;
    }
  if (!binaer) return new TextEncoder().encode(s);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function decoder(charset: string | undefined): TextDecoder {
  const cs = (charset ?? "utf-8").trim().replace(/^["']|["']$/g, "").toLowerCase();
  try {
    // kodierung-ok: nur Anzeige einer eingebetteten Mail, Zeichensatz aus deren Kopfzeile
    return new TextDecoder(cs === "us-ascii" || cs === "ascii" ? "windows-1252" : cs, { fatal: false });
  } catch {
    // kodierung-ok: nur Anzeige, unbekannter Zeichensatz → UTF-8 mit Ersatzzeichen
    return new TextDecoder("utf-8", { fatal: false });
  }
}

const B64 = new Int16Array(128).fill(-1);
"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("").forEach((c, i) => (B64[c.charCodeAt(0)] = i));
B64["-".charCodeAt(0)] = 62;
B64["_".charCodeAt(0)] = 63;

function base64(s: string): Uint8Array {
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let n = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64[c]! : -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

function qp(s: string, wort = false): Uint8Array {
  const out = new Uint8Array(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 61 /* = */) {
      const h = s.slice(i + 1, i + 3);
      if (/^[0-9a-f]{2}$/i.test(h)) {
        out[n++] = parseInt(h, 16);
        i += 2;
        continue;
      }
      if (s[i + 1] === "\r" && s[i + 2] === "\n") {
        i += 2;
        continue;
      }
      if (s[i + 1] === "\n") {
        i += 1;
        continue;
      }
    }
    if (wort && c === 95) {
      out[n++] = 32;
      continue;
    }
    if (c > 255) {
      for (const b of new TextEncoder().encode(s[i]!)) out[n++] = b;
      continue;
    }
    out[n++] = c;
  }
  return out.subarray(0, n);
}

/** RFC 2047 („=?UTF-8?B?…?=“); Leerraum zwischen zwei kodierten Wörtern entfällt */
export function wortDekodieren(v: string): string {
  if (!v.includes("=?")) return roh8bit(v);
  return v
    .replace(/(\?=)\s+(=\?)/g, "$1$2")
    .replace(/=\?([^?\s]{1,40})\?([bBqQ])\?([^?\s]*)\?=/g, (_m, cs: string, enc: string, data: string) => {
      try {
        return decoder(cs.replace(/\*.*$/, "")).decode(enc.toUpperCase() === "B" ? base64(data) : qp(data, true));
      } catch {
        return data;
      }
    });
}

/** 8-Bit-Kopf (Bytes als Zeichen): als UTF-8 lesen, wenn gültig, sonst windows-1252 */
function roh8bit(v: string): string {
  if (!/[\x80-\xff]/.test(v) || /[^\x00-\xff]/.test(v)) return v;
  const b = bytesVon(v);
  try {
    // kodierung-ok: nur Anzeige eines Kopffelds ohne Zeichensatzangabe
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return decoder("windows-1252").decode(b);
  }
}

function kopfTeilen(raw: string): { zeilen: [string, string][]; body: string } {
  let at = raw.search(/\r?\n\r?\n/);
  let trenn = 2;
  if (at < 0) {
    at = raw.length;
    trenn = 0;
  } else if (raw[at] === "\r") trenn = raw[at + 2] === "\r" ? 4 : 3;
  const head = raw.slice(0, at);
  const body = raw.slice(Math.min(raw.length, at + trenn));
  const zeilen: [string, string][] = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && zeilen.length) zeilen[zeilen.length - 1]![1] += ` ${line.trim()}`;
    else {
      const i = line.indexOf(":");
      if (i <= 0 || i > 80) continue;
      zeilen.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
    if (zeilen.length > 500) break;
  }
  return { zeilen, body };
}

function param(v: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|;)\\s*${name}\\*?\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(v);
  if (!m) return undefined;
  const w = m[1] ?? m[2] ?? "";
  // RFC 2231: utf-8''Name%20mit%20Leerzeichen
  const r = /^([^']*)'[^']*'(.*)$/.exec(w);
  if (r) {
    try {
      return decoder(r[1] || "utf-8").decode(bytesVon(decodeURIComponent(r[2]!).replace(/[^\x00-\xff]/g, "?")));
    } catch {
      return r[2];
    }
  }
  return wortDekodieren(w);
}

function teilLesen(kopf: Map<string, string>, body: string, out: Eml, tiefe: number, zaehler: { n: number; binaer: boolean }): void {
  if (++zaehler.n > MAX_TEILE || tiefe > 12) return;
  const ct = kopf.get("content-type") ?? "text/plain";
  const typ = ct.split(";")[0]!.trim().toLowerCase();
  const disp = (kopf.get("content-disposition") ?? "").toLowerCase();
  const name = param(ct, "name") ?? param(kopf.get("content-disposition") ?? "", "filename");
  if (typ.startsWith("multipart/")) {
    const grenze = param(ct, "boundary");
    if (!grenze) return;
    const marke = `--${grenze}`;
    let pos = body.indexOf(marke);
    while (pos >= 0 && zaehler.n <= MAX_TEILE) {
      let start = pos + marke.length;
      if (body.startsWith("--", start)) break;
      const nl = body.indexOf("\n", start);
      if (nl < 0) break;
      start = nl + 1;
      const next = body.indexOf(marke, start);
      const stueck = body.slice(start, next < 0 ? body.length : next).replace(/\r?\n$/, "");
      const t = kopfTeilen(stueck);
      teilLesen(new Map(t.zeilen.map(([k, v]) => [k.toLowerCase(), v])), t.body, out, tiefe + 1, zaehler);
      pos = next;
    }
    return;
  }
  const enc = (kopf.get("content-transfer-encoding") ?? "").trim().toLowerCase();
  const bytes = () => (enc === "base64" ? base64(body) : enc === "quoted-printable" ? qp(body) : bytesVon(body));
  if (typ === "message/rfc822") {
    out.anlagen.push({ mime: typ, name, roh: enc === "base64" || enc === "quoted-printable" ? binaer(bytes()) : body });
    return;
  }
  if (typ === "text/html" || typ === "text/plain") {
    const anlage = disp.startsWith("attachment");
    if (anlage) {
      out.anlagen.push({ mime: typ, name });
      return;
    }
    // schon dekodierter Text (Zeichen > 255) bleibt, wie er ist; Bytes nach dem Zeichensatz des Teils
    const text = !zaehler.binaer && enc !== "base64" && enc !== "quoted-printable" ? body : decoder(param(ct, "charset")).decode(bytes());
    if (typ === "text/html") out.html ??= text;
    else out.text ??= mailText(text);
    return;
  }
  out.anlagen.push({ mime: typ, name });
}

function binaer(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** .eml lesen (Bytes als Zeichen 0–255 oder schon dekodierter Text) */
export function leseEml(raw: string): Eml {
  const t = kopfTeilen(raw);
  const kopf = new Map<string, string>();
  for (const [k, v] of t.zeilen) if (!kopf.has(k.toLowerCase())) kopf.set(k.toLowerCase(), v);
  const out: Eml = { kopf, zeilen: t.zeilen, anlagen: [] };
  teilLesen(kopf, t.body, out, 0, { n: 0, binaer: !/[^\x00-\xff]/.test(raw.length > 200000 ? raw.slice(0, 200000) : raw) });
  return out;
}

/** Bytes einer .eml-Datei → Zeichenkette für leseEml */
export const emlAusBytes = (b: Uint8Array) => binaer(b);
