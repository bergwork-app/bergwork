import config from '../../../site.config.mjs';
import { escapeHtml } from '../../lib/html.mjs';

// Impressum (deutsche Fassung von /legal/, Angaben wie dort, CLAIMS.md C59). Anbieterangaben aus dem Fernwork-Impressum.
export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'legal',
    lang: 'de',
    path: '/de/legal/',
    title: 'Impressum',
    description: 'Impressum und Anbieterangaben für bergwork.app und die berg:work-Apps.',
    body: `<header class="page-band"><div><p class="kicker">Rechtliches</p><h1>Impressum</h1><p>Angaben gemäß § 5 DDG (Digitale-Dienste-Gesetz) und § 18 Abs. 2 MStV. Gilt für bergwork.app und die Apps berg:work Projects, PDF und Image.</p></div></header>
    <article class="prose-card">
      <h2>Anbieter</h2>
      <address>Florian Fischer<br />Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a><br />Deutschland</address>
      <h2>Kontakt</h2>
      <p>E-Mail: <!--email_off--><a href="mailto:${mail}">${mail}</a><!--/email_off--></p>
      <h2>Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV</h2>
      <p>Florian Fischer, Anschrift wie oben.</p>

      <h2>Haftung für Inhalte</h2>
      <p>Die Inhalte dieser Seiten erstellen wir mit Sorgfalt, für Richtigkeit, Vollständigkeit und Aktualität übernehmen wir aber keine Gewähr. Für eigene Inhalte sind wir nach den allgemeinen Gesetzen verantwortlich. Fremde Informationen, die wir übermitteln oder speichern, müssen wir nicht überwachen (Art. 8 der EU-Verordnung über digitale Dienste, 2022/2065). Pflichten zur Entfernung oder Sperrung nach den allgemeinen Gesetzen bleiben unberührt; das ist erst ab Kenntnis einer konkreten Rechtsverletzung möglich. Erfahren wir davon, entfernen wir den Inhalt sofort.</p>
      <h2>Haftung für Links</h2>
      <p>Diese Seiten verlinken auf Webseiten Dritter, auf deren Inhalt wir keinen Einfluss haben. Für diese Inhalte ist der jeweilige Anbieter verantwortlich. Bei der Verlinkung waren keine Rechtsverstöße erkennbar. Ohne konkrete Hinweise können wir verlinkte Seiten nicht dauernd prüfen; erfahren wir von einem Rechtsverstoß, entfernen wir den Link sofort.</p>
      <h2>Urheberrecht</h2>
      <p>Texte, Bilder, Videos, Logos und Gestaltung dieser Seiten unterliegen dem deutschen Urheberrecht. Die Emoji sind von <a href="https://openmoji.org">OpenMoji</a> (CC BY-SA 4.0). Für die Software der Apps gilt ihre <a href="/de/license/">Lizenz</a>; die Namen und Logos von berg:work sind davon nicht umfasst.</p>
      <h2>Verbraucherstreitbeilegung</h2>
      <p>Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.</p>
      <p>Weiter: <a href="/de/terms/">Nutzungsbedingungen</a> · <a href="/de/privacy/">Datenschutz</a></p>
    </article>`,
  };
}
