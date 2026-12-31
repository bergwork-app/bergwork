import config from '../../../site.config.mjs';
import { escapeHtml } from '../../lib/html.mjs';

// Datenschutzerklärung für bergwork.app und die berg:work-Apps (Desktop und Android). Inhaltlich gleich /privacy/
// (CLAIMS.md C56–C60, C71, C77–C79). Was die Apps senden, ist im Code geprüft (Bericht
// ~/Workspace/finish-fernwork/rechtstexte/BERICHT.md, 20.12.2026); bei neuen Verbindungen hier nachtragen.
export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'privacy',
    lang: 'de',
    path: '/de/privacy/',
    title: 'Datenschutz',
    description: 'Datenschutzerklärung für bergwork.app und die berg:work-Apps: keine Cookies, keine Statistik, kein berg:work-Server für deine Daten.',
    body: `<header class="page-band"><div><p class="kicker">Rechtliches</p><h1>Datenschutz</h1><p>Datenschutzerklärung für bergwork.app und die Apps berg:work Projects, PDF und Image auf Computer und Handy. Stand: 28. Dezember 2026.</p></div></header>
    <article class="prose-card">
      <h2>Überblick</h2>
      <ul>
        <li>Die Apps laufen auf deinem Gerät. Deine Dateien, Bilder, Mails und Projekte schicken sie nicht an uns. Es gibt kein berg:work-Konto und keinen berg:work-Server für deine Daten.</li>
        <li>Keine Statistik, keine Absturzberichte, keine Werbung, keine Cookies.</li>
        <li>Was wir sehen können: wie bei jedem Webserver die IP-Adresse, wenn du diese Webseite öffnest, etwas herunterlädst oder eine App nach Updates sucht. Und deine Mail, wenn du uns schreibst.</li>
        <li>berg:work Projects spricht direkt mit Microsoft 365. Für diese Daten ist eure Firma bzw. ihr Vertrag mit Microsoft maßgeblich, nicht wir.</li>
      </ul>

      <h2>1. Verantwortlicher</h2>
      <p>Verantwortlich nach Art. 4 Nr. 7 DSGVO ist:</p>
      <address>Florian Fischer<br />Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a><br />Deutschland<br />E-Mail: <a href="mailto:${mail}">${mail}</a></address>
      <p>Einen Datenschutzbeauftragten müssen wir nicht benennen.</p>

      <h2>2. Die Webseite bergwork.app</h2>
      <p><strong>Hosting und Serverprotokolle.</strong> Die Webseite wird über Cloudflare Workers ausgeliefert (Cloudflare, Inc., USA). Um die Seiten auszuliefern und vor Angriffen zu schützen, verarbeitet Cloudflare Serverprotokolle mit IP-Adresse, Zeitpunkt, aufgerufener Adresse, Browserkennung und TLS-Angaben. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO: unser berechtigtes Interesse an einer sicheren, funktionierenden Webseite. Cloudflare verarbeitet Daten auch in den USA; Cloudflare ist nach dem EU-US Data Privacy Framework zertifiziert, zusätzlich gelten Standardvertragsklauseln.</p>
      <p><strong>Keine Cookies, keine Statistik, nichts von Dritten.</strong> Die Webseite setzt keine Cookies und nutzt keine Statistik und keine Zählpixel. Schriften, Skripte, Bilder und Videos kommen von bergwork.app selbst. Die Seiten nutzen weder localStorage noch sessionStorage.</p>
      <p><strong>Offline-Speicher.</strong> Ein Service Worker legt Kopien der Seiten im Cache deines Browsers ab, damit die Seite auch offline öffnet. Darin liegen nur Dateien der Seite. Du kannst sie über die Website-Daten deines Browsers löschen.</p>
      <p><strong>Vorschau von Projects.</strong> Die Vorschau unter /demo/projects/ läuft mit Beispieldaten in deinem Browser, ohne Anmeldung.</p>
      <p><strong>Downloads.</strong> Die Downloads liegen auf updates.bergwork.app, ebenfalls bei Cloudflare (R2-Speicher). Es gelten die Serverprotokolle oben.</p>
      <p><strong>Freigabe-Seite für die IT.</strong> Nach der Zustimmung im Microsoft-Portal leitet Microsoft auf bergwork.app/freigabe weiter. Die Seite zeigt das Ergebnis an (etwa die Kennung eures Microsoft-Verzeichnisses oder Microsofts Fehlermeldung) und speichert nichts davon; die aufgerufene Adresse steht wie jede andere in den Serverprotokollen.</p>
      <p><strong>Browser-Werkzeuge auf Fernwork.</strong> PDF- und Bild-Werkzeuge im Browser liegen auf fernwork.net. Folgst du einem Link dorthin, gilt die <a href="https://fernwork.net/de/legal/privacy">Datenschutzerklärung von Fernwork</a>.</p>

      <h2>3. Die Apps: was für alle gilt</h2>
      <ul>
        <li>Die Apps verarbeiten deine Dateien und Daten auf deinem Gerät. Sie schicken uns keine Inhalte, keine Nutzungsstatistik und keine Absturzberichte.</li>
        <li>Einstellungen, zuletzt geöffnete Dateien, Fensterpositionen und Wiederherstellungsdaten nach einem Absturz liegen im Datenordner der App auf deinem Gerät. Sie bleiben dort, bis du sie oder die App löschst.</li>
        <li>Links, die du in einer App anklickst (auch die zu diesen Seiten), öffnet dein Browser; dann gilt, was die jeweilige Seite tut.</li>
      </ul>

      <h2>4. berg:work Projects</h2>
      <p><strong>Microsoft 365.</strong> Projects meldet sich mit deinem Microsoft-Konto an (login.microsoftonline.com) und liest und schreibt Mails, Termine, Kontakte, Aufgaben, Notizen, Dateien, Teams-Kanäle und Chats direkt bei Microsoft (Microsoft Graph, SharePoint, OneDrive, Outlook). Auch die eigenen Daten der App (Projektangaben, Einrichtung, Zeiten, der Gerätename) legt sie als Dateien in eurem Microsoft 365 ab. Diese Verbindungen gehen direkt von deinem Gerät zu Microsoft, nicht über uns. Verantwortlich für die Daten in eurem Microsoft 365 ist eure Organisation; Microsoft verarbeitet sie nach ihrem Vertrag mit Microsoft. Wir haben keinen Zugriff darauf. Die App nutzt dazu eine App-Registrierung des Anbieters bei Microsoft; Anmeldeprotokolle schreibt Microsoft in das Verzeichnis eurer Organisation.</p>
      <p><strong>Anmeldung.</strong> Das Anmelde-Token liegt im Schlüsselspeicher deines Systems (Windows-Anmeldeinformationsverwaltung, macOS-Schlüsselbund, unter Linux der Secret Service, unter Android verschlüsselt mit einem Schlüssel aus dem Android Keystore), nie im Klartext auf der Platte.</p>
      <p><strong>Auf deinem Gerät.</strong> Eine Arbeitskopie eurer Daten (Mails, Termine, Chats, Dateilisten, Zeiten) mit stündlichen Sicherungen und einer vor jedem Update, ein Suchindex und ein Protokoll für die Fehlersuche, aus dem Anmeldedaten und Mailadressen entfernt werden.</p>
      <p><strong>Updates.</strong> Unter Windows, macOS und Linux holt die App 20 Sekunden nach dem Start und danach regelmäßig (stabiler Kanal alle 4 Stunden, Testkanal alle 10 Minuten) eine kleine Datei von updates.bergwork.app (Cloudflare R2), in der die neueste Version steht. Dabei sieht Cloudflare deine IP-Adresse und den Kanal (stabil oder Test), nicht deine Daten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO: dein und unser Interesse an sicherer, aktueller Software. Die Android-Fassung sucht nicht nach Updates.</p>
      <p><strong>Nur wenn du es auslöst.</strong></p>
      <ul>
        <li><strong>Karte:</strong> Klickst du bei einer Adresse auf „Karte zeigen“ (oder wählst „Immer zeigen“), lädt die App Kartenbilder von basemap.de (Bundesamt für Kartographie und Geodäsie); dabei sieht der Dienst deine IP-Adresse und den Kartenausschnitt. Links zu Google Maps öffnet dein Browser.</li>
        <li><strong>Bilder in Mails:</strong> Bilder von fremden Servern in Mails lädt die App erst, wenn du „Bilder laden“ wählst; dann sieht der Absender-Server deine IP-Adresse.</li>
        <li><strong>Kalender-Abos</strong> (webcal-Links) lädt die App von der Adresse im Link.</li>
        <li><strong>Automationen</strong> dürfen nur die Server erreichen, die du beim Freigeben erlaubst.</li>
        <li><strong>Lokale Schnittstelle</strong> (REST und MCP für Skripte und KI-Agenten): aus, bis du sie einschaltest, und nur auf deinem eigenen Gerät erreichbar (127.0.0.1). Was ein verbundenes Programm mit Daten tut, regeln dessen Anbieter.</li>
        <li><strong>Protokoll-ZIP:</strong> wird nur auf Knopfdruck auf deinem Gerät gespeichert. Namen, Pfade und Mailadressen sind darin durch Kürzel ersetzt. Es geht nur an jemanden, wenn du es selbst schickst.</li>
      </ul>
      <p><strong>Android.</strong> Die App braucht Internet und darf Erinnerungen zu einer bestimmten Uhrzeit zeigen. Erinnerungen entstehen auf dem Gerät; es gibt keinen Push-Server.</p>

      <h2>5. berg:work PDF</h2>
      <p>PDF bearbeitet deine Dokumente nur auf deinem Gerät. Gespeichert werden auf dem Gerät: zuletzt geöffnete Dateien, offene Dokumente samt Bearbeitungsschritten (zur Wiederherstellung nach einem Absturz), deine gespeicherten Unterschriften, zuletzt genutzte Farben und Befehle.</p>
      <p><strong>Updates.</strong> Unter Windows und als Linux-AppImage fragt die App kurz nach dem Start und danach regelmäßig bei updates.bergwork.app (Cloudflare R2) nach der neuesten Version und lädt sie herunter. Cloudflare sieht dabei deine IP-Adresse und den Kanal, nicht deine Dateien. Die Rechtsgrundlage ist dieselbe wie bei Projects. Das .deb-Paket sucht nicht nach Updates.</p>
      <p><strong>Nur wenn du es auslöst:</strong> Texterkennung (OCR) in einer Sprache, die nicht mitgeliefert ist (mitgeliefert: Deutsch, Englisch, Französisch, Spanisch, Italienisch, Portugiesisch), lädt die Sprachdatei einmal von jsDelivr (cdn.jsdelivr.net) und behält sie. jsDelivr sieht dabei deine IP-Adresse und welche Sprachdatei, nicht dein Dokument. Die Diagnose für eine Fehlermeldung („Copy diagnostics“) landet nur in deiner Zwischenablage.</p>
      <p><strong>Drucken unter Android.</strong> Beim Drucken gibt die App das Dokument so, wie es auf dem Bildschirm steht, an den Android-Druckdialog und an den Drucker oder Druckdienst, den du dort wählst; was dieser Dienst damit macht, liegt bei ihm. Solange der Druckauftrag läuft, läuft die App als Vordergrunddienst mit dem Hinweis „Druck läuft“, damit Android sie nicht mittendrin beendet (Rechte „Dienst im Vordergrund“ und „Dienst im Vordergrund, besondere Verwendung“, ohne Rückfrage erteilt). Die Kopie für den Drucker liegt im privaten Ordner der App und wird nach dem Auftrag gelöscht.</p>

      <h2>6. berg:work Image</h2>
      <p>Image bearbeitet deine Bilder nur auf deinem Gerät und läuft ohne Internet. Gespeichert werden auf dem Gerät: zuletzt geöffnete Dateien, Wiederherstellungsdaten, Pinsel-Vorgaben und Fenster-Einstellungen.</p>
      <p><strong>Updates.</strong> Unter Windows und als Linux-AppImage fragt die App kurz nach dem Start und danach regelmäßig bei updates.bergwork.app (Cloudflare R2) nach der neuesten Version und lädt sie herunter. Cloudflare sieht dabei deine IP-Adresse und den Kanal, nicht deine Dateien. Die Rechtsgrundlage ist dieselbe wie bei Projects. Das .deb-Paket sucht nicht nach Updates.</p>
      <p><strong>Nur wenn du es auslöst:</strong> Größere KI-Modelle lädt die App beim ersten Gebrauch einmal herunter und behält sie. Die Modelle für bessere Freistellung und Objektauswahl kommen von updates.bergwork.app (Cloudflare R2) und nur ersatzweise von Hugging Face (huggingface.co, USA). Das Modell zum Vergrößern kommt von Hugging Face. Der jeweilige Dienst sieht dabei deine IP-Adresse und welches Modell, nie deine Bilder.</p>

      <h2>7. Wenn du uns schreibst</h2>
      <p>Schreibst du an ${mail} (auch über „Für Firmen“ in einer App), verarbeiten wir deine Adresse und was du schreibst, um zu antworten, bei einer Anfrage nach einer Firmenlizenz auch für das Angebot (Art. 6 Abs. 1 lit. b und f DSGVO). Gesendet wird erst, wenn du die Mail in deinem Mailprogramm selbst abschickst. Die Adresse leitet Cloudflare (Email Routing) an ein Postfach bei Google (Gmail, Google Ireland Ltd.; Daten können auch in den USA verarbeitet werden, Google ist nach dem EU-US Data Privacy Framework zertifiziert). Wir löschen Mails, wenn sie erledigt sind, außer Gesetze verlangen, sie aufzubewahren (etwa Geschäftsbriefe bis zu 6 Jahre).</p>

      <h2>8. Deine Rechte</h2>
      <p>Du hast das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) und Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21). Schreib dazu an <a href="mailto:${mail}">${mail}</a>. Du kannst dich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren (Art. 77), etwa beim Landesbeauftragten für den Datenschutz und die Informationsfreiheit Baden-Württemberg, Heilbronner Straße 35, 70191 Stuttgart.</p>
      <p>Weil die Apps deine Inhalte nicht an uns schicken, haben wir dazu nichts, worüber wir Auskunft geben oder was wir löschen könnten; diese Daten liegen auf deinem Gerät bzw. in eurem Microsoft 365.</p>

      <h2>9. Änderungen</h2>
      <p>Ändern sich die Apps oder die Webseite, passen wir diese Erklärung an. Es gilt die Fassung auf dieser Seite; das Datum oben zeigt den Stand.</p>
      <p>Weiter: <a href="/de/terms/">Nutzungsbedingungen</a> · <a href="/de/legal/">Impressum</a></p>
    </article>`,
  };
}
