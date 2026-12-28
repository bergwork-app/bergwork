// Ausgedachte, aber echt gebaute OneNote-Links („Link zu Seite kopieren“) für Tests (#297, OneNote-Links funktionieren nicht):
// beide Formen, mit Umlauten, Leerzeichen, Klammern, `|`, `{}`, `#` und `&`. Firma „contoso“ (Microsoft-Beispielname),
// keine echten Daten. Genutzt von domain/link-text.test.ts, domain/chat-links.test.ts, domain/mail-html.test.ts und
// tests/links-onenote-297.spec.ts.

// i18n-ignore-start (Testdaten: echt gebaute Links mit deutschen Seitentiteln, keine Anzeige)
/** SharePoint-Seitenlink (Web) mit `wd=target(Abschnitt.one|GUID/Seitentitel|GUID/)` */
export const ONENOTE_WEB =
  "https://contoso.sharepoint.com/sites/Projekte/_layouts/15/Doc.aspx?sourcedoc={6F1C2A3B-4D5E-4F60-8A7B-9C0D1E2F3A4B}&action=edit&wd=target(Örtliche Prüfung.one|8E2B4C1A-3F5D-4E6A-9B7C-1D2E3F4A5B6C/Ortstermin Müller (Grenze) – Nachtrag|C0FFEE12-3456-4789-ABCD-EF0123456789/)";

/** OneNote-Desktop mit Seitentitel nach `#`, Leerzeichen, Klammern und `&end` */
export const ONENOTE_APP =
  "onenote:https://contoso.sharepoint.com/sites/Projekte/SiteAssets/Team Notizbuch/Örtliche Prüfung.one#Ortstermin Müller (Grenze) – Nachtrag&section-id={8E2B4C1A-3F5D-4E6A-9B7C-1D2E3F4A5B6C}&page-id={C0FFEE12-3456-4789-ABCD-EF0123456789}&end";

/** OneNote Online (officeapps) mit Rest nach der Klammer */
export const ONENOTE_WEB_LIVE =
  "https://onenote.officeapps.live.com/o/onenoteframe.aspx?ui=de-DE&rs=de-DE&wdorigin=Sharing&wd=target(Grünflächen.one|A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF/Bäume am Weiher {Nord}|11223344-5566-4778-899A-ABBCCDDEEFF0/)&wdo=2";

/** OneNote-Desktop, persönliches Notizbuch, `|` im Seitentitel */
export const ONENOTE_APP_PERSONAL =
  "onenote:https://d.docs.live.net/0a1b2c3d4e5f6789/Dokumente/Bau Notizen/Übergabe.one#Schlüssel | Zufahrt Tor 2&section-id={0D0E0A0D-BEEF-4CAF-8001-123456789ABC}&page-id={FACEFEED-0000-4111-8222-333344445555}&end";

// i18n-ignore-end

/** So steht es nach „Link zu Seite kopieren“ und Einfügen da: zwei Zeilen, zwei Links */
export const ONENOTE_PASTE = `${ONENOTE_WEB}\n${ONENOTE_APP}`;

export const ONENOTE_ALL = [ONENOTE_WEB, ONENOTE_APP, ONENOTE_WEB_LIVE, ONENOTE_APP_PERSONAL] as const;
