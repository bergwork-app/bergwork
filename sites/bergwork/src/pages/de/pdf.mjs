import { scene, devices } from '../../lib/paper.mjs';
import config from '../../../site.config.mjs';
import { isPublished } from '../../../downloads.config.mjs';
import { escapeHtml, productMark } from '../../lib/html.mjs';
import { dateExample, featureRow, mediaFor } from '../../lib/media.mjs';

// Deutsche Fassung von /pdf/. Bilder wie auf der englischen Seite (Aufnahmen der Web-App), mit deutschen Alt-Texten.
export function render({ assets, media: allMedia }) {
  const android = isPublished('pdf', 'android');
  const media = mediaFor(allMedia, 'de');
  return {
    current: 'pdf',
    product: 'pdf',
    lang: 'de',
    path: '/de/pdf/',
    og: 'ogPdf',
    title: 'PDF-Editor',
    description: 'berg:work PDF bearbeitet vorhandenen Text, Bilder und Zeichnungen direkt in PDF-Dateien, verwaltet Seiten, schwärzt endgültig, unterschreibt Dokumente und erkennt Text per lokalem OCR.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('pdf', 'large')}
        <p class="kicker kicker--name">${escapeHtml(config.products.pdf)}</p>
        <h1>PDF-Inhalte <em>direkt ändern</em></h1>
        <p>Bearbeite Text, Bilder und Zeichnungen direkt in einer bestehenden PDF-Datei und speichere ein reguläres PDF. Den gemeinsamen Editor kannst du im Browser über Fernwork PDF Tools nutzen. Deine Datei bleibt auf deinem Computer.</p>
        <p class="band-actions"><a class="button" href="/de/download/pdf/">berg:work PDF herunterladen</a> <a class="text-link" href="https://fernwork.net/tools/pdf-tools?sample">Mit Beispiel-PDF testen <span aria-hidden="true">→</span></a></p>
      </div>
      ${scene('pdf')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="pdf-move-title">
      <div class="section-heading">
        <p class="kicker">Browser-Vorschau</p>
        <h2 id="pdf-move-title">Objekte direkt bearbeiten</h2>
      </div>
      ${featureRow(media.get('pdf-move'), 'Auswählen, verschieben und umschreiben', `<p>Im Modus <strong>Edit PDF</strong> lassen sich Textzeilen, Bilder und Zeichnungen einzeln greifen. Verschiebe Überschriften, bewege eine Zeichnung samt Beschriftung oder tippe nach einem Doppelklick direkt in der Zeile.</p>
        <p>Jeder Schritt lässt sich rückgängig machen, und deine Originaldatei bleibt unverändert, bis du speicherst.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="pdf-features-title">
      <div class="section-heading">
        <p class="kicker">Werkzeuge</p>
        <h2 id="pdf-features-title">Was du im PDF ändern kannst</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(null, 'Text in der Originalschrift ändern', `<p>Klicke auf eine Textzeile, um Wörter oder Zahlen anzupassen. Schriftart, Größe, Stil und Farbe stammen aus dem PDF, und gemischte Formatierungen bleiben beim Rückgängigmachen, Speichern und erneuten Öffnen erhalten.</p>`, { example: dateExample(assets.home, 'de') })}
        ${featureRow(media.get('pdf-replace'), 'Suchen und Ersetzen', `<p>Mit Strg+H durchsuchst du das ganze Dokument und ersetzt Treffer einzeln oder alle auf einmal, auf Wunsch nur bei gleicher Groß- und Kleinschreibung oder als ganzes Wort. Was sich nicht ersetzen lässt, steht mit Grund in einer Liste.</p>`)}
        ${featureRow(media.get('pdf-select-many'), 'Mehrere Objekte auf einmal markieren', `<p>Ziehe einen Auswahlrahmen über eine Tabelle oder Grafik, um alle Zellen und Linien gemeinsam auszuwählen. Danach lassen sie sich zusammen verschieben, gruppieren oder ausrichten.</p>`)}
        ${featureRow(media.get('pdf-precise'), 'Genaue Maße und Pfadpunkte', `<p>Im Eigenschaften-Bereich gibst du exakte X/Y-Koordinaten, Breite, Höhe und Drehwinkel ein, richtest Objekte an der Seite aus, drehst um 90° oder verschiebst einzelne Pfadpunkte.</p>`)}
        ${featureRow(media.get('pdf-insert'), 'Neue Inhalte einfügen', `<p>Ergänze Text, Bilder, Rechtecke, Ellipsen, Pfeile, Freihandzeichnungen, Kommentare oder eine sichtbare Unterschrift auf jeder Seite.</p>`)}
        ${featureRow([media.get('pdf-picture'), media.get('pdf-crop')], 'Bilder ersetzen und zuschneiden', `<p>Tausche ein Bild gegen eine andere Datei aus: Das neue wird ohne Verzerrung in den alten Rahmen eingepasst. Zuschneiden geht frei oder in 1:1, 4:3 und 16:9. Abgeschnittene Bereiche bleiben im PDF, außer du wählst <strong>Delete cropped areas</strong>.</p>`)}
        ${featureRow(media.get('pdf-pages'), 'Seiten verwalten', `<p>Ordne Seiten per Ziehen der Vorschauen neu an, verdopple, drehe oder lösche sie, hänge Seiten aus einer anderen Datei an oder speichere einen Seitenbereich als eigenes PDF.</p>`)}
        ${featureRow([media.get('pdf-redaction-find'), media.get('pdf-redaction')], 'Endgültig schwärzen', `<p>Suche nach Namen oder Begriffen, prüfe jeden Treffer im Zusammenhang und markiere alle auf einmal. Beim Export werden die betroffenen Zeichen aus der Datei entfernt und nicht nur optisch überdeckt.</p>
        <p>Text in Bildern findet die Suche nicht. Auch Links, Namen von Ebenen und Seitenbeschriftungen prüfst du bitte selbst.</p>`)}
        ${featureRow(media.get('pdf-sign'), 'Unterschreiben und signieren', `<p>Zeichne, tippe oder füge eine handschriftliche Unterschrift ein, oder signiere Dokumente mit einem digitalen Zertifikat. Das Signieren läuft lokal auf deinem Gerät.</p>`)}
        ${featureRow(media.get('pdf-ocr'), 'Texterkennung (OCR) auf dem Gerät', `<p>Erkennt Text auf gescannten Seiten direkt im Browser (gemessen: 2 bis 4 Sekunden an dieser Beispielseite) und ergänzt eine durchsuchbare, kopierbare Textebene.</p>`)}
        ${featureRow(media.get('pdf-tools'), 'Weitere Dokumentwerkzeuge', `<p>Enthält Lesezeichen, Seitenzahlen, Wasserzeichen, Formulare zum Ausfüllen, Metadaten, Dateikomprimierung, Passwortschutz, Dokumentvergleich und Stapelverarbeitung.</p>`)}
      </div>
    </section>

    <section class="evidence-strip" aria-labelledby="pdf-measured-title">
      <div class="section-heading">
        <p class="kicker">Gemessen am 24. Oktober 2026 (Laptop, leerer Cache)</p>
        <h2 id="pdf-measured-title">Schneller Start, lokal verarbeitet</h2>
      </div>
      <div class="evidence-grid">
        <article><p class="big-number">1 MB</p><h3>Startgröße</h3><p>Dein Browser lädt rund 1 MB herunter und ist nach etwa zwei Sekunden bereit für ein PDF. Die PDF-Engine und die Texterkennung werden erst bei Bedarf nachgeladen.</p></article>
        <article><p class="big-number">2–4 s</p><h3>OCR einer Beispielseite</h3><p>Bei der gescannten Beispielseite oben dauerte die lokale Texterkennung auf einem Laptop 2,4 und 3,6 Sekunden.</p></article>
        <article><p class="big-number">0</p><h3>Uploads</h3><p>Der gemeinsame Editor in Fernwork PDF Tools öffnet, bearbeitet und speichert Dokumente direkt auf deinem Rechner, ohne sie hochzuladen.</p></article>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="pdf-limits-title">
      <div class="section-heading">
        <p class="kicker">Aktuelle Grenzen</p>
        <h2 id="pdf-limits-title">Was heute noch fehlt</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>Mehrzeilige Absätze:</strong> PDF-Dateien speichern Text meist Zeile für Zeile. Automatischer Zeilenumbruch über mehrere getrennte Zeilen eines Absatzes ist noch nicht umgesetzt.</li>
        <li><strong>Höhe von Textrahmen:</strong> Wenn du einen bestehenden Textrahmen schmaler ziehst, wächst er nicht automatisch nach unten mit.</li>
        <li><strong>Smartphones:</strong> Beim Tippen klappen die Werkzeugleisten zur Seite (auch im Querformat), und fokussierte Formularfelder zoomen automatisch heran. Für umfangreiche Änderungen bleibt ein größerer Bildschirm bequemer.</li>
        <li><strong>Große Scans:</strong> Sehr große gescannte PDFs öffnen und speichern noch spürbar langsam.</li>
        <li><strong>Dateien über 256 MB:</strong> Solche PDFs kannst du nur ansehen, nicht bearbeiten, speichern oder drucken.</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="pdf-desktop-title">
      <div><p class="kicker">Desktop und Mobil</p><h2 id="pdf-desktop-title">Eigene App</h2>${devices()}</div>
      <div>
        <p>berg:work PDF gibt es auch als frühe eigenständige App für ${android ? 'Windows, macOS, Linux und Android' : 'Windows, macOS und Linux (Android kommt bald)'} mit eigenem Fenster, nativen Öffnen- und Speichern-Dialogen sowie direktem Öffnen aus dem Dateimanager${android ? ' oder über „Teilen“ unter Android' : ''}.</p>
        <p>Am Computer kannst du optional lokale KI-Assistenten wie Claude Code, Codex, Claude Desktop oder VS Code verbinden, um PDFs ohne berg:work-Server auf deinem Rechner zu bearbeiten.</p>
        <a class="button button--cream" href="/de/download/pdf/">berg:work PDF herunterladen</a>
      </div>
    </section>

    <section class="cta-band" aria-labelledby="pdf-cta-title">
      <h2 id="pdf-cta-title">PDF-Editor ausprobieren</h2>
      <p>Läuft direkt im Browser auf Fernwork, ohne Installation und ohne Upload.</p>
      <div class="cta-actions">
        <a class="button" href="https://fernwork.net/tools/pdf-tools">PDF Tools auf Fernwork öffnen</a>
        <a class="button button--cream" href="https://fernwork.net/tools/pdf-tools?sample">Beispiel-PDF öffnen</a>
      </div>
    </section>`,
  };
}
