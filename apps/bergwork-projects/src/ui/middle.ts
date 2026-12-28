// Text in der Mitte kürzen (#237, Rückmeldung 27.11.2026: die Meldung unten bricht unschön um). Wie Windows bei langen Pfaden: Anfang und Ende bleiben stehen, dazwischen „…“. Der Text wird dafür in
// Anfang und Ende geteilt; der Anfang schrumpft per CSS mit „…“ (`text-overflow`), das Ende bleibt immer sichtbar –
// so passt es sich der Breite an, ohne zu messen.

/** Anfang und Ende (Ende ≈ `tail` Zeichen, beginnt möglichst an einem Wortanfang); kurzer Text bleibt ganz vorn */
export function splitMiddle(text: string, tail = 24): [string, string] {
  const chars = Array.from(text);
  if (chars.length <= tail * 2) return [text, ""];
  let at = chars.length - tail;
  // ein Wort nicht anschneiden: bis zum nächsten Leerzeichen (höchstens ein Drittel des Endes) vorrücken
  for (let i = at; i < Math.min(chars.length - 1, at + Math.ceil(tail / 3)); i += 1) {
    if (chars[i] === " ") {
      at = i;
      break;
    }
  }
  return [chars.slice(0, at).join(""), chars.slice(at).join("")];
}
