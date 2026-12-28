// Links im Fließtext finden – EIN Finder für Chat, Notizen, Aufgaben, Termine, Kontakte, Projekt-Eigenschaften und
// Mails als Text (#297; Rückmeldung 03.12.2026 nach Rückmeldung: OneNote-Links funktionieren nicht). Vorher schnitt `\S+` jede
// Adresse am ersten Leerzeichen ab. OneNote liefert bei „Link zu Seite kopieren“ aber zwei Zeilen mit Leerzeichen:
//
//   https://<firma>.sharepoint.com/…/Doc.aspx?sourcedoc={GUID}&wd=target(Abschnitt.one|GUID/Seitentitel|GUID/)
//   onenote:https://<firma>.sharepoint.com/…/Notizbuch/Abschnitt.one#Seitentitel&section-id={GUID}&page-id={GUID}&end
//
// Regeln (in dieser Reihenfolge):
//   - Ein Link endet nie an einem Zeilenumbruch vorbei: zwei Zeilen sind zwei Links.
//   - `onenote:`/`ms-onenote:` reicht bis einschließlich `&end` derselben Zeile (OneNotes Endmarke), auch über
//     Leerzeichen; ohne `&end` bis zum nächsten Leerzeichen.
//   - Eine Web-Adresse mit offener Klammer (`wd=target(`) reicht über Leerzeichen bis zur schließenden Klammer und dem
//     Rest des Worts danach; schließt sie in der Zeile nicht, bis zum nächsten Leerzeichen.
//   - Satzzeichen am Ende (`.,;:!?` und Anführungszeichen) und eine Klammer, die nicht im Link aufging, gehören nicht
//     zum Link („(siehe https://x.de/a).“).
// Was gefunden wird, steht byte-gleich im Ergebnis – nichts wird kodiert oder dekodiert. Rein (link-text.test.ts).

/** Anfang eines Links: Web, berg:work, alte Desktop-Links (Mac/Linux), OneNote-Desktop */
const START = /(?:ms-)?onenote:(?=\S)|(?:https?|bergwork|tauri):\/\/(?=\S)/gi;
const TRAIL = /[.,;:!?'"„“”‚‘’»«]$/;

export interface TextPart {
  text: string;
  /** ein Link (der Text ist die Adresse) */
  link: boolean;
}

/** Ende des Links ab `start` in `text` (ohne Zeilenumbruch; `next`: Anfang des nächsten Links in der Zeile) */
function endOf(text: string, start: number, lineEnd: number, next: number): number {
  const limit = Math.min(lineEnd, next);
  const word = (from: number) => {
    let i = from;
    while (i < limit && !/\s/.test(text[i]!)) i += 1;
    return i;
  };
  let end = word(start);
  const head = text.slice(start, start + 12).toLowerCase();
  if (head.startsWith("onenote:") || head.startsWith("ms-onenote:")) {
    const mark = text.slice(start, limit).toLowerCase().indexOf("&end");
    if (mark >= 0) {
      const after = start + mark + 4;
      // `&end` muss das Ende eines Worts sein (nicht `&endlich=…`)
      if (after >= limit || /[\s)\]>.,;:!?'"]/.test(text[after]!)) return after;
    }
    return trim(text, start, end);
  }
  // offene Klammer im Link (SharePoint-Seitenlink `wd=target(…)`): bis sie schließt
  let depth = 0;
  for (let i = start; i < end; i += 1) depth += text[i] === "(" ? 1 : text[i] === ")" ? -1 : 0;
  if (depth > 0) {
    let i = end;
    while (i < limit && depth > 0) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") depth -= 1;
      i += 1;
    }
    if (depth === 0) end = word(i);
  }
  return trim(text, start, end);
}

/** Satzzeichen und nicht aufgegangene Klammern am Ende abschneiden */
function trim(text: string, start: number, end: number): number {
  let e = end;
  for (;;) {
    const s = text.slice(start, e);
    if (e - start > 1 && TRAIL.test(s)) e -= 1;
    else if (s.endsWith(")") && count(s, ")") > count(s, "(")) e -= 1;
    else if (s.endsWith("]") && count(s, "]") > count(s, "[")) e -= 1;
    else if (s.endsWith(">")) e -= 1;
    else return e;
  }
}
const count = (s: string, c: string) => s.split(c).length - 1;

/** Text in Stücke: Fließtext und Links (jede Adresse genau so, wie sie im Text steht) */
export function splitLinks(text: string): TextPart[] {
  const starts: number[] = [];
  for (const m of text.matchAll(START)) {
    const i = m.index!;
    // Anfang eines Worts (nicht `xhttps://`, nicht das `https://` in `onenote:https://`), Klammer/Anführung davor geht
    if (i === 0 || /[\s([{<"'„“‚‘»«]/.test(text[i - 1]!)) starts.push(i);
  }
  const out: TextPart[] = [];
  let at = 0;
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k]!;
    if (start < at) continue;
    const nl = text.indexOf("\n", start);
    const lineEnd = nl < 0 ? text.length : nl;
    const next = starts.slice(k + 1).find((x) => x > start) ?? text.length;
    const end = endOf(text, start, lineEnd, next);
    // nur das Schema allein ist kein Link
    if (!/^(?:(?:ms-)?onenote:\S|(?:https?|bergwork|tauri):\/\/[^\s/])/i.test(text.slice(start, end))) continue;
    if (start > at) out.push({ text: text.slice(at, start), link: false });
    out.push({ text: text.slice(start, end), link: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), link: false });
  return out;
}

/** Alle Links im Text, byte-gleich */
export const linksIn = (text: string): string[] => splitLinks(text).flatMap((p) => (p.link ? [p.text] : []));

/** Enthält ein Text eine Adresse? */
export const hasLink = (text: string): boolean => splitLinks(text).some((p) => p.link);
