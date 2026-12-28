// Text einer Mail, wie berg:work ihn speichert und zeigt (#279/#294). Exchange schreibt beim Umwandeln in Text jedes
// eingebettete Bild als „[cid:…]“; der Abgleich holt Mails als Text, ebenso stehen die Platzhalter im Textteil
// gespeicherter .eml/.msg. Bereinigt wird einmal beim Einlesen (graph/map.ts, graph/mime.ts, Vorschau gespeicherter
// Mails, als Anlage weitergeleitete Mails, gespeicherter Zustand) – jede Anzeige, Suche und Schnittstelle liest danach
// nur sauberen Text. Die Bilder selbst kommen mit der HTML-Fassung (graph/mail-view.ts). Ohne Abhängigkeiten, damit es
// auch im Vorschau-Worker läuft.

const CID_TEXT = /\[cid:[^\]\s<>"']{1,200}\]/gi;

/** Steht ein Bild-Platzhalter im Text? */
export const hatCidText = (text: string) => text.includes("[cid:") && text.replace(CID_TEXT, "") !== text;

/** Text ohne Bild-Platzhalter: Zeilen nur aus Platzhaltern fallen weg, eingestreute werden entfernt */
export function mailText(text: string): string {
  if (!text.includes("[cid:")) return text;
  return text
    .split("\n")
    .flatMap((l) => {
      const rest = l.replace(CID_TEXT, "");
      if (rest === l) return [l];
      return rest.trim() ? [rest.replace(/[ \t]+$/, "")] : [];
    })
    .join("\n");
}

/** Gespeicherte Mail von vor 0.1.63 (Text noch mit Platzhaltern): einmal beim Laden bereinigen; nichts zu tun → unberührt */
export function mailTextMigrieren(m: { body?: unknown }): void {
  if (typeof m?.body === "string" && hatCidText(m.body)) m.body = mailText(m.body);
}
