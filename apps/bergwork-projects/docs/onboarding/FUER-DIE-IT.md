# berg:work Projects – Für deine IT

Stand 21.12.2026. Diese Seite fasst zusammen, was berg:work Projects in Microsoft 365 darf und warum. Sie soll so, wie
sie ist, auf die Webseite (bergwork.app) übernommen werden können. In der App steht derselbe Inhalt unter
„Für deine IT“ (Zustimmungsseite und „Vollen Umfang freischalten“), dazu als Text zum Kopieren und als PDF.
Quellen der Texte: `src/i18n/onboarding.ts` (`scope.*`, `itInfo.*`), die Liste selbst in `src/graph/scopes.ts` (gleich mit
`src-tauri/src/auth/oauth.rs`, ein Test hält beide gleich).

## Kurz

- **Eine Zustimmung, danach funktioniert alles.** berg:work Projects fragt einmal genau die Liste unten an. Ein
  Administrator stimmt einmal für die ganze Firma zu, danach kommen keine weiteren Anfragen.
- **Kein berg:work-Server.** Die App läuft auf dem Computer bzw. Handy und spricht direkt mit Microsoft 365
  (`graph.microsoft.com`, `login.microsoftonline.com`, SharePoint/OneDrive). Anmelde-Tokens liegen im Schlüsselbund des
  Geräts (Windows-Anmeldeinformationen, macOS-Schlüsselbund, Linux Secret Service, Android-Keystore). Einziger Kontakt
  zu berg:work ist die Update-Prüfung (`updates.bergwork.app`, signierte Pakete) – ohne Daten aus Microsoft 365.
- **Alles delegiert.** berg:work handelt immer als die angemeldete Person und kann nie mehr, als diese selbst darf.
  Kein Zugriff im Hintergrund, keine Anwendungsberechtigungen, keine Rechte auf das Verzeichnis, auf Gruppen oder
  Rollen.
- **Herausgeber:** berg:work, Impressum unter https://bergwork.app/de/legal/. Kontakt: info@bergwork.app.
- **Lizenz:** Business Source License 1.1 – kostenlos für Büros bis 3 Personen, privat und für Lehre und
  Forschung; größere Büros auf Anfrage.
- **„Nicht verifiziert“:** Microsoft zeigt im Zustimmungsfenster „nicht verifiziert“. Die Herausgeber-Verifizierung
  braucht ein eingetragenes Gewerbe und kommt später. An den Rechten ändert das nichts. Die Herausgeberdomäne
  bergwork.app wird über die Datei `https://bergwork.app/.well-known/microsoft-identity-association.json` bestätigt.
- **Widerruf:** jederzeit im Entra Admin Center bei der App „berg:work Projects“ (Berechtigungen). berg:work merkt es
  beim nächsten Abgleich und schaltet nur die betroffenen Teile ab.

## So gibst du frei

1. Den Link aus der App öffnen (die App zeigt ihn mit dem Mandanten der Person; Form:
   `https://login.microsoftonline.com/<mandant>/v2.0/adminconsent?client_id=2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3&scope=https://graph.microsoft.com/.default&redirect_uri=https://bergwork.app/freigabe`).
2. Als Globaler Administrator, Administrator für privilegierte Rollen, Cloudanwendungsadministrator oder
   Anwendungsadministrator anmelden und „Akzeptieren“ wählen.
3. Der Browser zeigt die berg:work-Seite „Freigabe erteilt“. In der App geht es danach von selbst weiter.

Ist die Person, die sich anmeldet, selbst Administrator (kleine Firma), braucht es keinen Link: Die App öffnet die
Zustimmung für die ganze Firma direkt nach der Anmeldung, bzw. über den Knopf „Ich bin Administrator – für die ganze
Firma zustimmen“.

## Die Rechte und wofür sie gebraucht werden

App-ID (Client-ID) `2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3`, Microsoft Graph, nur delegiert. 24 Rechte plus `openid`,
`profile`, `offline_access` (Anmeldung, angemeldet bleiben).

### E-Mail

| Recht | Wofür |
|---|---|
| User.Read | Anmeldung: Name, Adresse und Firma des angemeldeten Kontos. |
| Mail.ReadWrite | Eigenes Postfach anzeigen, Mails in Projektordner verschieben, markieren, Entwürfe speichern. |
| Mail.Send | Knopf „Senden“: Mails aus berg:work verschicken. |
| MailboxSettings.Read | Nur lesen: Outlook-Kategorien und eigene Arbeitszeiten. |

### Kalender, Kontakte, Aufgaben, Notizbücher

| Recht | Wofür |
|---|---|
| Calendars.ReadWrite | Eigener Kalender: Termine anzeigen, anlegen, zusagen; Kalender „Bergwork Zeiten“ für die Stempeluhr. |
| Contacts.ReadWrite | Eigene Kontakte anzeigen und pflegen. |
| Tasks.ReadWrite | Aufgaben der Projekte in Planner anzeigen und bearbeiten. |
| Notes.ReadWrite.All | Projekt-Notizbücher in OneNote, auch im Notizbuch des Teams. |

### Dateien und Projektablage

| Recht | Wofür |
|---|---|
| Files.ReadWrite.All | Projektordner in OneDrive und SharePoint, die die Person ohnehin öffnen darf: anlegen, Anhänge ablegen, gemeinsame Einstellungen lesen und schreiben. |
| Sites.Read.All | Nur lesen: die SharePoint-Seite und Bibliothek der Projektablage finden. |
| Sites.Manage.All | Einmal die versteckte Bibliothek „berg:work-Daten“ auf der Seite der Projektablage anlegen, damit berg:work-Einstellungen nicht per OneDrive auf jedem PC landen. Geht nur, wenn die Person dort selbst Bibliotheken anlegen darf. Sonst nutzt berg:work dieses Recht nicht. |

### Teams: Projektkanäle und Chats

| Recht | Wofür |
|---|---|
| Team.ReadBasic.All | Nur lesen: das gemeinsame Team finden (Name). |
| Channel.ReadBasic.All | Nur lesen: die Projektkanäle im Team finden. |
| Channel.Create | Knopf „Kanal anlegen“ bei einem neuen Projekt. |
| Channel.Delete.All | „Projekt löschen…“ mit Haken „Teams-Kanal löschen“ (zweite Rückfrage, Teambesitzer können ihn 30 Tage lang wiederherstellen). Nur, wenn die Person Kanäle in dem Team selbst löschen darf. |
| ChannelMessage.Read.All | Nachrichten der Projektkanäle im Reiter Chat lesen. |
| ChannelMessage.Send | Im Projektkanal schreiben, antworten, reagieren. |
| ChannelMessage.ReadWrite | Nur die eigenen Kanalnachrichten bearbeiten oder löschen. |
| Chat.ReadWrite | Teams-Chats lesen und schreiben; Bitte „Aufnahme anfragen“ als Chat an die Teambesitzer. |

### Firmenpostfach, Kollegen, Team

| Recht | Wofür |
|---|---|
| Mail.ReadWrite.Shared | Firmenpostfach (z. B. info@) lesen und ordnen – nur, wenn Exchange der Person Vollzugriff gibt. |
| Mail.Send.Shared | Als Firmenpostfach antworten – nur mit „Senden als“ in Exchange. |
| Calendars.ReadWrite.Shared | Kalender, die Kollegen in Outlook freigegeben haben, anzeigen und dort, wo erlaubt, Termine eintragen. |
| Contacts.ReadWrite.Shared | Kontakte im Firmenpostfach. |
| TeamMember.ReadWrite.All | Wer im Firmenteam ist (Besitzer, Mitglied); Knöpfe „Aufnehmen“ und „Zum Besitzer machen“ – nur für Teambesitzer, wie in Teams selbst. |

Wer das Firmenpostfach sieht, legt Exchange fest (Vollzugriff, „Senden als“): IT-FIRMENPOSTFACH.md.

## Warum diese drei stärkeren Rechte

Drei Rechte klingen im Zustimmungsfenster mächtiger als die übrigen. berg:work nutzt sie nur an je einem Knopf, und
immer nur so weit, wie die angemeldete Person es in Microsoft 365 ohnehin darf:

- **TeamMember.ReadWrite.All** – „Aufnehmen“ und „Zum Besitzer machen“ in der Team-Übersicht. Nur Teambesitzer können
  das, wie in Teams. Dasselbe Recht liest auch die Mitglieder (Rollen in berg:work).
- **Channel.Delete.All** – „Projekt löschen…“ mit dem Haken „Teams-Kanal löschen“: nie vorangekreuzt, mit zweiter
  Rückfrage, in Teams 30 Tage wiederherstellbar.
- **Sites.Manage.All** – legt einmal die versteckte Bibliothek „berg:work-Daten“ an. Andere Listen oder Bibliotheken
  ändert berg:work damit nicht.

## Bewusst nicht angefragt

Keine Anwendungsberechtigungen (kein Zugriff ohne angemeldete Person). Keine Rechte auf Verzeichnis, Benutzer, Gruppen
oder Rollen (`Directory.*`, `User.ReadWrite.All`, `Group.ReadWrite.All`, `RoleManagement.*`). Kein
`Sites.ReadWrite.All`/`Sites.FullControl.All`, kein `Mail.ReadWrite` für fremde Postfächer ohne Freigabe in Exchange.

---

## English: For your IT

- **One approval, then everything works.** berg:work Projects asks once for exactly the list above. An administrator
  approves once for the whole company; no further requests.
- **No berg:work server.** The app runs on the computer or phone and talks directly to Microsoft 365. Sign-in tokens
  stay in the device’s keychain. The only contact with berg:work is the update check (`updates.bergwork.app`, signed
  packages) – without any Microsoft 365 data.
- **All delegated.** berg:work always acts as the signed-in person and can never do more than that person may. No
  background access, no application permissions, no permissions on the directory, groups or roles.
- **Publisher:** berg:work, legal notice at https://bergwork.app/legal/. Contact: info@bergwork.app. **License:** Business Source License
  1.1 – free for offices of up to 3 people, for private use and for teaching and research; larger offices on request.
- **“Unverified”:** publisher verification needs a registered business and comes later; it doesn’t change the
  permissions. The publisher domain bergwork.app is confirmed through
  `https://bergwork.app/.well-known/microsoft-identity-association.json`.
- **Revoke** any time in the Entra admin center at the app “berg:work Projects” (Permissions).

The reason for each permission is shown in the app (“For your IT”) and in the PDF guide, in English when the app runs in
English.
