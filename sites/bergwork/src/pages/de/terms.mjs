import config from '../../../site.config.mjs';
import { escapeHtml } from '../../lib/html.mjs';

// Nutzungsbedingungen und Haftung für die berg:work-Apps und bergwork.app (englisch: ../terms.mjs, gleicher Inhalt).
// Geschrieben nach bestem Wissen, ohne Anwalt (Rückmeldung 18.12.2026); Annahmen: ~/Workspace/finish-fernwork/rechtstexte/BERICHT.md,
// offene Punkte interne Notiz legal-texts-open-points. Für zahlende Firmenkunden gilt später ein eigener Vertrag
// (Entwurf interne Notiz nutzungsbedingungen-entwurf-358).
export const TERMS_DATE_DE = '28. Dezember 2026';

export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'terms',
    lang: 'de',
    path: '/de/terms/',
    title: 'Nutzungsbedingungen',
    description: 'Nutzungsbedingungen und Haftung für die berg:work-Apps (Projects, PDF, Image) und die Webseite bergwork.app.',
    body: `<header class="page-band"><div><p class="kicker">Rechtliches</p><h1>Nutzungs&shy;bedingungen</h1><p>Für die Apps berg:work Projects, berg:work PDF und berg:work Image und für diese Webseite. Stand: ${TERMS_DATE_DE}.</p></div></header>
    <article class="prose-card">
      <h2>Überblick</h2>
      <ul>
        <li>berg:work ist kostenlos für Privatleute, für Büros und Firmen mit höchstens 3 Personen und für Schulen und Hochschulen. Arbeiten mehr Personen damit, braucht ihr eine Firmenlizenz (<a href="/de/license/">Lizenz in einfachen Worten</a>).</li>
        <li>Die Apps laufen auf deinem Gerät. Es gibt keinen berg:work-Server, der deine Dateien, Mails oder Projekte sieht.</li>
        <li>Du bist für deine Inhalte und deine Sicherungen verantwortlich. Prüfe wichtige Ergebnisse, bevor du sie weitergibst.</li>
        <li>Wir geben die Software kostenlos und ohne Gewähr. Wir haften für Vorsatz und grobe Fahrlässigkeit und wenn Leben, Körper oder Gesundheit verletzt werden.</li>
      </ul>

      <h2>1. Wer anbietet, wofür das gilt</h2>
      <p>Anbieter ist Florian Fischer (Angaben im <a href="/de/legal/">Impressum</a>). Diese Bedingungen gelten für die Apps berg:work Projects, berg:work PDF und berg:work Image auf allen Systemen (Windows, Linux, macOS, Android) samt Updates („Apps“) und für die Webseite bergwork.app. Wer eine Firmenlizenz kauft, schließt dazu einen eigenen Vertrag; was dort steht, geht diesen Bedingungen vor.</p>

      <h2>2. Wer die Apps nutzen darf</h2>
      <p>Die Apps stehen unter der Business Source License 1.1 mit einer Zusatzerlaubnis des Anbieters (die „Lizenz“). Kostenlos und ohne Anmeldung nutzen dürfen:</p>
      <ul>
        <li>Privatpersonen für private Zwecke,</li>
        <li>Organisationen mit höchstens 3 Personen für alle internen Zwecke, auch für bezahlte Arbeit für ihre Kunden,</li>
        <li>Schulen, Hochschulen und gemeinnützige Forschungseinrichtungen samt ihren Schülern, Studenten und Lehrern für Lehre, Lernen und nicht kommerzielle Forschung.</li>
      </ul>
      <p>Ausprobieren, testen und entwickeln darf jede Organisation, egal wie groß. Gezählt werden alle, die in der Organisation mitarbeiten (auch in Teilzeit, Auszubildende und freie Mitarbeiter, die überwiegend für sie arbeiten), über alle verbundenen Firmen hinweg. Wer mehr als 3 Personen hat und die Apps im Alltag nutzt, braucht eine Firmenlizenz; wer über 3 wächst, hat dafür 90 Tage Zeit. Den Preis nennen wir auf Anfrage an <a href="mailto:${mail}">${mail}</a>. Die Apps als gehosteten Dienst für andere anzubieten, erlaubt die Lizenz nicht. Maßgeblich ist der Text der Lizenz; jede Version wird vier Jahre nach ihrer Veröffentlichung Open Source (AGPL-3.0). Namen und Logos von berg:work sind nicht mitlizenziert.</p>
      <p>Die Apps enthalten Bausteine anderer unter deren eigenen Lizenzen. Die Liste steht in jeder App unter „Über“ bzw. „Lizenzen“.</p>

      <h2>3. Was die Apps sind und was nicht</h2>
      <p>Die Apps sind Programme, die auf deinem Gerät laufen. Du brauchst kein Konto bei uns. berg:work Projects arbeitet mit deinem Microsoft 365: Es meldet sich mit deinem Microsoft-Konto an und liest und schreibt deine Daten direkt bei Microsoft. Für Microsoft 365 gilt allein dein bzw. euer Vertrag mit Microsoft. Ob die App in eurem Microsoft 365 arbeiten darf, entscheidet eure IT.</p>
      <p>Die Apps sind noch jung und ändern sich oft. Wir dürfen Funktionen ändern, hinzufügen oder entfernen. Bei kostenloser Nutzung gibt es keinen Anspruch auf bestimmte Funktionen, Updates, Support oder Erreichbarkeit des Update-Servers. Ändert Microsoft seine Schnittstellen, kann eine Funktion von Projects ausfallen.</p>

      <h2>4. Deine Verantwortung</h2>
      <ul>
        <li><strong>Inhalte:</strong> Du bearbeitest nur Dateien und Daten, die du bearbeiten darfst, und hältst dich an die Gesetze.</li>
        <li><strong>Sicherungen:</strong> Sichere wichtige Dateien und Daten regelmäßig selbst. Die Sicherungen der Apps ersetzen das nicht.</li>
        <li><strong>Ergebnisse prüfen:</strong> Software macht Fehler. Prüfe Ergebnisse, auf die es ankommt, bevor du sie weitergibst, etwa bearbeitete oder geschwärzte PDFs, erkannten Text (OCR), umgewandelte Dateien und Maße. Eine sichtbare Unterschrift, die du in ein PDF setzt, ist keine qualifizierte elektronische Signatur.</li>
        <li><strong>Was du sendest:</strong> Mails, Einladungen und Nachrichten, die du mit berg:work Projects schickst, und Automationen, die du schreibst oder freigibst, verantwortest du wie in Outlook oder Teams selbst.</li>
        <li><strong>Schnittstellen und KI-Agenten:</strong> Schaltest du die lokale Schnittstelle von Projects ein und verbindest andere Programme oder KI-Agenten, gelten für diese die Bedingungen ihrer Anbieter.</li>
      </ul>

      <h2>5. Updates</h2>
      <p>Die Apps suchen unter Windows und als Linux-AppImage selbst nach Updates, laden sie und prüfen ihre Signatur, bevor sie sie installieren. Die Android-Fassungen aktualisieren sich nicht selbst; neue Versionen gibt es unter <a href="/de/download/">Downloads</a>. Halte die Apps aktuell: Fehler, die eine neuere Version behebt, gehen sonst zu deinen Lasten.</p>

      <h2>6. Haftung</h2>
      <p>Wir geben die Apps und die Webseite kostenlos. Deshalb haften wir wie bei einer Schenkung nach den gesetzlichen Regeln (§§ 521, 523, 524 BGB) nur für Vorsatz und grobe Fahrlässigkeit, und für Fehler der Software nur, wenn wir sie arglistig verschwiegen haben.</p>
      <p>Unberührt bleibt unsere Haftung für Schäden aus der Verletzung von Leben, Körper oder Gesundheit, nach dem Produkthaftungsgesetz und aus einer Garantie, die wir ausdrücklich übernommen haben. Hast du keine Sicherung gemacht, kann dich bei Datenverlust ein Mitverschulden treffen (§ 254 BGB).</p>
      <p>Für Inhalte dieser Webseite und Links auf fremde Seiten gilt außerdem der Haftungshinweis im <a href="/de/legal/">Impressum</a>.</p>

      <h2>7. Datenschutz</h2>
      <p>Was die Apps und die Webseite mit Daten tun, steht in der <a href="/de/privacy/">Datenschutzerklärung</a>.</p>

      <h2>8. Änderungen</h2>
      <p>Wir können diese Bedingungen ändern, etwa wenn sich die Apps oder das Recht ändern. Eine neue Fassung gilt für Versionen der Apps, die nach ihrer Veröffentlichung erscheinen; das Datum oben zeigt den Stand.</p>

      <h2>9. Recht und Gerichtsstand</h2>
      <p>Es gilt deutsches Recht ohne das UN-Kaufrecht. Bist du Verbraucher mit gewöhnlichem Aufenthalt in einem anderen Staat, behältst du den Schutz der zwingenden Vorschriften dieses Staates. Sind beide Seiten Kaufleute, ist Gerichtsstand der Wohnsitz des Anbieters. An Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle nehmen wir nicht teil und sind dazu nicht verpflichtet.</p>
      <p>Ist eine Bestimmung unwirksam, bleiben die übrigen wirksam.</p>
    </article>`,
  };
}
