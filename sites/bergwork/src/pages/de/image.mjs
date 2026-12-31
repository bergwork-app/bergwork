import { scene, devices } from '../../lib/paper.mjs';
import config from '../../../site.config.mjs';
import { escapeHtml, productMark } from '../../lib/html.mjs';
import { featureRow, mediaFor } from '../../lib/media.mjs';

// Deutsche Fassung von /image/. Bilder wie auf der englischen Seite, mit deutschen Alt-Texten.
export function render({ media: allMedia }) {
  const media = mediaFor(allMedia, 'de');
  return {
    current: 'image',
    product: 'image',
    lang: 'de',
    path: '/de/image/',
    og: 'ogImage',
    title: 'Bildeditor mit Ebenen',
    description: 'berg:work Image ist ein Bildeditor mit Ebenen, lokalem Freistellen, Masken, Korrekturebenen, Vektorformen, Text und Exportvorschau. Läuft im Browser auf Fernwork oder als Desktop-App.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('image', 'large')}
        <p class="kicker kicker--name">${escapeHtml(config.products.image)}</p>
        <h1>Bilder bearbeiten <em>in Ebenen</em></h1>
        <p>Stelle Motive frei, kombiniere Bilder, retuschiere Details und exportiere in gängige Web- und Druckformate direkt auf deinem Computer. Deine Fotos werden nicht hochgeladen.</p>
        <p>Den gemeinsamen Editor kannst du im Browser über Fernwork Image Pro testen.</p>
        <p class="band-actions"><a class="button" href="/de/download/image/">berg:work Image herunterladen</a> <a class="text-link" href="https://fernwork.net/tools/image-pro?sample">Mit Beispielfoto testen <span aria-hidden="true">→</span></a></p>
      </div>
      ${scene('image')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="image-move-title">
      <div class="section-heading">
        <p class="kicker">Browser-Vorschau</p>
        <h2 id="image-move-title">Arbeiten mit Ebenen</h2>
      </div>
      ${featureRow(media.get('image-move'), 'Vom Foto zur Montage', `<p>Entferne den Hintergrund eines Fotos, setze es in eine neue Szene, skaliere und drehe es, ergänze eine Überschrift mit Schatten und stimme die Farben per Gradationskurve ab. Jedes Element bleibt auf einer eigenen Ebene und lässt sich später verschieben, ausblenden oder anpassen.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="image-features-title">
      <div class="section-heading">
        <p class="kicker">Werkzeuge</p>
        <h2 id="image-features-title">Vom Freistellen bis zum Export</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('image-cutout'), 'Freistellen auf dem eigenen Rechner', `<p>Entferne Hintergründe mit einem Klick lokal auf deinem Computer. Das Ergebnis wird als Ebenenmaske gespeichert, sodass die Originalpixel erhalten bleiben und du Kanten mit dem Pinsel nacharbeiten kannst.</p>`)}
        ${featureRow(media.get('image-transform'), 'Ebenen transformieren', `<p>Skaliere und drehe Ebenen direkt über die Griffe auf der Arbeitsfläche oder gib exakte Position, Größe und Winkel ein. Spiegeln und Verzerren sind ebenfalls enthalten.</p>`)}
        ${featureRow(media.get('image-layers'), 'Ebenen und Masken', `<p>Unterstützt Ebenengruppen, Pixel- und Vektormasken, Schnittmasken, Deckkraft und Fläche, Sperren, Farbmarkierungen, 27 Füllmethoden sowie eine Ebenensuche.</p>`)}
        ${featureRow(media.get('image-curves'), 'Korrekturebenen', `<p>Wende Gradationskurven, Tonwerte, Farbton und Sättigung, Belichtung, Verlaufsumsetzung und Farblookups auf eigenen Ebenen an, die jederzeit wieder geöffnet und angepasst werden können.</p>`)}
        ${featureRow(media.get('image-text'), 'Bearbeitbarer Text', `<p>Erstelle Punkt- und Flächentext mit Typografie-Optionen und OpenType-Funktionen. Der Text bleibt direkt auf der Arbeitsfläche bearbeitbar.</p>`)}
        ${featureRow(media.get('image-shapes'), 'Vektorformen und Pfade', `<p>Zeichne Bézier-Pfade mit dem Zeichenstift und verschiebe Ankerpunkte samt Kurvengriffen per Direktauswahl. Parametrische Formen, boolesche Operationen und Vektormasken bleiben in jeder Größe scharf.</p>`)}
        ${featureRow(media.get('image-styles'), 'Live-Ebenenstile', `<p>Ergänze Schlagschatten, Kontur, Schein nach außen sowie Farb- und Verlaufsüberlagerungen direkt auf Text, Formen und Bildebenen.</p>`)}
        ${featureRow(media.get('image-selection'), 'Auswahlwerkzeuge', `<p>Wähle Bereiche nach Farbbereich, Rechteck, Ellipse, Lasso, Polygon, Zauberstab oder Maskierungsmodus aus, inklusive weicher Kante und Kantenverfeinerung.</p>`)}
        ${featureRow(media.get('image-export'), 'Export mit Vorschau', `<p>Exportiere als PNG, JPEG, WebP, AVIF oder TIFF mit Live-Vorschau und geschätzter Dateigröße vor dem Speichern. Exportiere ganze Dokumente, Zeichenflächen oder einzelne Ebenen in 1×, 2× und 3×.</p>`)}
      </div>
      <p class="also-line"><strong>Weitere Werkzeuge:</strong> Pinsel und Radierer mit Stiftdruck, Reparaturpinsel, Kopierstempel, inhaltsbasiertes Füllen, Abwedeln und Nachbelichten, Live-Filter (Weichzeichnen, Rauschen, Scharfzeichnen, Objektivkorrektur, Entrauschen), Zeichenflächen sowie Import von PNG, JPEG, TIFF, HEIC, WebP, AVIF und GIF mit Farbprofilen.</p>
    </section>

    <section class="evidence-strip" aria-labelledby="measured-title">
      <div class="section-heading">
        <p class="kicker">Messwerte</p>
        <h2 id="measured-title">Für große Dateien gebaut</h2>
      </div>
      <div class="evidence-grid">
        <article><p class="big-number">200 MP</p><h3>Große Dokumente</h3><p>Ein Dokument mit 20 Ebenen und 200 Megapixeln wurde gespeichert, wieder geöffnet und Pixel für Pixel im Browser und im Desktop-Build geprüft.</p></article>
        <article><p class="big-number">0,9 MB</p><h3>Startgröße</h3><p>Dein Browser lädt unter 1 MB herunter, und der Editor ist nach ein bis zwei Sekunden einsatzbereit (gemessen am 24. Oktober 2026, Laptop, leerer Cache).</p></article>
        <article><p class="big-number">16 Bit</p><h3>Farbtiefe</h3><p>Dokumente unterstützen 16 Bit pro Kanal, und PNG-, JPEG- sowie TIFF-Dateien mit Farbprofil werden passend konvertiert.</p></article>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="image-limits-title">
      <div class="section-heading">
        <p class="kicker">Aktuelle Grenzen</p>
        <h2 id="image-limits-title">Was heute noch fehlt</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>PSD-Dateien:</strong> PSD-Dateien öffnen mit ihren Ebenen, allerdings werden noch nicht alle Effekte vollständig übernommen. Das Speichern als PSD funktioniert.</li>
        <li><strong>Objektauswahl:</strong> Das Auswählen von Objekten per Klick läuft lokal, dauert derzeit aber 14 bis 22 Sekunden pro Durchgang.</li>
        <li><strong>RAW-Fotos:</strong> DNG-Dateien öffnen im Browser; andere Kamera-RAW-Formate benötigen die Desktop-App.</li>
        <li><strong>Smartphones:</strong> Der Editor startet auf dem Handy, die Oberfläche ist aber für einen größeren Bildschirm mit Maus oder Stift ausgelegt.</li>
      </ul>
    </section>

    <section class="non-goals" aria-labelledby="non-goals-title">
      <div class="section-heading">
        <p class="kicker">Abgrenzung</p>
        <h2 id="non-goals-title">Bewusst nicht enthalten</h2>
      </div>
      <ul class="tag-list">
        <li>3D</li><li>Video und Zeitleisten</li><li>Animation</li><li>Slices für Web-Layouts</li><li>Zusammenarbeit in der Cloud</li><li>Stock- oder Vorlagenshop</li><li>Plug-in-Marktplatz</li><li>Plug-ins anderer Editoren</li><li>Pixelgleiche Darstellung zu anderen Editoren</li><li>Farbauszüge für den Druck</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="image-desktop-title">
      <div><p class="kicker">Desktop</p><h2 id="image-desktop-title">Eigene App</h2>${devices()}</div>
      <div>
        <p>berg:work Image gibt es auch als frühe Desktop-App für Windows, macOS und Linux, mit eigenem Fenster und direktem Öffnen und Speichern auf der Festplatte.</p>
        <p>Auf Wunsch lassen sich lokale KI-Assistenten wie Claude Code, Codex, Claude Desktop oder VS Code direkt auf deinem Rechner verbinden, ohne berg:work-Server.</p>
        <a class="button button--cream" href="/de/download/image/">berg:work Image herunterladen</a>
      </div>
    </section>

    <section class="cta-band" aria-labelledby="image-cta-title">
      <h2 id="image-cta-title">Bildeditor ausprobieren</h2>
      <p>Läuft direkt im Browser auf Fernwork, ohne Installation und ohne Upload.</p>
      <div class="cta-actions">
        <a class="button" href="https://fernwork.net/tools/image-pro">Image Pro auf Fernwork öffnen</a>
        <a class="button button--cream" href="https://fernwork.net/tools/image-pro?sample">Beispielfoto öffnen</a>
      </div>
    </section>`,
  };
}
