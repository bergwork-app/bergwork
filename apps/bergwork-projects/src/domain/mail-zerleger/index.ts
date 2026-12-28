// Mail-Zerleger (Spur Z): zerlegt eine Mail in eigenen Text, Signatur, Hinweis und eingebettete Nachrichten und baut
// daraus den Verlauf eines Threads. Rein, ohne DOM, wirft nie, linear in der Eingabelänge.
// Notiz: interne Notiz mail-zerleger (Abdeckung, Messungen, Grenzen).

import type { MailMessage } from "../types";
import { emlAusBytes, leseEml, wortDekodieren } from "./eml";
import { zerlegeIntern } from "./kern";
import { parseAdressen } from "./kopf";
import type { Eingebettet, Stil, Treffer, VerlaufEintrag, ZerlegeEingabe, Zerlegung } from "./types";
import { baueVerlauf as verlauf, ordneZu as zuordnen, threadTitel as titel } from "./verlauf";
import { parseZeit } from "./zeit";

export type * from "./types";

function leer(e: ZerlegeEingabe): Zerlegung {
  const text = typeof e?.text === "string" ? e.text : "";
  return {
    eigen: typeof e?.html === "string" ? { html: e.html, text } : { text },
    eingebettet: null,
    basis: "keine", // i18n-ignore (Kennung, kein UI-Text)
    diag: { stile: [], tiefe: 0, ms: 0 },
  };
}

/** Mail zerlegen; mit `html` wird das HTML zerlegt (Teile tragen dann `html` und `text`), sonst der Klartext */
export function zerlege(e: ZerlegeEingabe & { subject?: string }): Zerlegung {
  try {
    return zerlegeIntern(e ?? {}).z;
  } catch {
    return leer(e ?? {});
  }
}

/** flache Kette der eingebetteten Nachrichten, neueste (direkt zitierte) zuerst */
export function kette(z: Zerlegung): Eingebettet[] {
  const out: Eingebettet[] = [];
  let e = z?.eingebettet ?? null;
  while (e && out.length < 1000) {
    out.push(e);
    e = e.inhalt?.eingebettet ?? null;
  }
  return out;
}

/** eine eingebettete Nachricht einer bekannten zuordnen (Absender + Zeit mit Toleranz + Betreff ohne AW/WG + Textanfang) */
export function ordneZu(e: Eingebettet, kandidaten: MailMessage[], zerlegt: (m: MailMessage) => Zerlegung): Treffer | null {
  return zuordnen(e, kandidaten ?? [], zerlegt ?? zerlegeMail);
}

/** Verlauf eines Threads inkl. Zwischenmails; `alle` = alle sichtbaren Mails (für Hops über References/In-Reply-To) */
export function baueVerlauf(thread: MailMessage[], alle: MailMessage[], zerlegt: (m: MailMessage) => Zerlegung): VerlaufEintrag[] {
  return verlauf(thread ?? [], alle ?? [], zerlegt ?? zerlegeMail);
}

/** Betreff ohne AW:/WG:/RE:/FW:/Fwd:/Antw:/TR:/SV:/VS:/R:/I: … (mehrfach, alle gängigen Sprachen) */
export function threadTitel(subject: string): string {
  try {
    return titel(subject);
  } catch {
    return typeof subject === "string" ? subject.trim() : "";
  }
}

/**
 * Gleichwertig zum Splitter aus Spur N (`splitQuotedHtml`/`splitQuotedText`): eigener Teil (mit Signatur) und der
 * zitierte Verlauf ab der direkt eingebetteten Nachricht. HTML: Inhalt von <body>; reine Weiterleitung ohne eigenen
 * Text bleibt ganz (nichts verstecken).
 */
export function splitQuoted(e: ZerlegeEingabe): { own: string; quoted: string } {
  try {
    const r = zerlegeIntern(e ?? {});
    if (r.dok) {
      const d = r.dok;
      const inner = d.src.slice(d.bodyStart, Math.max(d.bodyStart, d.bodyEnd));
      if (r.schnitt === null || r.schnitt < d.bodyStart || r.schnitt > d.bodyEnd) return { own: inner, quoted: "" };
      const own = inner.slice(0, r.schnitt - d.bodyStart);
      const z = r.z;
      const ownText = [z.eigen.text, z.signatur?.text ?? "", z.hinweis?.text ?? ""].join("").trim();
      if (!ownText && !/<img\b/i.test(own)) return { own: inner, quoted: "" };
      return { own, quoted: inner.slice(r.schnitt - d.bodyStart) };
    }
    const text = r.text;
    if (r.schnitt === null) return { own: text, quoted: "" };
    const own = text.slice(0, r.schnitt).trimEnd();
    if (!own.trim()) return { own: text, quoted: "" };
    return { own, quoted: text.slice(r.schnitt).trim() };
  } catch {
    return { own: e?.html ?? e?.text ?? "", quoted: "" };
  }
}

// ---------------------------------------------------------------- Weiterleitung als Anlage (.eml)

/** als Anlage weitergeleitete Mail (.eml-Inhalt, Bytes als Zeichen 0–255 oder Text) als eingebettete Nachricht */
export function zerlegeEml(raw: string): Eingebettet | null {
  try {
    if (typeof raw !== "string" || !raw.trim()) return null;
    const m = leseEml(raw);
    const k = (n: string) => wortDekodieren(m.kopf.get(n) ?? "");
    const subject = k("subject");
    const roh = m.zeilen
      .filter(([n]) => /^(?:from|to|cc|date|subject)$/i.test(n))
      .map(([n, v]) => `${n}: ${wortDekodieren(v)}`)
      .join("\n");
    return {
      art: "anlage",
      stil: "unbekannt", // i18n-ignore (Kennung, kein UI-Text)
      kopf: {
        ...(k("from") ? { from: parseAdressen(k("from"))[0] } : {}),
        to: parseAdressen(k("to")),
        cc: parseAdressen(k("cc")),
        ...(k("date") ? { date: parseZeit(k("date")) } : {}),
        ...(subject ? { subject } : {}),
      },
      kopfRoh: roh,
      inhalt: zerlege({ html: m.html, text: m.text ?? "", subject }),
    };
  } catch {
    return null;
  }
}

/** wie zerlegeEml, für die Bytes einer .eml-Datei (z. B. aus dem Blob-Speicher) */
export function zerlegeEmlBytes(bytes: Uint8Array): Eingebettet | null {
  try {
    return zerlegeEml(emlAusBytes(bytes));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Zwischenspeicher je Nachricht

interface Gemerkt {
  html: string | undefined;
  quoted: boolean;
  body: string;
  anlagen: string;
  z: Zerlegung;
}
const MAX_GEMERKT = 3000;
const gemerkt = new Map<string, Gemerkt>();

const istEml = (a: MailMessage["attachments"][number]) => (a.mime === "message/rfc822" || /\.eml$/i.test(a.name)) && a.content?.type === "text";

/** Cache: zerlegt je Nachricht-ID + Inhaltsstand (HTML, Text, .eml-Anlagen) nur einmal */
export function zerlegeMail(m: MailMessage): Zerlegung {
  // `html` und `quoted` kommen mit Spur N in MailMessage; bis dahin strukturell lesen
  const html = (m as MailMessage & { html?: string })?.html;
  const quoted = (m as MailMessage & { quoted?: boolean })?.quoted === true;
  try {
    const atts = (m.attachments ?? []).filter(istEml);
    const anlagenKey = atts.map((a) => `${a.id}:${a.content?.type === "text" ? a.content.text.length : 0}`).join("|");
    const hit = gemerkt.get(m.id);
    if (hit && hit.html === html && hit.quoted === quoted && hit.body === m.body && hit.anlagen === anlagenKey) {
      gemerkt.delete(m.id);
      gemerkt.set(m.id, hit);
      return hit.z;
    }
    let z = zerlege({ html, text: m.body, subject: m.subject });
    // In berg:work geschriebene Antwort/Weiterleitung: `html` ist nur der eigene Teil, der Verlauf steht im Klartext
    // (`body` = eigener Text + Outlook-Kopf + Verlauf). Eigener Teil, Signatur, Hinweis aus dem HTML, die Kette aus dem Text.
    if (quoted && html && !z.eingebettet && m.body) {
      const t = zerlege({ text: m.body, subject: m.subject });
      if (t.eingebettet) z = { ...z, eingebettet: t.eingebettet, basis: t.basis, diag: { stile: t.diag.stile, tiefe: t.diag.tiefe, ms: z.diag.ms + t.diag.ms } };
    }
    const anlagen = atts.map((a) => (a.content?.type === "text" ? zerlegeEml(a.content.text) : null)).filter((x): x is Eingebettet => !!x);
    if (anlagen.length) {
      z.anlagen = anlagen;
      if (!z.eingebettet) {
        z.eingebettet = anlagen[0]!;
        z.diag.stile = [anlagen[0]!.stil, ...anlagen[0]!.inhalt.diag.stile];
        z.diag.tiefe = 1 + anlagen[0]!.inhalt.diag.tiefe;
      }
    }
    gemerkt.set(m.id, { html, quoted, body: m.body, anlagen: anlagenKey, z });
    if (gemerkt.size > MAX_GEMERKT) gemerkt.delete(gemerkt.keys().next().value!);
    return z;
  } catch {
    return leer({ html, text: m?.body ?? "" });
  }
}

// ---------------------------------------------------------------- Statistik ohne Inhalte

export interface Statistik {
  n: number;
  basis: Record<Zerlegung["basis"], number>;
  /** Stil der direkt eingebetteten Nachricht */
  stil: Partial<Record<Stil, number>>;
  /** Stil und Basis zusammen („outlook-de/struktur“) */
  stilBasis: Record<string, number>;
  /** alle Glieder der Ketten je Stil (wie `diag.stile`) */
  stile: Partial<Record<Stil, number>>;
  art: Record<Eingebettet["art"], number>;
  /** Kettentiefe 0, 1, 2, 3, 4, 5+ */
  tiefe: number[];
  tiefeMax: number;
  signatur: number;
  hinweis: number;
  msSumme: number;
  msMax: number;
}

/** zählt je Stil und Basis – ohne Namen, Adressen oder Text (für eine Protokollzeile) */
export function statistik(zs: Zerlegung[]): Statistik {
  const s: Statistik = { n: 0, basis: { struktur: 0, muster: 0, keine: 0 }, stil: {}, stilBasis: {}, stile: {}, art: { antwort: 0, weiterleitung: 0, anlage: 0 }, tiefe: [0, 0, 0, 0, 0, 0], tiefeMax: 0, signatur: 0, hinweis: 0, msSumme: 0, msMax: 0 };
  try {
    for (const z of zs ?? []) {
      if (!z) continue;
      s.n++;
      s.basis[z.basis] = (s.basis[z.basis] ?? 0) + 1;
      const e = z.eingebettet;
      if (e) {
        s.stil[e.stil] = (s.stil[e.stil] ?? 0) + 1;
        const k = `${e.stil}/${z.basis}`;
        s.stilBasis[k] = (s.stilBasis[k] ?? 0) + 1;
      }
      for (const g of kette(z)) {
        s.stile[g.stil] = (s.stile[g.stil] ?? 0) + 1;
        s.art[g.art] = (s.art[g.art] ?? 0) + 1;
      }
      const t = z.diag?.tiefe ?? 0;
      s.tiefe[Math.min(5, t)]!++;
      s.tiefeMax = Math.max(s.tiefeMax, t);
      if (z.signatur) s.signatur++;
      if (z.hinweis) s.hinweis++;
      const ms = z.diag?.ms ?? 0;
      s.msSumme += ms;
      s.msMax = Math.max(s.msMax, ms);
    }
    s.msSumme = Math.round(s.msSumme * 100) / 100;
  } catch {
    /* Statistik darf nie werfen */
  }
  return s;
}
