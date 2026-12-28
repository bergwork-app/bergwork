import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';

export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'legal',
    path: '/legal/',
    title: 'Legal notice (Impressum)',
    description: 'Legal notice and provider details for bergwork.app and the berg:work apps.',
    body: `<header class="page-band"><div><p class="kicker">Legal</p><h1>Legal notice</h1><p>Impressum. Information pursuant to section 5 DDG (German Digital Services Act) and section 18 (2) MStV. Applies to bergwork.app and the apps berg:work Projects, PDF and Image.</p></div></header>
    <article class="prose-card">
      <h2>Provider</h2>
      <address>Florian Fischer<br />Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a><br />Germany</address>
      <h2>Contact</h2>
      <p>Email: <!--email_off--><a href="mailto:${mail}">${mail}</a><!--/email_off--></p>
      <h2>Responsible for content under section 18 (2) MStV</h2>
      <p>Florian Fischer, address as above.</p>

      <h2>Liability for content</h2>
      <p>We write the content of these pages with care but cannot guarantee that it is correct, complete and up to date. We are responsible for our own content under the general laws. We are not obliged to monitor third-party information we transmit or store (Art. 8 of the EU Digital Services Act, Regulation 2022/2065). Obligations to remove or block information under the general laws remain unaffected; this is only possible once we know of a specific infringement. When we learn of one, we remove the content immediately.</p>
      <h2>Liability for links</h2>
      <p>These pages link to third-party websites whose content we cannot influence. Their providers are responsible for that content. No infringements were recognisable when we set the links. Without specific indications we cannot check linked pages permanently; when we learn of an infringement, we remove the link immediately.</p>
      <h2>Copyright</h2>
      <p>Texts, pictures, videos, logos and design of these pages are protected by German copyright law. The emoji are from <a href="https://openmoji.org">OpenMoji</a> (CC BY-SA 4.0). The apps' software is covered by its <a href="/license/">licence</a>; the berg:work names and logos are not.</p>
      <h2>Consumer dispute resolution</h2>
      <p>We are neither willing nor obliged to take part in dispute resolution proceedings before a consumer arbitration board.</p>
      <p>See also: <a href="/terms/">Terms of use</a> · <a href="/privacy/">Privacy</a></p>
    </article>`,
  };
}
