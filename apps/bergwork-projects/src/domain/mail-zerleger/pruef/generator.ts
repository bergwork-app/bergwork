// Synthetischer Generator für den Zerleger (nicht im App-Bündel): Antworten und Weiterleitungen genau in den Formaten
// der gängigen Mail-Programme (Outlook Desktop/OWA/Mobil, Gmail, Apple Mail/iOS, Samsung, Thunderbird, GMX/web.de,
// T-Online, Yahoo, Lotus Notes, „-----Original Message-----“, „>“-Zitate), deutsch und englisch, HTML und Klartext,
// mit Signaturen, Rechtshinweisen, verschachtelt und gemischt. Die Wahrheit liefert der Generator mit.
// Namen und Adressen sind erfunden (example.com/.org/.net, beispiel.de); keine echten Bürodaten.
// i18n-ignore-start (Testdaten, kein UI-Text)

import type { Stil } from "../types";

export type ClientId = "outlook" | "owa" | "outlook-mobil" | "gmail" | "apple-mac" | "apple-ios" | "android" | "thunderbird" | "gmx" | "tonline" | "yahoo" | "lotus" | "exchange-alt" | "mutt";
export type Sprache = "de" | "en";
export type Format = "html" | "text";

export interface Person {
  name: string;
  email: string;
}

export interface WahrGlied {
  stil: Stil;
  art: "antwort" | "weiterleitung";
  from?: Person;
  to?: Person[];
  cc?: Person[];
  dateIso?: string;
  subject?: string;
  eigen: string;
}

export interface Fall {
  id: string;
  client: ClientId;
  format: Format;
  sprache: Sprache;
  eingabe: { html?: string; text?: string; subject: string };
  wahr: { eigen: string; signatur?: string; hinweis?: string; kette: WahrGlied[] };
}

// ---------------------------------------------------------------- Zufall

export function zufall(seed: number) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    r,
    int: (n: number) => Math.floor(r() * n),
    pick: <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!,
    chance: (p: number) => r() < p,
  };
}
type Rng = ReturnType<typeof zufall>;

// ---------------------------------------------------------------- Daten

const LEUTE: Person[] = [
  { name: "Max Mustermann", email: "max.mustermann@example.com" },
  { name: "Erika Musterfrau", email: "erika@beispiel.de" },
  { name: "Jan Beispiel", email: "jan.beispiel@example.org" },
  { name: "Lisa Probe", email: "l.probe@example.net" },
  { name: "Jürgen Weiß", email: "j.weiss@beispiel.de" },
  { name: "Özlem Yılmaz", email: "oezlem@example.com" },
  { name: "John Doe", email: "john.doe@example.com" },
  { name: "Jane Roe", email: "jane@example.org" },
  { name: "Peter Sample", email: "peter.sample@example.net" },
  { name: "Anna-Lena Groß", email: "al.gross@beispiel.de" },
  { name: "Tomás García", email: "tomas@example.es" },
  { name: "Marie Dupont", email: "marie.dupont@example.fr" },
];
const INTERN = new Set(["Erika Musterfrau", "Jürgen Weiß", "Anna-Lena Groß"]);
/** Outlook innerhalb derselben Organisation: „Nachname, Vorname“ ohne Adresse */
const internName = (p: Person) => {
  const t = p.name.split(" ");
  return `${t.slice(1).join(" ")}, ${t[0]}`;
};

const BETREFF: Record<Sprache, string[]> = {
  de: ["Angebot Fenster Bauteil B", "Termin nächste Woche", "Rechnung November", "Unterlagen Projekt Nord", "Frage zur Lieferung", "Protokoll Besprechung", "Änderung Ausführungsplanung", "Rückfrage Statik"],
  en: ["Quote for windows", "Meeting next week", "Invoice November", "Documents project north", "Question about delivery", "Minutes of the meeting", "Change request", "Follow-up"],
};

const SAETZE: Record<Sprache, string[]> = {
  de: [
    "vielen Dank für die schnelle Rückmeldung.",
    "anbei die überarbeitete Fassung.",
    "können wir den Termin auf Donnerstag verschieben?",
    "Von mir aus gerne, das passt.",
    "An alle: bitte bis Freitag melden.",
    "Termin: Montag, 23. November 2026 10:00 im Besprechungsraum.",
    "Am Montag schrieb ich Ihnen bereits:",
    "Bitte Abstand > 5 m einhalten.",
    "Die Lieferung kommt laut Spedition am 24.11. zwischen 8 und 10 Uhr.",
    "Gesendet habe ich die Pläne gestern per Post.",
    "Siehe unten.",
    "Ich melde mich morgen früh.",
    "Die Kosten liegen bei 12.400 € netto.",
    "Zur Info: https://www.example.com/unterlagen/plan.pdf",
    "1. Fenster prüfen\n2. Türen bestellen\n3. Termin abstimmen",
  ],
  en: [
    "thanks for the quick reply.",
    "please find the revised version attached.",
    "can we move the meeting to Thursday?",
    "From our side everything is ready.",
    "To do: send the drawings by Friday.",
    "Meeting: Monday, November 23, 2026 10:00 AM in room 2.",
    "On Monday I wrote to you:",
    "Keep a distance > 5 m please.",
    "Delivery is scheduled for Nov 24 between 8 and 10 am.",
    "Sent you the plans yesterday by mail.",
    "See below.",
    "I will get back to you tomorrow morning.",
    "The cost is $12,400 net.",
    "FYI: https://www.example.com/docs/plan.pdf",
    "- check windows\n- order doors\n- agree on date",
  ],
};
const ANREDE: Record<Sprache, string[]> = { de: ["Hallo {v},", "Guten Tag {v},", "Liebe {v},", "Hi {v},"], en: ["Hi {v},", "Hello {v},", "Dear {v},"] };
const GRUSS: Record<Sprache, string[]> = { de: ["Viele Grüße", "Mit freundlichen Grüßen", "Beste Grüße", "Gruß"], en: ["Best regards,", "Kind regards,", "Thanks,", "Cheers,"] };
const FIRMA = ["Muster GmbH", "Beispiel AG", "Probe & Partner KG", "Example Ltd."];
const HINWEIS: Record<Sprache, string> = {
  de: "Diese E-Mail enthält vertrauliche und/oder rechtlich geschützte Informationen. Wenn Sie nicht der richtige Adressat sind oder diese E-Mail irrtümlich erhalten haben, informieren Sie bitte sofort den Absender und vernichten Sie diese Mail. Das unerlaubte Kopieren sowie die unbefugte Weitergabe dieser Mail sind nicht gestattet.",
  en: "This e-mail and any attachments are confidential and intended solely for the addressee. If you have received this e-mail in error, please notify the sender immediately and delete it. Any unauthorized use, disclosure or copying is strictly prohibited.",
};
const MOBIL: Record<string, Record<Sprache, string>> = {
  ios: { de: "Von meinem iPhone gesendet", en: "Sent from my iPhone" },
  samsung: { de: "Von meinem Samsung Galaxy Smartphone gesendet.", en: "Sent from my Samsung Galaxy smartphone." },
  outlook: { de: "Outlook für iOS beziehen", en: "Get Outlook for iOS" },
  gmx: { de: "Gesendet mit der GMX Mail App", en: "Sent with the GMX Mail App" },
};

// ---------------------------------------------------------------- Datum

const WT: Record<Sprache, string[]> = { de: ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"], en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] };
const MO: Record<Sprache, string[]> = {
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};
const MO_KURZ_DE = ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."];
const WT_KURZ_DE = ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."];
const p2 = (n: number) => String(n).padStart(2, "0");

interface Wand {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  wt: number;
  off: number;
}
/** Wanduhr in der Zone des Programms (DE: MEZ/MESZ, EN: US-Ost) – Sommerzeit grob nach Monat */
function wand(utc: number, sprache: Sprache): Wand {
  const mon = new Date(utc).getUTCMonth() + 1;
  const sommer = mon >= 4 && mon <= 9;
  const off = sprache === "de" ? (sommer ? 120 : 60) : sommer ? -240 : -300;
  const d = new Date(utc + off * 60_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wt: d.getUTCDay(), off };
}
const offStr = (off: number, colon = true) => `${off < 0 ? "-" : "+"}${p2(Math.floor(Math.abs(off) / 60))}${colon ? ":" : ""}${p2(Math.abs(off) % 60)}`;
const isoWand = (w: Wand, sek: boolean, zone: boolean) => `${w.y}-${p2(w.m)}-${p2(w.d)}T${p2(w.h)}:${p2(w.mi)}${sek ? `:${p2(w.s)}` : ""}${zone ? offStr(w.off) : ""}`;
const h12 = (w: Wand) => `${w.h % 12 === 0 ? 12 : w.h % 12}:${p2(w.mi)}`;
const ampm = (w: Wand) => (w.h < 12 ? "AM" : "PM");
const zoneKurz = (w: Wand, sprache: Sprache) => (sprache === "de" ? (w.off === 120 ? "MESZ" : "MEZ") : w.off === -240 ? "EDT" : "EST");

// ---------------------------------------------------------------- HTML-Hilfen

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const adr = (p: Person) => `${p.name} <${p.email}>`;
const adrHtml = (p: Person) => `${esc(p.name)} &lt;<a href="mailto:${p.email}">${p.email}</a>&gt;`;

type Absatzform = "mso" | "div" | "br" | "p" | "auto";
function htmlAbsaetze(text: string, form: Absatzform): string {
  const zeilen = text.split("\n");
  if (form === "br") return `<div dir="ltr">${zeilen.map((z) => (z ? esc(z) : "")).join("<br>")}</div>`;
  if (form === "p") return text.split("\n\n").map((a) => `<p>${a.split("\n").map(esc).join("<br>\n")}</p>`).join("\n");
  return zeilen
    .map((z) => {
      if (form === "mso") return z ? `<p class="MsoNormal">${esc(z)}<o:p></o:p></p>` : `<p class="MsoNormal"><o:p>&nbsp;</o:p></p>`;
      if (form === "auto") return z ? `<div dir="auto">${esc(z)}</div>` : `<div dir="auto"><br></div>`;
      return z ? `<div>${esc(z)}</div>` : `<div><br></div>`;
    })
    .join("");
}
const textZuHtml = (t: string) => t.split("\n").map((z) => (z ? `<div>${esc(z)}</div>` : "<div><br></div>")).join("");
const zitieren = (t: string, mitLeer = true) => t.split("\n").map((z) => (z || !mitLeer ? `> ${z}` : ">")).join("\n");

// ---------------------------------------------------------------- Nachricht

interface Nachricht {
  von: Person;
  an: Person[];
  cc: Person[];
  utc: number;
  betreff: string;
  /** eigener Text (Wahrheit) */
  eigen: string;
  signatur?: string;
  sigForm?: "trenner" | "kontakt" | "mobil" | "struktur";
  hinweis?: string;
}

function erzeugeNachricht(rng: Rng, sprache: Sprache, von: Person, an: Person[], cc: Person[], utc: number, betreff: string, client: ClientId): Nachricht {
  const absaetze: string[] = [];
  const v = an[0]?.name.split(" ")[0] ?? "zusammen";
  if (rng.chance(0.8)) absaetze.push(rng.pick(ANREDE[sprache]).replace("{v}", v));
  const n = 1 + rng.int(3);
  for (let i = 0; i < n; i++) {
    let a = rng.pick(SAETZE[sprache]);
    if (rng.chance(0.4)) a += ` ${rng.pick(SAETZE[sprache])}`;
    absaetze.push(a.charAt(0).toUpperCase() + a.slice(1));
  }
  const m: Nachricht = { von, an, cc, utc, betreff, eigen: "" };
  const name = von.name;
  const vorname = name.split(" ")[0]!;
  const kontakt = [name, rng.pick(FIRMA), `Tel. +49 ${30 + rng.int(60)} ${100000 + rng.int(899999)}`, `${von.email}`, "www.example.com"].slice(0, 3 + rng.int(3)).join("\n");
  const sig = rng.int(10);
  const mobil = client === "apple-ios" ? "ios" : client === "android" ? "samsung" : client === "outlook-mobil" ? "outlook" : null;
  if (mobil) {
    m.signatur = MOBIL[mobil]![sprache];
    m.sigForm = "mobil";
    if (rng.chance(0.5)) absaetze.push(`${rng.pick(GRUSS[sprache])}\n${vorname}`);
  } else if (sig < 3) {
    absaetze.push(`${rng.pick(GRUSS[sprache])}\n${vorname}`);
  } else if (sig < 5) {
    absaetze.push(`${rng.pick(GRUSS[sprache])}\n${vorname}`);
    m.signatur = `-- \n${kontakt}`;
    m.sigForm = "trenner";
  } else if (sig < 8) {
    // Gruß, dann der Signaturblock (Name gehört zur Signatur, wenn keine Leerzeile dazwischen steht)
    if (rng.chance(0.5)) {
      absaetze.push(rng.pick(GRUSS[sprache]));
      m.signatur = kontakt;
    } else {
      absaetze.push(`${rng.pick(GRUSS[sprache])}\n${vorname}`);
      m.signatur = kontakt;
    }
    m.sigForm = "kontakt";
  } else if (sig < 9 && (client === "gmail" || client === "owa" || client === "thunderbird")) {
    absaetze.push(rng.pick(GRUSS[sprache]));
    m.signatur = client === "owa" ? kontakt : `-- \n${kontakt}`;
    m.sigForm = "struktur";
  }
  m.eigen = absaetze.join("\n\n");
  if (m.signatur && rng.chance(0.25)) m.hinweis = HINWEIS[sprache];
  return m;
}

// ---------------------------------------------------------------- Programme

interface Spec {
  stil: (s: Sprache) => Stil;
  formate: Format[];
  weiter: boolean;
}
export const CLIENTS: Record<ClientId, Spec> = {
  outlook: { stil: (s) => (s === "de" ? "outlook-de" : "outlook-en"), formate: ["html", "text"], weiter: true },
  owa: { stil: (s) => (s === "de" ? "outlook-de" : "outlook-en"), formate: ["html", "text"], weiter: true },
  "outlook-mobil": { stil: () => "outlook-mobil", formate: ["html", "text"], weiter: true },
  gmail: { stil: () => "gmail", formate: ["html", "text"], weiter: true },
  "apple-mac": { stil: () => "apple", formate: ["html", "text"], weiter: true },
  "apple-ios": { stil: () => "apple", formate: ["html", "text"], weiter: true },
  android: { stil: () => "android", formate: ["html", "text"], weiter: true },
  thunderbird: { stil: () => "thunderbird", formate: ["html", "text"], weiter: true },
  gmx: { stil: () => "gmx-webde", formate: ["html", "text"], weiter: false },
  tonline: { stil: () => "gmx-webde", formate: ["text"], weiter: false },
  yahoo: { stil: () => "yahoo", formate: ["html", "text"], weiter: true },
  lotus: { stil: () => "lotus", formate: ["text"], weiter: true },
  "exchange-alt": { stil: () => "exchange-alt", formate: ["text"], weiter: false },
  mutt: { stil: () => "gt-zitat", formate: ["text"], weiter: false },
};

interface Gerendert {
  html?: string;
  text: string;
}

interface Kopfdruck {
  from?: Person;
  to?: Person[];
  cc?: Person[];
  dateIso?: string;
  subject?: string;
}

/** Name/Adresse so, wie das Programm sie in den Kopf schreibt */
function personImKopf(p: Person, client: ClientId): Person {
  if ((client === "outlook" || client === "owa" || client === "exchange-alt") && INTERN.has(p.name)) return { name: internName(p), email: "" };
  if (client === "lotus") return { name: `${p.name}/ORG/DE@ORG`, email: "" };
  return p;
}
/** was der Zerleger daraus lesen soll: Lotus-Notes-Namen ohne Hierarchie und Notes-Domäne */
function personWahr(p: Person, client: ClientId): Person {
  return client === "lotus" ? { name: p.name, email: "" } : personImKopf(p, client);
}
const liste = (ps: Person[], client: ClientId, html: boolean, trenner: string) =>
  ps
    .map((p) => {
      const q = personImKopf(p, client);
      if (!q.email) return html ? esc(q.name) : q.name;
      return html ? adrHtml(q) : adr(q);
    })
    .join(trenner);

/** Text des eigenen Teils mit Signatur und Hinweis, je nach Programm */
function eigenerTeil(m: Nachricht, client: ClientId, format: Format): Gerendert {
  const sigText = m.signatur ? `\n\n${m.signatur}` : "";
  const hin = m.hinweis ? `\n\n${m.hinweis}` : "";
  const text = `${m.eigen}${sigText}${hin}`;
  if (format === "text") return { text };
  const form: Absatzform = client === "outlook" ? "mso" : client === "gmail" ? "br" : client === "thunderbird" ? "p" : client === "apple-ios" || client === "android" || client === "outlook-mobil" ? "auto" : "div";
  let sigHtml = m.signatur ? htmlAbsaetze(m.signatur, form) : "";
  if (m.sigForm === "struktur") {
    if (client === "gmail") sigHtml = `<br><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">${htmlAbsaetze(m.signatur!.replace(/^-- \n/, ""), "br")}</div>`;
    if (client === "owa") sigHtml = `<div id="Signature">${htmlAbsaetze(m.signatur!, "div")}</div>`;
    if (client === "thunderbird") sigHtml = `<div class="moz-signature">${m.signatur!.split("\n").map(esc).join("<br>\n")}</div>`;
  }
  if (m.sigForm === "mobil" && client === "outlook-mobil") sigHtml = `<div dir="auto"><br></div><div id="ms-outlook-mobile-signature" dir="auto"><div dir="auto">${esc(m.signatur!)}</div></div>`;
  if (m.sigForm === "mobil" && client === "android") sigHtml = `<div dir="auto"><br></div><div id="composer_signature" dir="auto"><div style="font-size:85%;color:#575757" dir="auto">${esc(m.signatur!)}</div></div>`;
  if (m.sigForm === "mobil" && client === "apple-ios") sigHtml = `<div dir="ltr"><br></div><div dir="ltr" id="AppleMailSignature">${esc(m.signatur!)}</div>`;
  const leer = form === "mso" ? `<p class="MsoNormal"><o:p>&nbsp;</o:p></p>` : form === "br" ? "<br>" : form === "p" ? "" : "<div><br></div>";
  const html = `${htmlAbsaetze(m.eigen, form)}${sigHtml ? leer + sigHtml : ""}${m.hinweis ? leer + htmlAbsaetze(m.hinweis, form) : ""}`;
  return { html, text };
}

/** Kopf/Zitatkopf und Zitat einer Antwort bzw. Weiterleitung im Stil des Programms */
function rendere(m: Nachricht, prev: { m: Nachricht; g: Gerendert } | null, client: ClientId, sprache: Sprache, format: Format, art: "antwort" | "weiterleitung", rng: Rng): { g: Gerendert; kopf: Kopfdruck } {
  const own = eigenerTeil(m, client, format);
  const html = format === "html";
  if (!prev) return { g: html ? { html: own.html!, text: own.text } : { text: own.text }, kopf: {} };
  const p = prev.m;
  const w = wand(p.utc, sprache);
  const de = sprache === "de";
  const prevHtml = prev.g.html ?? textZuHtml(prev.g.text);
  const prevText = prev.g.text;
  const k: Kopfdruck = {};
  let quoteHtml = "";
  let quoteText = "";
  const vonK = personImKopf(p.von, client);
  const outlookKopf = (sek: boolean) => {
    const datum = de ? `${WT.de[w.wt]}, ${w.d}. ${MO.de[w.m - 1]} ${w.y} ${p2(w.h)}:${p2(w.mi)}${sek ? `:${p2(w.s)}` : ""}` : `${WT.en[w.wt]}, ${MO.en[w.m - 1]} ${w.d}, ${w.y} ${h12(w)}${sek ? `:${p2(w.s)}` : ""} ${ampm(w)}`;
    k.from = vonK;
    k.to = p.an.map((x) => personImKopf(x, client));
    k.cc = p.cc.map((x) => personImKopf(x, client));
    k.dateIso = isoWand(w, sek, false);
    k.subject = p.betreff;
    const L = de ? ["Von", "Gesendet", "An", "Cc", "Betreff"] : ["From", "Sent", "To", "Cc", "Subject"];
    return { L, datum };
  };
  switch (client) {
    case "outlook":
    case "owa":
    case "outlook-mobil":
    case "exchange-alt": {
      const mobil = client === "outlook-mobil";
      const { L, datum } = outlookKopf(mobil || (client === "owa" && rng.chance(0.3)));
      const ccT = p.cc.length ? liste(p.cc, client, false, "; ") : "";
      if (html) {
        const zeile = (a: string, b: string) => `<b>${a}:</b> ${b}`;
        const zeilen = [zeile(L[0]!, vonK.email ? adrHtml(vonK) : esc(vonK.name)), zeile(L[1]!, datum), zeile(L[2]!, liste(p.an, client, true, "; ")), ...(p.cc.length ? [zeile(L[3]!, liste(p.cc, client, true, "; "))] : []), zeile(L[4]!, esc(p.betreff))];
        if (client === "outlook") quoteHtml = `<p class="MsoNormal"><o:p>&nbsp;</o:p></p><div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b><span lang="DE">${L[0]}:</span></b><span lang="DE"> ${zeilen[0]!.replace(/^<b>[^<]*<\/b> /, "")}<br>${zeilen.slice(1).join("<br>")}<o:p></o:p></span></p></div></div><p class="MsoNormal"><o:p>&nbsp;</o:p></p>${prevHtml}`;
        else if (client === "owa") quoteHtml = `<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000">${zeilen.join("<br>")}</font><div>&nbsp;</div></div>${prevHtml}`;
        else quoteHtml = `<div id="ms-outlook-mobile-body-separator-line" dir="auto"><hr style="display:inline-block;width:98%" tabindex="-1"></div><div id="mail-editor-reference-message-container" dir="auto"><div class="ms-outlook-mobile-reference-message skipProofing"><div style="text-align:left;padding:3.0pt 0cm 0cm 0cm;border-width:1pt medium medium;border-style:solid none none;border-color:rgb(181,196,223) currentcolor currentcolor;font-family:Aptos"><b>${L[0]}: </b>${zeilen[0]!.replace(/^<b>[^<]*<\/b> /, "")}<br>${zeilen.slice(1).map((z) => z.replace(/:<\/b> /, ": </b>")).join("<br>")}<br><br></div>${prevHtml}</div></div>`;
      }
      const vonT = vonK.email ? (client === "exchange-alt" || (client === "outlook" && rng.chance(0.3)) ? `${vonK.name} [mailto:${vonK.email}]` : adr(vonK)) : vonK.name;
      const block = `${L[0]}: ${vonT}\n${L[1]}: ${datum}\n${L[2]}: ${liste(p.an, client, false, "; ")}\n${ccT ? `${L[3]}: ${ccT}\n` : ""}${L[4]}: ${p.betreff}`;
      const trenn = client === "exchange-alt" ? (de ? "-----Ursprüngliche Nachricht-----\n" : "-----Original Message-----\n") : client === "owa" || client === "outlook-mobil" ? "________________________________\n" : "";
      quoteText = `${trenn}${block}\n\n${prevText}`;
      break;
    }
    case "gmail": {
      const datum = de ? `${WT_KURZ_DE[w.wt]}, ${w.d}. ${MO_KURZ_DE[w.m - 1]} ${w.y} um ${p2(w.h)}:${p2(w.mi)}` : `${WT.en[w.wt]!.slice(0, 3)}, ${MO.en[w.m - 1]!.slice(0, 3)} ${w.d}, ${w.y} at ${h12(w)} ${ampm(w)}`;
      k.from = p.von;
      k.dateIso = isoWand(w, false, false);
      if (art === "weiterleitung") {
        k.to = p.an;
        k.cc = p.cc;
        k.subject = p.betreff;
        const L = de ? ["Von", "Date", "Subject", "To", "Cc"] : ["From", "Date", "Subject", "To", "Cc"];
        const intro = "---------- Forwarded message ---------";
        const toH = p.an.map((x) => `${esc(x.name)} &lt;<a href="mailto:${x.email}">${x.email}</a>&gt;`).join(", ");
        quoteHtml = `<br><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${intro}<br>${L[0]}: <strong class="gmail_sendername" dir="auto">${esc(p.von.name)}</strong> <span dir="auto">&lt;<a href="mailto:${p.von.email}">${p.von.email}</a>&gt;</span><br>${L[1]}: ${datum}${de ? " Uhr" : ""}<br>${L[2]}: ${esc(p.betreff)}<br>${L[3]}: ${toH}<br>${p.cc.length ? `${L[4]}: ${p.cc.map((x) => esc(adr(x))).join(", ")}<br>` : ""}</div><br><br>${prevHtml}</div>`;
        quoteText = `${intro}\n${L[0]}: ${adr(p.von)}\n${L[1]}: ${datum}${de ? " Uhr" : ""}\n${L[2]}: ${p.betreff}\n${L[3]}: ${p.an.map(adr).join(", ")}\n${p.cc.length ? `${L[4]}: ${p.cc.map(adr).join(", ")}\n` : ""}\n\n${prevText}`;
      } else {
        const attr = de ? `Am ${datum} Uhr schrieb ${p.von.name} <${p.von.email}>:` : `On ${datum} ${p.von.name} <${p.von.email}> wrote:`;
        quoteHtml = `<br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${esc(attr)}<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">${prevHtml}</blockquote></div>`;
        // Gmail bricht lange Zitatköpfe im Klartext um
        const attrT = attr.length > 76 && rng.chance(0.5) ? attr.replace(/ <([^>]+)>/, " <\n$1>") : attr;
        quoteText = `${attrT}\n\n${zitieren(prevText)}`;
      }
      break;
    }
    case "apple-mac":
    case "apple-ios": {
      k.from = p.von;
      if (art === "weiterleitung") {
        const datum = de ? `${w.d}. ${MO.de[w.m - 1]} ${w.y} um ${p2(w.h)}:${p2(w.mi)}:${p2(w.s)} ${zoneKurz(w, sprache)}` : `${MO.en[w.m - 1]} ${w.d}, ${w.y} at ${h12(w)}:${p2(w.s)} ${ampm(w)} ${zoneKurz(w, sprache)}`;
        k.to = p.an;
        k.cc = p.cc;
        k.subject = p.betreff;
        k.dateIso = isoWand(w, true, true);
        const L = de ? ["Von", "Betreff", "Datum", "An", "Kopie"] : ["From", "Subject", "Date", "To", "Cc"];
        const intro = de ? "Anfang der weitergeleiteten Nachricht:" : "Begin forwarded message:";
        const zeile = (a: string, b: string) => `<div style="margin-top: 0px; margin-right: 0px; margin-bottom: 0px; margin-left: 0px;"><span style="font-family: -webkit-system-font, Helvetica Neue, Helvetica, sans-serif; color:rgba(0, 0, 0, 1.0);"><b>${a}: </b></span><span style="font-family: -webkit-system-font, Helvetica Neue, Helvetica, sans-serif;">${b}<br></span></div>`;
        quoteHtml = `<div><br><blockquote type="cite"><div>${intro}</div><br class="Apple-interchange-newline">${zeile(L[0]!, adrHtml(p.von))}${zeile(L[1]!, `<b>${esc(p.betreff)}</b>`)}${zeile(L[2]!, datum)}${zeile(L[3]!, p.an.map(adrHtml).join(", "))}${p.cc.length ? zeile(L[4]!, p.cc.map(adrHtml).join(", ")) : ""}<br><div>${prevHtml}</div></blockquote></div>`;
        quoteText = `${intro}\n\n${L[0]}: ${adr(p.von)}\n${L[1]}: ${p.betreff}\n${L[2]}: ${datum}\n${L[3]}: ${p.an.map(adr).join(", ")}\n${p.cc.length ? `${L[4]}: ${p.cc.map(adr).join(", ")}\n` : ""}\n${prevText}`;
      } else {
        const datum = de ? `${p2(w.d)}.${p2(w.m)}.${w.y} um ${p2(w.h)}:${p2(w.mi)}` : `${MO.en[w.m - 1]!.slice(0, 3)} ${w.d}, ${w.y}, at ${h12(w)} ${ampm(w)}`;
        k.dateIso = isoWand(w, false, false);
        const attr = de ? `Am ${datum} schrieb ${p.von.name} <${p.von.email}>:` : `On ${datum}, ${p.von.name} <${p.von.email}> wrote:`;
        if (client === "apple-ios") {
          quoteHtml = `<div dir="ltr"><br><blockquote type="cite">${esc(attr)}<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">${prevHtml}</div></blockquote>`;
          quoteText = `${zitieren(`${attr}\n\n${prevText}`)}`;
        } else {
          quoteHtml = `<div><br><blockquote type="cite"><div>${esc(attr)}</div><br class="Apple-interchange-newline"><div>${prevHtml}</div></blockquote></div>`;
          quoteText = `${attr}\n\n${zitieren(prevText)}`;
        }
      }
      break;
    }
    case "android": {
      const datum = de ? `${p2(w.d)}.${p2(w.m)}.${String(w.y).slice(2)} ${p2(w.h)}:${p2(w.mi)} (GMT${offStr(w.off)})` : `${p2(w.m)}/${p2(w.d)}/${String(w.y).slice(2)} ${p2(w.h)}:${p2(w.mi)} (GMT${offStr(w.off)})`;
      k.from = p.von;
      k.to = p.an;
      k.cc = p.cc;
      k.subject = p.betreff;
      k.dateIso = isoWand(w, false, true);
      const L = de ? ["Von", "Datum", "An", "Cc", "Betreff"] : ["From", "Date", "To", "Cc", "Subject"];
      const intro = de ? "-------- Ursprüngliche Nachricht --------" : "-------- Original message --------";
      const zeilen = [[L[0]!, adr(p.von)], [L[1]!, datum], [L[2]!, p.an.map(adr).join(", ")], ...(p.cc.length ? [[L[3]!, p.cc.map(adr).join(", ")]] : []), [L[4]!, p.betreff]];
      quoteHtml = `<div dir="auto"><br></div><div style="font-size:100%;color:#000000"><!-- originalMessage --><div>${intro}</div>${zeilen.map(([a, b]) => `<div>${a}: ${esc(b!)} </div>`).join("")}<div><br></div></div>${prevHtml}`;
      quoteText = `${intro}\n${zeilen.map(([a, b]) => `${a}: ${b}`).join("\n")}\n\n${prevText}`;
      break;
    }
    case "thunderbird": {
      k.from = { name: p.von.name, email: art === "weiterleitung" ? p.von.email : "" };
      if (art === "weiterleitung") {
        const datum = `${WT.en[w.wt]!.slice(0, 3)}, ${w.d} ${MO.en[w.m - 1]!.slice(0, 3)} ${w.y} ${p2(w.h)}:${p2(w.mi)}:${p2(w.s)} ${offStr(w.off, false)}`;
        k.to = p.an;
        k.cc = p.cc;
        k.subject = p.betreff;
        k.dateIso = isoWand(w, true, true);
        const L = de ? ["Betreff", "Datum", "Von", "An", "Kopie (CC)"] : ["Subject", "Date", "From", "To", "CC"];
        const intro = de ? "-------- Weitergeleitete Nachricht --------" : "-------- Forwarded Message --------";
        const rows: [string, string][] = [[L[0]!, esc(p.betreff)], [L[1]!, datum], [L[2]!, `${esc(p.von.name)} <a class="moz-txt-link-rfc2396E" href="mailto:${p.von.email}">&lt;${p.von.email}&gt;</a>`], [L[3]!, p.an.map(adrHtml).join(", ")]];
        if (p.cc.length) rows.push(["CC", p.cc.map(adrHtml).join(", ")]);
        quoteHtml = `<div class="moz-forward-container"><br><br>${intro}<table class="moz-email-headers-table" border="0" cellpadding="0" cellspacing="0"><tbody>${rows.map(([a, b]) => `<tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">${a}: </th><td>${b}</td></tr>`).join("")}</tbody></table><br>${prevHtml}</div>`;
        quoteText = `${intro}\n${L[0]}: \t${p.betreff}\n${L[1]}: \t${datum}\n${L[2]}: \t${adr(p.von)}\n${L[3]}: \t${p.an.map(adr).join(", ")}\n${p.cc.length ? `CC: \t${p.cc.map(adr).join(", ")}\n` : ""}\n\n\n${prevText}`;
      } else {
        const datum = de ? `${p2(w.d)}.${p2(w.m)}.${String(w.y).slice(2)} um ${p2(w.h)}:${p2(w.mi)}` : `${p2(w.m)}/${p2(w.d)}/${String(w.y).slice(2)} ${h12(w)} ${ampm(w)}`;
        k.dateIso = isoWand(w, false, false);
        const attr = de ? `Am ${datum} schrieb ${p.von.name}:` : `On ${datum}, ${p.von.name} wrote:`;
        quoteHtml = `<br><div class="moz-cite-prefix">${esc(attr)}<br></div><blockquote type="cite" cite="mid:x${w.mi}@example.com">${prevHtml}</blockquote>`;
        quoteText = `${attr}\n${zitieren(prevText)}`;
      }
      break;
    }
    case "gmx":
    case "tonline": {
      k.from = p.von;
      k.to = p.an;
      k.subject = p.betreff;
      if (client === "tonline") {
        const datum = `${w.y}-${p2(w.m)}-${p2(w.d)}T${p2(w.h)}:${p2(w.mi)}:${p2(w.s)}${offStr(w.off, false)}`;
        k.dateIso = isoWand(w, true, true);
        quoteText = `-----Original-Nachricht-----\nBetreff: ${p.betreff}\nDatum: ${datum}\nVon: "${p.von.name}" <${p.von.email}>\nAn: ${p.an.map(adr).join(", ")}\n\n${prevText}`;
        quoteHtml = textZuHtml(quoteText).replace(/^/, "<br>");
      } else {
        const datum = de ? `${WT.de[w.wt]}, ${w.d}. ${MO.de[w.m - 1]} ${w.y} um ${p2(w.h)}:${p2(w.mi)} Uhr` : `${WT.en[w.wt]}, ${MO.en[w.m - 1]} ${w.d}, ${w.y} at ${h12(w)} ${ampm(w)}`;
        k.dateIso = isoWand(w, false, false);
        const L = de ? ["Gesendet", "Von", "An", "Betreff"] : ["Sent", "From", "To", "Subject"];
        quoteHtml = `<div>&nbsp;</div><div name="quote" style="margin:10px 5px 5px 10px; padding: 10px 0 10px 10px; border-left:2px solid #C3D9E5; word-wrap: break-word; -webkit-nbsp-mode: space; -webkit-line-break: after-white-space;"><div style="margin:0 0 10px 0;"><b>${L[0]}:</b>&nbsp;${datum}<br/><b>${L[1]}:</b>&nbsp;"${esc(p.von.name)}" &lt;${p.von.email}&gt;<br/><b>${L[2]}:</b>&nbsp;${p.an.map((x) => esc(adr(x))).join(", ")}<br/><b>${L[3]}:</b>&nbsp;${esc(p.betreff)}</div><div name="quoted-content">${prevHtml}</div></div>`;
        quoteText = `${L[0]}: ${datum}\n${L[1]}: "${p.von.name}" <${p.von.email}>\n${L[2]}: ${p.an.map(adr).join(", ")}\n${L[3]}: ${p.betreff}\n${prevText}`;
      }
      break;
    }
    case "yahoo": {
      k.from = p.von;
      const datum = de ? `${WT.de[w.wt]}, ${w.d}. ${MO.de[w.m - 1]} ${w.y}, ${p2(w.h)}:${p2(w.mi)}:${p2(w.s)} ${zoneKurz(w, sprache)}` : `${WT.en[w.wt]}, ${MO.en[w.m - 1]} ${w.d}, ${w.y}, ${h12(w)}:${p2(w.s)} ${ampm(w)} GMT${w.off / 60}`;
      k.dateIso = isoWand(w, true, true);
      if (art === "weiterleitung") {
        k.to = p.an;
        k.subject = p.betreff;
        const L = de ? ["Von", "An", "Gesendet", "Betreff"] : ["From", "To", "Sent", "Subject"];
        const intro = de ? "----- Weitergeleitete Nachricht -----" : "----- Forwarded Message -----";
        quoteText = `${intro}\n${L[0]}: ${adr(p.von)}\n${L[1]}: ${p.an.map(adr).join(", ")}\n${L[2]}: ${datum}\n${L[3]}: ${p.betreff}\n\n${prevText}`;
        quoteHtml = `<div id="yahoo_quoted_${1000 + w.mi}" class="yahoo_quoted"><div style="font-family:'Helvetica Neue', Helvetica, Arial, sans-serif;font-size:13px;color:#26282a;"><div>${intro}</div><div>${L[0]}: ${esc(adr(p.von))}</div><div>${L[1]}: ${esc(p.an.map(adr).join(", "))}</div><div>${L[2]}: ${datum}</div><div>${L[3]}: ${esc(p.betreff)}</div><div><br></div><div>${prevHtml}</div></div></div>`;
      } else {
        const attr = de ? `Am ${datum} hat ${p.von.name} <${p.von.email}> Folgendes geschrieben:` : `On ${datum}, ${p.von.name} <${p.von.email}> wrote:`;
        quoteText = `${attr}\n\n\n${zitieren(prevText)}`;
        quoteHtml = `<div id="yahoo_quoted_${1000 + w.mi}" class="yahoo_quoted"><div style="font-family:'Helvetica Neue', Helvetica, Arial, sans-serif;font-size:13px;color:#26282a;"><div>${esc(attr)}</div><div><br></div><div><br></div><div>${prevHtml}</div></div></div>`;
      }
      break;
    }
    case "lotus": {
      const vonL = personImKopf(p.von, client);
      const datum = de ? `${p2(w.d)}.${p2(w.m)}.${w.y} ${p2(w.h)}:${p2(w.mi)}` : `${p2(w.m)}/${p2(w.d)}/${w.y} ${h12(w)} ${ampm(w)}`;
      k.from = personWahr(p.von, client);
      k.dateIso = isoWand(w, false, false);
      if (art === "weiterleitung") {
        const ich = personImKopf(m.von, client);
        const wm = wand(m.utc, sprache);
        const jetzt = de ? `${p2(wm.d)}.${p2(wm.m)}.${wm.y} ${p2(wm.h)}:${p2(wm.mi)}` : `${p2(wm.m)}/${p2(wm.d)}/${wm.y} ${h12(wm)} ${ampm(wm)}`;
        k.to = p.an.map((x) => personWahr(x, client));
        k.subject = p.betreff;
        const L = de ? ["Von", "An", "Datum", "Betreff"] : ["From", "To", "Date", "Subject"];
        quoteText = `${de ? `----- Weitergeleitet von ${ich.name} am ${jetzt} -----` : `----- Forwarded by ${ich.name} on ${jetzt} -----`}\n\n${L[0]}:\t${vonL.name}\n${L[1]}:\t${liste(p.an, client, false, ", ")}\n${L[2]}:\t${datum}\n${L[3]}:\t${p.betreff}\n\n${prevText}`;
      } else {
        quoteText = `${de ? `${vonL.name} schrieb am ${datum}:` : `${vonL.name} wrote on ${datum}:`}\n\n${zitieren(prevText)}`;
      }
      break;
    }
    case "mutt": {
      const datum = `${w.y}-${p2(w.m)}-${p2(w.d)} ${p2(w.h)}:${p2(w.mi)}`;
      k.from = p.von;
      if (rng.chance(0.5)) {
        k.dateIso = isoWand(w, false, false);
        quoteText = `* ${adr(p.von)} [${datum}]:\n${zitieren(prevText)}`;
      } else {
        k.dateIso = undefined;
        k.from = { name: p.von.name, email: "" };
        quoteText = `${p.von.name} wrote:\n${zitieren(prevText)}`;
      }
      break;
    }
  }
  const g: Gerendert = html ? { html: `${own.html}${quoteHtml}`, text: `${own.text}\n\n${quoteText}` } : { text: `${own.text}\n\n${quoteText}` };
  return { g, kopf: k };
}

const PRAEFIX: Record<ClientId, { re: Record<Sprache, string>; fw: Record<Sprache, string> }> = Object.fromEntries(
  (Object.keys(CLIENTS) as ClientId[]).map((c) => [
    c,
    c === "outlook" || c === "owa" || c === "outlook-mobil" || c === "exchange-alt" || c === "lotus"
      ? { re: { de: c === "lotus" ? "Antwort: " : "AW: ", en: "RE: " }, fw: { de: "WG: ", en: "FW: " } }
      : { re: { de: "Re: ", en: "Re: " }, fw: { de: c === "gmail" ? "Fwd: " : "WG: ", en: "Fwd: " } },
  ]),
) as never;

export interface Optionen {
  /** nur diese Programme oben (Stil der direkt eingebetteten Nachricht) */
  clients?: ClientId[];
  formate?: Format[];
  sprachen?: Sprache[];
  /** höchste Kettentiefe */
  tiefe?: number;
  /** Anteil gemischter Ketten (verschiedene Programme) */
  gemischt?: number;
}

/** Fälle erzeugen: je Fall eine Kette aus Nachrichten, jede im Stil ihres Programms zitiert */
export function erzeuge(seed: number, anzahl: number, opt: Optionen = {}): Fall[] {
  const rng = zufall(seed);
  const alle = Object.keys(CLIENTS) as ClientId[];
  const out: Fall[] = [];
  for (let f = 0; f < anzahl; f++) {
    const sprache = rng.pick(opt.sprachen ?? (["de", "en"] as Sprache[]));
    const oben = rng.pick(opt.clients ?? alle);
    const format = rng.pick(CLIENTS[oben].formate.filter((x) => !opt.formate || opt.formate.includes(x)).length ? CLIENTS[oben].formate.filter((x) => !opt.formate || opt.formate.includes(x)) : CLIENTS[oben].formate);
    const maxT = opt.tiefe ?? 4;
    const tiefe = rng.chance(0.08) ? rng.int(Math.max(1, maxT)) + 1 : rng.chance(0.05) ? 0 : 1 + rng.int(Math.min(3, maxT));
    const gemischt = rng.chance(opt.gemischt ?? 0.5);
    // Programme der Kette (unten = älteste); oben ist das gewählte
    const progs: ClientId[] = [];
    for (let i = 0; i <= tiefe; i++) progs.push(i === tiefe ? oben : gemischt ? rng.pick(alle.filter((c) => CLIENTS[c].formate.includes(format) || format === "html")) : oben);
    const leute = [...LEUTE].sort(() => rng.r() - 0.5);
    let utc = Date.UTC(2026, rng.int(12), 1 + rng.int(27), 6 + rng.int(10), rng.int(60), rng.int(60));
    let betreff = rng.pick(BETREFF[sprache]);
    let prev: { m: Nachricht; g: Gerendert } | null = null;
    const glieder: WahrGlied[] = [];
    let a = leute[0]!;
    let b = leute[1]!;
    for (let i = 0; i <= tiefe; i++) {
      const c = progs[i]!;
      // Programme ohne HTML zitieren HTML-Vorgänger als Text
      const fmt: Format = CLIENTS[c].formate.includes(format) ? format : "text";
      const art: "antwort" | "weiterleitung" = i > 0 && CLIENTS[c].weiter && rng.chance(0.3) ? "weiterleitung" : "antwort";
      if (i > 0) {
        const pre = art === "weiterleitung" ? PRAEFIX[c].fw[sprache] : PRAEFIX[c].re[sprache];
        if (!betreff.startsWith(pre)) betreff = `${pre}${betreff}`;
        if (art === "weiterleitung") {
          const neu = leute[(i + 2) % leute.length]!;
          a = b;
          b = neu;
        } else [a, b] = [b, a];
      }
      utc += (5 + rng.int(600)) * 60_000 + rng.int(60_000);
      const cc = rng.chance(0.3) ? [leute[(i + 5) % leute.length]!] : [];
      const m = erzeugeNachricht(rng, sprache, a, [b], cc, utc, betreff, c);
      const gPrev: { m: Nachricht; g: Gerendert } | null = prev && fmt === "text" ? { m: prev.m, g: { text: prev.g.text } } : prev;
      const r = rendere(m, gPrev, c, sprache, fmt, art, rng);
      if (prev) glieder.unshift({ stil: CLIENTS[c].stil(sprache), art, ...r.kopf, eigen: prev.m.eigen });
      prev = { m, g: r.g };
      if (i === tiefe) {
        out.push({
          id: `${seed}-${f}`,
          client: c,
          format: fmt,
          sprache,
          eingabe: fmt === "html" ? { html: `<html><head><meta charset="utf-8"></head><body>${r.g.html}</body></html>`, subject: betreff } : { text: r.g.text, subject: betreff },
          wahr: { eigen: m.eigen, ...(m.signatur ? { signatur: m.signatur } : {}), ...(m.hinweis ? { hinweis: m.hinweis } : {}), kette: glieder },
        });
      }
    }
  }
  return out;
}
// i18n-ignore-end
