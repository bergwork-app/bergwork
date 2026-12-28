// Positivlisten der Ziele, die berg:work nach außen öffnet (#297) – rein, ohne Plattform. Geöffnet wird über
// platform/external-link.ts.
//
// ZWEI Listen an einer Stelle (Rückmeldung 03.12.2026, Sicherheit):
//   - FREMDER INHALT (`CONTENT_SCHEMES`, `contentUrl`): alles, was ein anderer geschrieben haben kann – empfangene Mails
//     (HTML und Text), Chat, Notizen, Aufgaben, Projekt-Eigenschaften, Termine, Kontakte, Planner-Verweise. Nur Web,
//     Mail, Telefon und OneNote. Ein fremder Absender darf nie per Klick ohne Rückfrage Word/Excel/PowerPoint mit einer
//     fremden Datei (`ms-word:ofe|u|https://fremd.example/x.docm`), Teams oder den OneDrive-Abgleich (`odopen:`) starten.
//   - EIGENE STELLEN DER APP (`APP_SCHEMES`, `appUrl`): Adressen, die berg:work selbst baut („In Word öffnen“,
//     OneDrive-Abgleich, Teams-Anruf; features/m365, domain/workspace). Gleich `SCHEMES` in src-tauri/src/lib.rs.
// Wächter: scripts/ui-regeln.test.mjs Regel 10 (Inhaltsdarstellungen nutzen nur die enge Liste).
//
// Byte-gleich (Rückmeldung: OneNote-Links funktionieren nicht): eine Adresse geht so weiter, wie sie im Text bzw. im Link steht –
// kein Umkodieren. Nur Ränder und Steuerzeichen fallen weg. `file:`, `javascript:`, `data:`, `vbscript:`, `blob:` und
// alles Unbekannte stehen auf keiner Liste.

/** Fremder Inhalt: Web, Mail, Telefon, OneNote – mehr nicht */
export const CONTENT_SCHEMES = ["https:", "http:", "mailto:", "tel:", "onenote:", "ms-onenote:"] as const;

/** Eigene Stellen der App: dazu Office-Programme, Teams, OneDrive-Abgleich */
export const APP_SCHEMES = [...CONTENT_SCHEMES, "ms-word:", "ms-excel:", "ms-powerpoint:", "msteams:", "odopen:"] as const;

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** Schema einer Adresse (klein, ohne Doppelpunkt) oder null */
export const schemeOf = (raw: string): string | null => SCHEME.exec(raw.trim())?.[1]?.toLowerCase() ?? null;

function allowed(raw: string | null | undefined, schemes: readonly string[]): string | null {
  if (!raw) return null;
  const url = raw.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  const scheme = SCHEME.exec(url)?.[1]?.toLowerCase();
  if (!scheme || !schemes.includes(`${scheme}:`)) return null;
  if (/[<>"]/.test(url)) return null;
  if (scheme === "http" || scheme === "https") {
    if (!/^https?:\/\/[^/\\\s]/i.test(url)) return null;
    try {
      if (!new URL(url).hostname) return null;
    } catch {
      return null;
    }
  } else if (url.length <= scheme.length + 1) return null;
  return url;
}

/** Link in fremdem Inhalt prüfen (enge Liste); nicht erlaubt → null, sonst die Adresse unverändert */
export const contentUrl = (raw: string | null | undefined): string | null => allowed(raw, CONTENT_SCHEMES);

/** Adresse einer eigenen Stelle der App prüfen (weite Liste); nicht erlaubt → null */
export const appUrl = (raw: string | null | undefined): string | null => allowed(raw, APP_SCHEMES);

/** Web-Adresse (http/https)? */
export const isWebUrl = (raw: string | null | undefined): boolean => /^https?:\/\//i.test(raw?.trim() ?? "");
