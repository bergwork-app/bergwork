import { scene } from '../../lib/paper.mjs';
import config from '../../../site.config.mjs';
import { escapeHtml, productMark, status } from '../../lib/html.mjs';
import { featureRow, mediaFor } from '../../lib/media.mjs';

// Deutsche Fassung von /projects/. Dieselben Aussagen wie die englische Seite (CLAIMS.md, Zeilen P01–P40), keine neuen.
export function render({ media: allMedia }) {
  const media = mediaFor(allMedia, 'de');
  const name = config.products.projects;
  return {
    current: 'projects',
    product: 'projects',
    lang: 'de',
    path: '/de/projects/',
    og: 'ogProjects',
    title: 'Projects für Microsoft 365',
    description: 'berg:work Projects ordnet Microsoft 365 nach Projekten: Dateien, Mail, Aufgaben, Teams-Chat, Kalender, Kontakte, Notizen und Zeiterfassung in einer App für Windows, macOS, Linux und Android.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('projects', 'large')}
        <p class="kicker kicker--name">${escapeHtml(name)}</p>
        <h1>Microsoft 365 <em>nach Projekten</em></h1>
        <p>Eine Desktop- und Android-App für Büros, die mit Microsoft 365 arbeiten. Wähle links ein Projekt aus, und die Reiter oben zeigen nur die zugehörigen Dateien, E-Mails, Aufgaben, Chats, Termine, Kontakte, Notizen und Auswertungen. E-Mails, Dateien und Chats bleiben in eurem Microsoft 365.</p>
        <p class="band-note">${status('Frühe Version')} <span>Für Windows, macOS, Linux und Android.</span></p>
        <p class="band-actions"><a class="button" href="/de/download/projects/">Projects herunterladen</a> <a class="button button--cream" href="${escapeHtml(config.projectsPreview('de'))}">Web-Demo öffnen</a></p>
      </div>
      ${scene('projects')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="projects-idea-title">
      <div class="section-heading">
        <p class="kicker">Überblick</p>
        <h2 id="projects-idea-title">Ein Projekt, alle Werkzeuge zusammen</h2>
      </div>
      ${featureRow(media.get('projects-take'), 'Ein Fenster statt vier Programmen', `<p>Im normalen Microsoft 365 ist die Arbeit nach Programmen getrennt: E-Mails liegen in Outlook, Dokumente in SharePoint, Aufgaben in Planner und Nachrichten in Teams. berg:work Projects ordnet diese Werkzeuge nach Projekten. Mit einem Klick auf ein Projekt links filtern alle Reiter oben auf genau diesen Auftrag.</p>
        <p>Über der Projektliste gibt es zwei weitere Ansichten: deinen persönlichen Bereich über alle Projekte hinweg sowie die Unternehmensübersicht mit allen Projekten, Personen und Vorlagen.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-features-title">
      <div class="section-heading">
        <p class="kicker">Aus der Web-Demo</p>
        <h2 id="projects-features-title">Was zu jedem Projekt gehört</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('projects-overview'), 'Projektliste', `<p>Die Unternehmensansicht zeigt alle Projekte mit Nummer, Status, Fortschritt, offenen Aufgaben, Projektleitung, Team und Termin. Jeder Ordner in eurer Projektablage erscheint automatisch als eigenes Projekt unter seinem Ordnernamen.</p>`)}
        ${featureRow(media.get('projects-files'), 'Projektdateien', `<p>Direkter Zugriff auf den jeweiligen Projektordner in SharePoint oder OneDrive, am Desktop zusätzlich auch auf Netzlaufwerken. Vorlagen legen für neue Projekte einheitliche Unterordner an.</p>`)}
        ${featureRow(media.get('projects-intake'), 'Projekt-E-Mails', `<p>Die Zahl neben deinem Namen zeigt nicht zugeordnete E-Mails im Eingang. Sobald du eine Mail einem Projekt zuordnest, wandert die gesamte Unterhaltung in den Mail-Reiter des Projekts, sodass das Team mitlesen und antworten kann. Mit „Nur für mich“ bleibt sie privat.</p>
          <p>Dein persönliches Postfach und gemeinsame Postfächer wie info@ laufen nebeneinander, während alle E-Mails in Outlook gespeichert bleiben.</p>`)}
        ${featureRow(media.get('projects-tasks'), 'Aufgaben und Boards', `<p>Verwalte Aufgaben als Board oder Tabelle mit eurem eigenen Status-Ablauf, Checklisten, Terminen und Zuständigen. Bei Geschäftskonten liegen die Aufgaben in Microsoft Planner, bei privaten Konten in Microsoft To Do.</p>`)}
        ${featureRow(media.get('projects-chat'), 'Teams-Chat', `<p>Nachrichten, Erwähnungen, Reaktionen und Antworten direkt im Projektkanal von Microsoft Teams. Mit Freigabe durch eure IT erhält jedes neue Projekt automatisch einen eigenen Kanal.</p>`)}
        ${featureRow(media.get('projects-calendar'), 'Kalender und Zeiterfassung', `<p>Zeigt die Outlook-Termine des Projekts zusammen mit erfassten Arbeitszeiten, sofern euer Büro die optionale Stempeluhr aktiviert hat.</p>`)}
        ${featureRow([media.get('projects-contacts'), media.get('projects-notes')], 'Kontakte und Notizen', `<p>Ordne Kontakte nach frei wählbaren Rollen wie Auftraggeber, Partner, Rechnungsempfänger oder Dienstleister zu. Projektnotizen werden als OneNote-Seiten geführt.</p>`)}
        ${featureRow(media.get('projects-insights'), 'Stunden und Budget', `<p>Die optionale Auswertung fasst erfasste Stunden nach Aufgabe und Woche, den Budgetverbrauch und noch nicht abgerechnete Beträge zusammen.</p>`)}
        ${featureRow(media.get('projects-drag'), 'Ziehen zwischen Reitern', `<p>Ziehe eine Datei auf den Mail-Reiter, um sie an eine neue E-Mail anzuhängen, oder ziehe eine Mail auf Aufgaben, um daraus eine Aufgabe zu erstellen. Mit <kbd>Strg</kbd> <kbd>K</kbd> durchsuchst du Projekte, Mails, Dateien und Befehle; jede Zeile bietet zudem ein eigenes Kontextmenü.</p>`)}
      </div>
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-setup-title">
      <div class="section-heading">
        <p class="kicker">Einrichtung</p>
        <h2 id="projects-setup-title">Schnell eingerichtet mit Vorlagen</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('projects-setup'), 'Unternehmensvorlagen', `<p>Wähle eine Vorlage, zum Beispiel „Allgemein“ oder „Agentur“. Du kannst auch ohne Vorlage starten. Die Vorschau zeigt Status-Ablauf, Projekteigenschaften, Ordnerstruktur, Projektnummern und aktive Module. Ablage, Team und Module richtest du Schritt für Schritt ein.</p>
          <p>Die Ersteinrichtung dauert etwa drei Minuten. Jeder Schritt lässt sich überspringen und später jederzeit in den Einstellungen anpassen.</p>`)}
      </div>
    </section>

    <section class="commitments ruled-section" aria-labelledby="projects-m365-title">
      <div class="section-heading">
        <p class="kicker">Microsoft 365</p>
        <h2 id="projects-m365-title">E-Mails und Dateien bleiben dort</h2>
        <p>berg:work Projects arbeitet direkt mit eurem vorhandenen Microsoft 365 und legt keine zweite Cloud für eure Bürodaten an.</p>
      </div>
      <div class="commitment-grid">
        <article><h3>Kein berg:work-Server</h3><p>Die App spricht direkt mit Microsoft 365. E-Mails bleiben in Outlook, Dateien in OneDrive und SharePoint, Chats in Teams, Aufgaben in Planner und Notizen in OneNote. Auch eigene Daten wie Projektangaben, Einstellungen und Zeiteinträge speichert die App als Dateien in eurem Microsoft 365. Ein berg:work-Konto wird nicht benötigt.</p></article>
        <article><h3>Einmalige Freigabe</h3><p>Die App fragt alle nötigen Berechtigungen in einem Schritt an. Ein Administrator stimmt einmal für die gesamte Firma zu, danach erscheinen keine weiteren Abfragen. In kleineren Büros kannst du die Freigabe direkt beim Anmelden erteilen.</p></article>
        <article><h3>Infos für die IT</h3><p>Alle Berechtigungen mit Begründung, die Schritte zur Freigabe und zum Widerruf stehen gebündelt auf einer Seite: <a href="/de/projects/it/">Infos für die IT</a>. Dieselbe Übersicht samt Freigabe-Link zeigt auch die App.</p></article>
        <article><h3>Lokal oder als Demo</h3><p>Starte lokal mit dem OneDrive-Ordner auf deinem Rechner oder teste zuerst das Beispielbüro. Meldest du dich später bei Microsoft 365 an, kommen Mail, Kalender, Teams und Cloud-Ablage hinzu.</p></article>
        <article><h3>Geschäftlich und privat</h3><p>Mit einem privaten Microsoft-Konto funktionieren eigene E-Mails, Kalender, Dateien und To Do. Teams, gemeinsame Postfächer und SharePoint erfordern ein Geschäftskonto.</p></article>
        <article><h3>Deutsch und Englisch</h3><p>Die Oberfläche richtet sich automatisch nach deiner Systemsprache auf Deutsch oder Englisch.</p></article>
      </div>
    </section>

    <section class="feature-section ruled-section" aria-labelledby="projects-privacy-title">
      <div class="section-heading">
        <p class="kicker">Netzwerk und Speicher</p>
        <h2 id="projects-privacy-title">Verbindungen und lokale Daten</h2>
      </div>
      <ul class="plain-list">
        <li><strong>Microsoft 365:</strong> Die Anmeldung läuft über login.microsoftonline.com, der Datenabgleich über Microsoft Graph, SharePoint und OneDrive, also dieselben Dienste wie bei Outlook und Teams.</li>
        <li><strong>Update-Prüfung:</strong> Am Desktop ruft die App regelmäßig eine kleine Versionsdatei von updates.bergwork.app ab (ausgeliefert über Cloudflare). Wie bei jedem Webserver sieht Cloudflare dabei deine IP-Adresse. Daten aus Projekten oder Microsoft 365 werden nicht übertragen.</li>
        <li><strong>Keine Telemetrie:</strong> Keine Nutzungsstatistik, keine Absturzberichte und keine Werbung. Anmelde-Tokens liegen im Schlüsselspeicher deines Systems (Windows-Anmeldeinformationsverwaltung oder Linux Secret Service), nie im Klartext auf der Festplatte.</li>
        <li><strong>Lokale Arbeitskopie:</strong> Im Datenordner der App liegt eine lokale Kopie mit stündlichen Sicherungen sowie einer zusätzlichen Sicherung vor jedem Update.</li>
        <li><strong>Für KI-Assistenten und Skripte:</strong> Eine optionale lokale Schnittstelle (REST und MCP) läuft ausschließlich auf deinem Gerät (127.0.0.1) für Claude Code, Codex, Claude Desktop und VS Code. Sie ist standardmäßig ausgeschaltet und fragt vor Änderungen nach, sofern du nichts anderes einstellst.</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="projects-updates-title">
      <div><p class="kicker">Updates</p><h2 id="projects-updates-title">Updates direkt in der App</h2></div>
      <div>
        <p>Gibt es eine neue Version, erscheint in der Titelleiste „Update bereit – neu starten“. Ein Klick zeigt dir, was neu ist, und von dort startest du das Update. Vorher sichert die App deine Daten.</p>
        <p>Das geht unter Windows und mit dem Linux-AppImage. Für das .deb-Paket holst du dir die neue Version von der <a href="/de/download/projects/">Downloadseite</a>.</p>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="projects-notes-title">
      <div class="section-heading">
        <p class="kicker">Aktueller Stand</p>
        <h2 id="projects-notes-title">Hinweise zur frühen Version</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>Frühe Version:</strong> Die App befindet sich in aktiver Entwicklung und erhält regelmäßig Updates direkt in der Anwendung.</li>
        <li><strong>Windows SmartScreen:</strong> Der Windows-Installer ist noch nicht signiert. SmartScreen warnt beim ersten Start („Weitere Informationen“ › „Trotzdem ausführen“); ist die intelligente App-Steuerung aktiv, blockiert Windows unsignierte Installer. Die <a href="/de/download/projects/">Download-Seite</a> erklärt die Schritte im Detail.</li>
        <li><strong>Microsoft-Anmeldung:</strong> Im Zustimmungsdialog zeigt Microsoft den Herausgeber derzeit noch als „nicht überprüft“ an.</li>
        <li><strong>Unterstützte Systeme:</strong> 64-Bit-Windows, macOS (Intel und Apple-Chips, geprüft mit macOS 15), 64-Bit-Linux (x86-64) und Android. Eine iPhone-Version gibt es nicht.</li>
      </ul>
    </section>

    <section class="cta-band" aria-labelledby="projects-cta-title">
      <h2 id="projects-cta-title">berg:work Projects testen</h2>
      <p>Probiere die Web-Demo mit Beispieldaten direkt im Browser aus, ohne Installation und ohne Anmeldung.</p>
      <div class="cta-actions">
        <a class="button" href="${escapeHtml(config.projectsPreview('de'))}">Web-Demo öffnen</a>
        <a class="button button--cream" href="/de/download/projects/">Projects herunterladen</a>
      </div>
    </section>`,
  };
}
