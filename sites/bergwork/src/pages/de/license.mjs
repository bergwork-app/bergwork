import config from '../../../site.config.mjs';
import { escapeHtml } from '../../lib/html.mjs';

// Die Lizenz in einfachen Worten (LICENSING.md, LICENSE). Bis zum Public-Tag nicht in Kopf oder Fußzeile verlinkt und
// noindex (Entscheidung 13.11.2026, interne Notiz decision-publishing-and-websites); verlinkt aus den Apps
// („Für Firmen“, „Über“) und den Nutzungsbedingungen. Den Volltext liest build.mjs aus der LICENSE im Repo.
export function render({ licenseText = '' } = {}) {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'license',
    lang: 'de',
    path: '/de/license/',
    title: 'Lizenz',
    noindex: !config.publicSource.on,
    description: 'Wer berg:work kostenlos nutzen darf und wann eine Firma eine Lizenz braucht.',
    body: `<header class="page-band"><div><p class="kicker">Rechtliches</p><h1>Lizenz</h1><p>Wer berg:work kostenlos nutzen darf und wann eine Firma eine Lizenz braucht. Gilt für berg:work Projects, PDF und Image sowie für Fernwork.</p></div></header>
    <article class="prose-card">
      <h2>Kostenlos</h2>
      <ul>
        <li><strong>Privatpersonen</strong> für private Zwecke, etwa Hobby, Haushalt und Lernen.</li>
        <li><strong>Büros und Firmen mit höchstens 3 Personen</strong> für alles, was sie intern tun, auch für bezahlte Aufträge ihrer Kunden.</li>
        <li><strong>Schulen, Hochschulen und gemeinnützige Forschung</strong> samt Schülern, Studenten und Lehrern, für Lehre, Lernen und nicht kommerzielle Forschung.</li>
        <li><strong>Jede Firma</strong>, egal wie groß, zum Ausprobieren, Testen und Entwickeln.</li>
      </ul>
      <p>Ohne Anmeldung und ohne Lizenzschlüssel: Es funktioniert auf Vertrauen.</p>

      <h2>Firmenlizenz</h2>
      <p>Arbeiten in einer Firma mehr als 3 Personen im Alltag mit berg:work, braucht sie eine Firmenlizenz. Gezählt werden alle, die mitarbeiten: Inhaber und tätige Partner, Geschäftsführung, Angestellte (auch Teilzeit, Auszubildende und Praktikanten) und freie Mitarbeiter, die überwiegend für die Firma arbeiten, über alle verbundenen Firmen hinweg. Wer über 3 wächst, hat 90 Tage Zeit für die Lizenz.</p>
      <p><strong>Preis auf Anfrage.</strong> Schreib an <a href="mailto:${mail}?subject=${encodeURIComponent('Firmenlizenz berg:work')}">${mail}</a>, mit Firmenname, Anzahl der Personen und welche Apps ihr nutzen wollt. In jeder App bereitet der Knopf „Für Firmen“ diese Mail vor.</p>

      <h2>Weitere Regeln</h2>
      <ul>
        <li>Die Apps als gehosteten Dienst für andere anzubieten (Software as a Service), erlaubt die Lizenz nicht.</li>
        <li>Jede Version wird vier Jahre nach ihrer Veröffentlichung Open Source unter der AGPL-3.0.</li>
        <li>Die Namen und Logos von berg:work und Fernwork sind nicht mitlizenziert.</li>
        <li>Bausteine anderer behalten ihre eigenen Lizenzen; jede App listet sie unter „Über“ bzw. „Lizenzen“.</li>
      </ul>
      <p>Diese Seite fasst die Lizenz zusammen. Maßgeblich ist der Lizenztext: die Business Source License 1.1 mit der Zusatzerlaubnis („Additional Use Grant“) des Anbieters. Wie wir die Apps sonst anbieten und haften, steht in den <a href="/de/terms/">Nutzungsbedingungen</a>.</p>
      ${licenseText ? `<details class="license-full"><summary>Lizenztext (englisch)</summary><pre>${escapeHtml(licenseText)}</pre></details>` : ''}
    </article>`,
  };
}
