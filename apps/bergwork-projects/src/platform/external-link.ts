// Die eine Stelle, an der berg:work etwas nach außen öffnet (#297, Rückmeldung 03.12.2026: Links aus der App heraus
// öffnen sich nicht): Web-Adressen im Standardbrowser, Mail/Telefon im zuständigen Programm, OneNote/Word/Excel/
// PowerPoint/Teams/OneDrive über ihr URI-Schema. Desktop: Rust-Befehl in src-tauri/src/lib.rs (dieselbe
// Positivliste), Browser-Vorschau: neuer Tab bzw. das Schema.
//
// Zwei Listen (domain/external-url.ts): `openContentUrl` für Links in fremdem Inhalt (eng: Web, Mail, Telefon,
// OneNote) – aufgerufen von features/locate/looks.ts `openContentLink`, das berg:work-Orte zuerst in der App zeigt;
// `openAppLink` für Adressen, die die App selbst baut (weit: dazu Office, Teams, OneDrive-Abgleich).
// Wächter: scripts/ui-regeln.test.mjs Regel 10. Die weite Liste prüft external-link.test.ts gegen die Rust-Liste.

import { platform } from "./index";
import { logInfo } from "./applog";
import { appUrl, contentUrl, schemeOf } from "../domain/external-url";

export { APP_SCHEMES, CONTENT_SCHEMES, appUrl, contentUrl, isWebUrl } from "../domain/external-url";

function open(raw: string, url: string | null, list: "app" | "content"): boolean {
  const scheme = schemeOf(raw) ?? "?";
  if (!url) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("link", `nicht geöffnet: Schema ${scheme.slice(0, 20)} nicht erlaubt (${list})`);
    return false;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("link", `öffnen ${scheme} extern (${list})`);
  void platform.openUrl(url).catch((error: unknown) => void import("./hinweis-melden").then((m) => m.meldeOeffnen(url, error, () => open(url, url, list))));
  return true;
}

/**
 * Adresse, die berg:work selbst gebaut hat („In Word öffnen“, OneDrive-Abgleich, Teams-Anruf, Microsoft-Seiten): nach
 * außen, weite Liste. Nie für Links aus Mails, Chat, Notizen usw. – dafür `openContentUrl`. `true` = weitergegeben.
 */
export const openAppLink = (raw: string): boolean => open(raw, appUrl(raw), "app");

/** Link aus fremdem Inhalt nach außen: nur Web, Mail, Telefon, OneNote. `true` = weitergegeben. */
export const openContentUrl = (raw: string): boolean => open(raw, contentUrl(raw), "content");
