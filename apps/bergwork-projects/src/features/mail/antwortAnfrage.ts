// Antwort-Anfrage (Taste R/F, Strg R, „Antworten“ im Menü der Liste) gilt genau einmal. MailView hält die letzte Anfrage
// im Zustand; ein neu aufgebauter Lesebereich (andere Konversation gewählt und zurück, Neuladen der Route) spielte sie
// sonst erneut ab: die Antwort ging ungefragt auf und nahm den Fokus – die nächste Taste landete im Editor
// (signatur-bilder.spec.ts, Laptop-Lauf 27.11.2026: „rMax Beispiel“). Gilt für Klassisch (Reader) und Verlauf (Thread).

const erledigt = new Set<number>();

/** true, wenn die Anfrage mit dieser Nonce noch nicht ausgeführt wurde (und merkt sie als ausgeführt) */
export function neueAntwortAnfrage(nonce: number | undefined): boolean {
  if (nonce === undefined || erledigt.has(nonce)) return false;
  erledigt.add(nonce);
  if (erledigt.size > 200) erledigt.delete(erledigt.values().next().value!);
  return true;
}

let zaehler = 0;
/** Nonce einer neuen Anfrage: fortlaufend (Date.now() wiederholt sich bei fester Uhr und bei schnellen Tasten) */
export const antwortNonce = () => (zaehler += 1);
