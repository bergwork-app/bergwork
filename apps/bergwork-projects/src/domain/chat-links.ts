// Links mit eigenem Text in Chatnachrichten (#282, Rückmeldung 30.11.2026: ein OneNote-Link im Chat erscheint nur als
// Text, nicht anklickbar). Teams schickt HTML mit `<a href>`; gespeichert wird Text, darum steht ein Link mit eigenem Text
// als `[Text](Ziel)` darin (wie Markdown) – vorher fiel das Ziel beim Umwandeln weg. Nackte Adressen bleiben nackt.
// Nach Teams geht wieder `<a href>`. Ein Ziel muss eines sein, das die App öffnen kann (Web, Mail, Telefon, OneNote);
// alles andere (javascript:, data: …) bleibt Text. Reine Funktionen (chat-links.test.ts).

import { contentUrl } from "./external-url";

/** Ziele, die direkt das zuständige Programm öffnet (OneNote-Desktop, Mailprogramm, Telefon) */
export const APP_SCHEME = /^(?:mailto:|tel:|(?:ms-)?onenote:)/i;

/**
 * Ziel prüfen; ungültig → null. Byte-gleich (#297, OneNote-Links funktionieren nicht): vorher wurden Leerzeichen und Klammern
 * kodiert – OneNote-Seitenlinks (`wd=target(Abschnitt.one|…/Seitentitel|…/)`, `#Seitentitel&section-id=…&end`) kamen
 * verändert an. Ein Ziel mit Leerzeichen oder Klammern steht jetzt in spitzen Klammern: `[Text](<Ziel>)`.
 */
export function safeLink(raw: string): string | null {
  // fremder Inhalt: enge Liste (domain/external-url.ts) – nie Office-, Teams- oder OneDrive-Schemata
  return contentUrl(raw);
}

/** Ziel für `[Text](…)`: mit Leerzeichen oder Klammern in spitzen Klammern (wie Markdown) */
const mdTarget = (url: string) => (/[\s()]/.test(url) ? `<${url}>` : url);

const escLabel = (s: string) => s.replace(/[\\[\]]/g, (c) => `\\${c}`);
const unescLabel = (s: string) => s.replace(/\\([\\[\]])/g, "$1");

/** `[Text](Ziel)`; ein leerer oder mit dem Ziel gleicher Text ergibt das nackte Ziel */
export function chatLink(label: string, url: string): string {
  const text = label.replace(/\s+/g, " ").trim();
  const safe = safeLink(url);
  if (!safe) return text;
  // nackte Adresse mit Leerzeichen: als Link mit sich selbst als Text, sonst zerfiele sie beim Anzeigen
  if (!text || text === url.trim() || text === safe) return /\s/.test(safe) ? `[${escLabel(safe)}](<${safe}>)` : safe;
  return `[${escLabel(text)}](${mdTarget(safe)})`;
}

const MD_LINK = /\[((?:\\.|[^\\\]\n])+)\]\((?:<([^<>\n]+)>|([^\s()]+))\)/g;

export type ChatLinkPart = { text: string } | { label: string; url: string };

/** Text in Stücke: Fließtext und Links mit eigenem Text (nur erlaubte Ziele; sonst bleibt es Text) */
export function splitChatLinks(text: string): ChatLinkPart[] {
  const out: ChatLinkPart[] = [];
  let at = 0;
  for (const m of text.matchAll(MD_LINK)) {
    const url = safeLink(m[2] ?? m[3]!);
    if (!url) continue;
    if (m.index! > at) out.push({ text: text.slice(at, m.index) });
    out.push({ label: unescLabel(m[1]!), url });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Nur der Text der Links (Vorschauzeilen, Meldungen, Titel) */
export const linkLabels = (text: string) =>
  splitChatLinks(text)
    .map((p) => ("text" in p ? p.text : p.label))
    .join("");

/** Links ausgeschrieben als „Text Ziel“ (Zitat in Aufgaben/Mail als Text: Ziel bleibt klickbar, Text bleibt lesbar) */
export const linksSpelledOut = (text: string) =>
  splitChatLinks(text)
    .map((p) => ("text" in p ? p.text : `${p.label} ${p.url}`))
    .join("");
