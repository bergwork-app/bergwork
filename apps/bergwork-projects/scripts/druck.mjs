// Druck auf Speicher und Platte während einer Probe. Anlass (0.1.103, 22.12.2026): Zwei Update-Proben wurden rot, weil das Fenster über
// 30 s leer blieb. Unser Prozess war frei, WebKit wartete auf Seiten seiner eigenen Programmteile aus dem AppImage: Der PC lagerte aus.
// Regel (Rückmeldung 22.12.2026): Kommt etwas zu spät UND der Druck war hoch, heißt das Ergebnis „nicht gemessen“ (Exit 3) und der Lauf
// wird wiederholt. Ohne Druck bleibt es rot. Nie grün: Exit 3 hält jede Kette genauso an wie Rot.
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";

/** Ordner für Proben ohne TMPDIR: `/tmp` liegt auf den Rechnern im Arbeitsspeicher. Mit APPIMAGE_EXTRACT_AND_RUN packt sich die App dort
 *  aus (rund 370 MB) und räumt nicht auf, wenn die Probe sie hart beendet. Bis 22.12.2026 blieb das liegen und fehlte als Speicher */
export const AUF_PLATTE = "/var/tmp";
/** Ausgepackte App im eigenen Probenordner (`<ordner>/tmp`) entfernen, auch bei Rot; Daten und Protokoll bleiben */
export const auspackenWeg = (ordner) => {
  try { rmSync(path.join(ordner, "tmp"), { recursive: true, force: true, maxRetries: 3 }); } catch { /* Dienste legen noch Dateien an */ }
};

/** Ab hier zählt es als Mangel: Anteil der Zeit in %, in der etwas auf Speicher bzw. Platte wartete. In den roten Läufen: Speicher 6–15.
 *  Platte über 60 s gemittelt, damit das Lesen beim eigenen Start nicht mitzählt */
export const GRENZE = { speicher: 5, platte: 40 };
export const NICHT_GEMESSEN = 3;

const lies = (datei) => {
  try { return readFileSync(datei, "utf8"); } catch { return ""; }
};
/** `/proc/pressure`-Text → „some“-Wert; `null`, wenn es ihn nicht gibt (anderes System): dann entschuldigt nichts */
export const druckwert = (text, feld) => {
  const m = new RegExp(`^some .*\\b${feld}=([\\d.]+)`, "m").exec(text);
  return m ? Number(m[1]) : null;
};
const amRechner = () => ({ speicher: druckwert(lies("/proc/pressure/memory"), "avg10"), platte: druckwert(lies("/proc/pressure/io"), "avg60"), freiMb: Math.round(Number(/MemAvailable: +(\d+)/.exec(lies("/proc/meminfo"))?.[1] ?? 0) / 1024) });

/** Misst ab jetzt jede Sekunde mit. `lesen` (Tests): liefert `{ speicher, platte, freiMb }` */
export function druckwaechter(lesen = amRechner) {
  const hoechst = { speicher: null, platte: null, freiMb: null };
  const miss = () => {
    const j = lesen();
    for (const k of ["speicher", "platte"]) if (j[k] !== null) hoechst[k] = Math.max(hoechst[k] ?? 0, j[k]);
    hoechst.freiMb = Math.min(hoechst.freiMb ?? Infinity, j.freiMb);
  };
  miss();
  const uhr = setInterval(miss, 1000);
  uhr.unref();
  return {
    miss,
    ende: () => clearInterval(uhr),
    hoch: () => (hoechst.speicher ?? 0) >= GRENZE.speicher || (hoechst.platte ?? 0) >= GRENZE.platte,
    text: () => `Druck am Rechner, Höchstwerte: Speicher ${hoechst.speicher ?? "–"} % (Grenze ${GRENZE.speicher}), Platte ${hoechst.platte ?? "–"} % (Grenze ${GRENZE.platte}), frei mindestens ${hoechst.freiMb} MB`,
  };
}

/** Ergebnis einer Probe: `{ wort, exit }`. `zuSpaet`: Gescheitert ist nur ein Warten, nichts war falsch */
export function urteil({ ok, zuSpaet, druckHoch }) {
  if (ok) return { wort: "GRÜN", exit: 0 };
  return zuSpaet && druckHoch ? { wort: "NICHT GEMESSEN (zu wenig Speicher oder Platte am Rechner) – in Ruhe wiederholen", exit: NICHT_GEMESSEN } : { wort: "ROT", exit: 1 };
}
