import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';

// The licence in plain words (LICENSING.md, LICENSE). Until the public day not linked from header or footer and
// noindex (decision of 2026-11-13, interne Notiz decision-publishing-and-websites); linked from the apps
// ("For enterprise", "About") and the terms of use. build.mjs reads the full text from the repository's LICENSE.
export function render({ licenseText = '' } = {}) {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'license',
    path: '/license/',
    title: 'Licence',
    noindex: !config.publicSource.on,
    description: 'Who may use berg:work free of charge and when a company needs a licence.',
    body: `<header class="page-band"><div><p class="kicker">Legal</p><h1>Licence</h1><p>Who may use berg:work free of charge and when a company needs a licence. Applies to berg:work Projects, PDF and Image and to Fernwork.</p></div></header>
    <article class="prose-card">
      <h2>Free of charge</h2>
      <ul>
        <li><strong>Private individuals</strong> for personal purposes, such as hobbies, household and learning.</li>
        <li><strong>Offices and companies with up to 3 people</strong> for everything they do internally, including paid work for their clients.</li>
        <li><strong>Schools, universities and non-profit research</strong> with their students and teaching staff, for teaching, learning and non-commercial research.</li>
        <li><strong>Any company</strong>, whatever its size, to try, test and develop.</li>
      </ul>
      <p>No registration and no licence key: it works on trust.</p>

      <h2>Enterprise licence</h2>
      <p>A company in which more than 3 people use berg:work in everyday work needs an enterprise licence. Everyone who works there counts: owners and active partners, management, employees (part-time, trainees and interns too) and freelancers who work mainly for the company, across all affiliated companies. A company that grows past 3 has 90 days to get the licence.</p>
      <p><strong>Price on request.</strong> Write to <a href="mailto:${mail}?subject=${encodeURIComponent('Enterprise licence berg:work')}">${mail}</a> with your company name, the number of people and which apps you want to use. In every app, the “For enterprise” button prepares this email.</p>

      <h2>Further terms</h2>
      <ul>
        <li>The licence does not allow offering the apps to others as a hosted service (software as a service).</li>
        <li>Every version becomes Open Source under the AGPL-3.0 four years after its release.</li>
        <li>The berg:work and Fernwork names and logos are not licensed.</li>
        <li>Components of others keep their own licences; each app lists them under “About” or “Licences”.</li>
      </ul>
      <p>This page summarises the licence. The licence text governs: the Business Source License 1.1 with the provider's Additional Use Grant. How we otherwise provide the apps and our liability are in the <a href="/terms/">terms of use</a>.</p>
      ${licenseText ? `<details class="license-full"><summary>Full licence text</summary><pre>${escapeHtml(licenseText)}</pre></details>` : ''}
    </article>`,
  };
}
