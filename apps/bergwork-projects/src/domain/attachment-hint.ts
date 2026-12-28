// Vergessener Anhang (Rückmeldung 22.11.: Nice-to-have #6, wie Outlook/Gmail): steht im selbst geschriebenen Text
// „anbei“, „im Anhang“, „attached“ … und hängt nichts an, fragt der Composer einmal nach. Geprüft wird nur der eigene
// Text – ohne zitierte Vormail (Antwortkopf „Von:/From:“, „> “-Zeilen, „-----Original Message-----“, „Am … schrieb …:“)
// und ohne Signatur.

// i18n-ignore-start (Erkennungsmuster in beiden Sprachen, keine Anzeige)
const WORDS = [
  "anbei",
  "im anhang",
  "siehe anhang",
  "als anhang",
  "in der anlage",
  "als anlage",
  "siehe anlage",
  "angehängt",
  "anhängend",
  "beigefügt",
  "beiliegend",
  "attached",
  "attaching",
  "attachment",
  "attachments",
  "enclosed",
];
const QUOTE_START = [
  /^(von|from)\s*:.*@/i,
  /^>/,
  /^-{2,}\s*(original message|ursprüngliche nachricht|weitergeleitete nachricht|forwarded message)/i,
  /^(am|on)\s.+\s(schrieb|wrote)\b.*:\s*$/i,
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// „Ich hänge Ihnen die Pläne an“, „hänge sie an“: Verb mit abgetrenntem „an“ (bis fünf Wörter dazwischen)
const SPLIT_VERB = "hänge(?:\\s+[\\p{L}\\p{N}-]+){0,5}?\\s+an";
// i18n-ignore-end
const PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(${[...WORDS.map((w) => escape(w).replace(/ /g, "\\s+")), SPLIT_VERB].join("|")})(?![\\p{L}\\p{N}])`, "iu");

/** Selbst geschriebener Teil: bis zum ersten Zitat, Signatur herausgenommen */
export function ownText(body: string, signature = ""): string {
  const lines = body.split("\n");
  const cut = lines.findIndex((l) => QUOTE_START.some((re) => re.test(l.trim())));
  let text = (cut < 0 ? lines : lines.slice(0, cut)).join("\n");
  const sig = signature.trim();
  if (sig) {
    const at = text.lastIndexOf(sig);
    if (at >= 0) text = text.slice(0, at) + text.slice(at + sig.length);
  }
  return text;
}

/** Das gefundene Wort, wenn der eigene Text einen Anhang ankündigt; sonst null */
export function mentionsAttachment(body: string, signature = ""): string | null {
  const m = ownText(body, signature).match(PATTERN);
  return m ? m[1]!.replace(/\s+/g, " ") : null;
}
