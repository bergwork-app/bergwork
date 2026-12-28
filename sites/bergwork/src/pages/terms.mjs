import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';

// Terms of use and liability for the berg:work apps and bergwork.app (German: de/terms.mjs, same content; the German
// text governs where the two differ). Written in good faith without a lawyer (Rückmeldung 2026-12-18).
export const TERMS_DATE_EN = '28 December 2026';

export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'terms',
    path: '/terms/',
    title: 'Terms of use',
    description: 'Terms of use and liability for the berg:work apps (Projects, PDF, Image) and the bergwork.app website.',
    body: `<header class="page-band"><div><p class="kicker">Legal</p><h1>Terms of use</h1><p>For the apps berg:work Projects, berg:work PDF and berg:work Image and for this website. Last updated: ${TERMS_DATE_EN}.</p></div></header>
    <article class="prose-card">
      <h2>Summary</h2>
      <ul>
        <li>berg:work is free for private individuals, for offices and companies with up to 3 people, and for schools and universities. If more people work with it, you need an enterprise licence (<a href="/license/">the licence in plain words</a>).</li>
        <li>The apps run on your device. There is no berg:work server that sees your files, mail or projects.</li>
        <li>You are responsible for your content and your backups. Check results that matter before you pass them on.</li>
        <li>We give the software away free of charge and without warranty. We are liable for intent and gross negligence and for injury to life, body or health.</li>
      </ul>
      <p>These terms are also available <a href="/de/terms/">in German</a>; where the two differ, the German version applies.</p>

      <h2>1. Provider and scope</h2>
      <p>The provider is Florian Fischer (details in the <a href="/legal/">legal notice</a>). These terms apply to the apps berg:work Projects, berg:work PDF and berg:work Image on every system (Windows, Linux, macOS, Android) including updates (the “apps”) and to the website bergwork.app. An enterprise licence comes with its own contract, which takes precedence over these terms.</p>

      <h2>2. Who may use the apps</h2>
      <p>The apps are licensed under the Business Source License 1.1 with an Additional Use Grant by the provider (the “licence”). Free of charge and without registration, the apps may be used by:</p>
      <ul>
        <li>private individuals for personal purposes,</li>
        <li>organisations with 3 or fewer people for any internal purpose, including paid work for their clients,</li>
        <li>schools, universities and non-profit research institutions with their students and teaching staff for teaching, learning and non-commercial research.</li>
      </ul>
      <p>Any organisation of any size may evaluate, test and develop with the apps. Everyone who works in the organisation counts (part-time staff, trainees and freelancers who work mainly for it too), across all affiliated companies. An organisation with more than 3 people that uses the apps in everyday work needs an enterprise licence; one that grows past 3 has 90 days to get it. The price is on request at <a href="mailto:${mail}">${mail}</a>. The licence does not allow offering the apps to others as a hosted service. The licence text governs; every version becomes Open Source (AGPL-3.0) four years after its release. The berg:work names and logos are not licensed.</p>
      <p>The apps contain components of others under their own licences. Each app lists them under “About” or “Licences”.</p>

      <h2>3. What the apps are and are not</h2>
      <p>The apps are programs that run on your device. You need no account with us. berg:work Projects works with your Microsoft 365: it signs in with your Microsoft account and reads and writes your data directly at Microsoft. Your own contract with Microsoft alone governs Microsoft 365. Whether the app may work in your Microsoft 365 is your IT's decision.</p>
      <p>The apps are young and change often. We may change, add or remove functions. Free use comes with no claim to particular functions, updates, support or availability of the update server. If Microsoft changes its interfaces, a function of Projects may stop working.</p>

      <h2>4. Your responsibility</h2>
      <ul>
        <li><strong>Content:</strong> you only edit files and data you are allowed to edit, and you follow the law.</li>
        <li><strong>Backups:</strong> back up important files and data regularly yourself. The apps' own backups do not replace that.</li>
        <li><strong>Check results:</strong> software makes mistakes. Check results that matter before you pass them on, such as edited or redacted PDFs, recognised text (OCR), converted files and measurements. A visible signature you place in a PDF is not a qualified electronic signature.</li>
        <li><strong>What you send:</strong> mail, invitations and messages you send with berg:work Projects, and automations you write or approve, are your responsibility, as in Outlook or Teams.</li>
        <li><strong>Interfaces and AI agents:</strong> if you switch on Projects' local interface and connect other programs or AI agents, their providers' terms apply to them.</li>
      </ul>

      <h2>5. Updates</h2>
      <p>On Windows and as a Linux AppImage, the apps look for updates themselves, download them and check their signature before installing. The Android versions do not update themselves; new versions are on the <a href="/download/">downloads</a> page. Keep the apps up to date: otherwise faults that a newer version fixes are at your own risk.</p>

      <h2>6. Liability</h2>
      <p>We provide the apps and the website free of charge. As for a gift under German law (sections 521, 523 and 524 of the German Civil Code, BGB), we are therefore only liable for intent and gross negligence, and for defects of the software only if we fraudulently concealed them.</p>
      <p>This does not limit our liability for injury to life, body or health, under the German Product Liability Act, or under a guarantee we have expressly given. If you made no backup, contributory negligence may reduce a claim for lost data (section 254 BGB).</p>
      <p>For the content of this website and links to other sites, the disclaimer in the <a href="/legal/">legal notice</a> also applies.</p>

      <h2>7. Privacy</h2>
      <p>What the apps and the website do with data is described in the <a href="/privacy/">privacy policy</a>.</p>

      <h2>8. Changes</h2>
      <p>We may change these terms, for example when the apps or the law change. A new version applies to versions of the apps released after it was published; the date above shows the current version.</p>

      <h2>9. Law and jurisdiction</h2>
      <p>German law applies, excluding the UN Convention on Contracts for the International Sale of Goods. If you are a consumer with your habitual residence in another country, you keep the protection of that country's mandatory rules. Where both parties are merchants, the place of jurisdiction is the provider's place of residence. We do not take part in dispute resolution before a consumer arbitration board and are not obliged to.</p>
      <p>If any provision is invalid, the others remain valid.</p>
    </article>`,
  };
}
