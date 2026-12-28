// Zeitzonen zwischen Outlook (Windows-Namen) und dem Rechner (IANA): .ics-Anhänge lesen, ganztägige Termine und Serien
// in der Zeitzone des Nutzers nach Outlook schreiben.

/** Windows-Zeitzonennamen (Outlook) → IANA, nur die im DACH-Raum üblichen; sonst wird der Name als IANA versucht */
const WINDOWS_ZONES: Record<string, string> = {
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "GMT Standard Time": "Europe/London",
  "UTC": "UTC",
  "Coordinated Universal Time": "UTC",
};

/** IANA → Windows-Name für Outlook (Europa); andere Zonen gehen als IANA-Name, den Graph ebenfalls annimmt */
const TO_WINDOWS: Record<string, string> = {
  ...Object.fromEntries(["Berlin", "Vienna", "Zurich", "Amsterdam", "Rome", "Stockholm", "Oslo", "Luxembourg", "Vaduz", "Monaco", "Andorra", "Malta", "San_Marino", "Vatican", "Busingen", "Gibraltar"].map((c) => [`Europe/${c}`, "W. Europe Standard Time"])),
  ...Object.fromEntries(["Paris", "Brussels", "Copenhagen", "Madrid"].map((c) => [`Europe/${c}`, "Romance Standard Time"])),
  ...Object.fromEntries(["Prague", "Budapest", "Bratislava", "Ljubljana", "Belgrade", "Podgorica", "Tirane"].map((c) => [`Europe/${c}`, "Central Europe Standard Time"])),
  ...Object.fromEntries(["Warsaw", "Zagreb", "Sarajevo", "Skopje"].map((c) => [`Europe/${c}`, "Central European Standard Time"])),
  ...Object.fromEntries(["London", "Dublin", "Lisbon"].map((c) => [`Europe/${c}`, "GMT Standard Time"])),
  UTC: "UTC",
  "Etc/UTC": "UTC",
};

/** Zeitzone des Rechners, wie Outlook sie erwartet */
export function outlookZone(): string {
  const iana = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return TO_WINDOWS[iana] ?? iana;
}

/** Ortszeit in einer Zeitzone → UTC-ISO (über Intl; unbekannte Zone → als Ortszeit des Rechners) */
export function zonedToIso(y: number, mo: number, d: number, h: number, mi: number, s: number, tzid: string | undefined): string {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  if (!tzid) return new Date(y, mo - 1, d, h, mi, s).toISOString();
  const zone = WINDOWS_ZONES[tzid] ?? tzid;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    // Versatz der Zone zu diesem Zeitpunkt (zweimal, damit Umstellungstage stimmen)
    let guess = asUtc;
    for (let n = 0; n < 2; n += 1) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
      const shown = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
      guess = asUtc - (shown - guess);
    }
    return new Date(guess).toISOString();
  } catch {
    return new Date(y, mo - 1, d, h, mi, s).toISOString();
  }
}

/** Ortszeit des Rechners ohne Zone, wie Graph sie mit Zeitzonennamen erwartet: `2026-11-24T22:00:00` */
export function localWall(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
