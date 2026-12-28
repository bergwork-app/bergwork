// Zeigertyp (Handy-Etappe 1): Menüs und Gesten richten sich nach dem Zeiger, das Layout nach der Breite.
// Maus/Stift → Kontextmenü wie am Desktop, Finger → Aktionsblatt. Gemerkt wird der letzte gedrückte Zeiger; ohne
// Druck (Tastatur, Programm) entscheidet der Hauptzeiger des Geräts. Klein halten – liegt im Startpfad.

let last: string | null = null;

if (typeof window !== "undefined")
  window.addEventListener("pointerdown", (e) => void (last = e.pointerType), { capture: true, passive: true });

/** Bedient gerade ein Finger? */
export function isFinger(): boolean {
  if (last) return last === "touch";
  return typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
}
