import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';

// Privacy policy for bergwork.app and the berg:work apps (desktop and Android). Same content as /de/privacy/
// (CLAIMS.md C56–C60, C71, C77–C79). What the apps send was checked in the code on 2026-12-20; add new connections here.
export function render() {
  const mail = escapeHtml(config.contactEmail);
  return {
    current: 'privacy',
    path: '/privacy/',
    title: 'Privacy',
    description: 'Privacy policy for bergwork.app and the berg:work apps: no cookies, no analytics, no berg:work server for your data.',
    body: `<header class="page-band"><div><p class="kicker">Legal</p><h1>Privacy</h1><p>Privacy policy for bergwork.app and the apps berg:work Projects, PDF and Image on computers and phones. Last updated: 28 December 2026.</p></div></header>
    <article class="prose-card">
      <h2>Summary</h2>
      <ul>
        <li>The apps run on your device. They do not send us your files, pictures, mail or projects. There is no berg:work account and no berg:work server for your data.</li>
        <li>No analytics, no crash reports, no advertising, no cookies.</li>
        <li>What we can see: like any web server, the IP address when you open this website, download something or an app looks for updates. And your email, if you write to us.</li>
        <li>berg:work Projects talks to Microsoft 365 directly. For that data, your organisation and its contract with Microsoft are what counts, not us.</li>
      </ul>

      <h2>1. Controller</h2>
      <p>The controller under Article 4(7) GDPR is:</p>
      <address>Florian Fischer<br />Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a><br />Germany<br />Email: <a href="mailto:${mail}">${mail}</a></address>
      <p>We are not required to appoint a data protection officer.</p>

      <h2>2. The website bergwork.app</h2>
      <p><strong>Hosting and server logs.</strong> The website is delivered by Cloudflare Workers (Cloudflare, Inc., USA). To deliver the pages and protect them against attacks, Cloudflare processes server logs with the IP address, time, requested URL, user agent and TLS metadata. The legal basis is Article 6(1)(f) GDPR: our legitimate interest in a secure, working website. Cloudflare also processes data in the USA; it is certified under the EU–US Data Privacy Framework, and Standard Contractual Clauses also apply.</p>
      <p><strong>No cookies, no analytics, nothing from third parties.</strong> The website sets no cookies and uses no analytics or tracking pixels. Fonts, scripts, pictures and videos come from bergwork.app itself. The pages use neither localStorage nor sessionStorage.</p>
      <p><strong>Offline storage.</strong> A service worker keeps copies of the pages in your browser's cache so the site opens offline. It holds only the site's files. You can remove them through your browser's site-data settings.</p>
      <p><strong>Projects preview.</strong> The preview at /demo/projects/ runs with sample data in your browser, without sign-in.</p>
      <p><strong>Downloads.</strong> Downloads are on updates.bergwork.app, also at Cloudflare (R2 storage). The server logs above apply.</p>
      <p><strong>Approval page for IT.</strong> After the approval in Microsoft's portal, Microsoft redirects to bergwork.app/freigabe. The page shows the result (such as your Microsoft directory's ID or Microsoft's error message) and stores none of it; like any address, the requested URL appears in the server logs.</p>
      <p><strong>Browser tools on Fernwork.</strong> The PDF and image tools for the browser are on fernwork.net. When you follow a link there, <a href="https://fernwork.net/legal/privacy">Fernwork's privacy policy</a> applies.</p>

      <h2>3. The apps: what applies to all</h2>
      <ul>
        <li>The apps process your files and data on your device. They send us no content, no usage statistics and no crash reports.</li>
        <li>Settings, recently opened files, window positions and crash-recovery data stay in the app's data folder on your device until you delete them or the app.</li>
        <li>Links you click in an app (including those to these pages) open in your browser; what the linked page does then applies.</li>
      </ul>

      <h2>4. berg:work Projects</h2>
      <p><strong>Microsoft 365.</strong> Projects signs in with your Microsoft account (login.microsoftonline.com) and reads and writes mail, events, contacts, tasks, notes, files, Teams channels and chats directly at Microsoft (Microsoft Graph, SharePoint, OneDrive, Outlook). It also stores its own data (project details, setup, time records, the device name) as files in your Microsoft 365. These connections go directly from your device to Microsoft, not through us. Your organisation is the controller for the data in its Microsoft 365; Microsoft processes it under your organisation's contract with Microsoft. We have no access to it. The app uses an app registration of the provider at Microsoft for this; Microsoft writes sign-in logs into your organisation's directory.</p>
      <p><strong>Sign-in.</strong> The sign-in token is kept in your system's credential store (Windows Credential Manager, macOS Keychain, the Secret Service on Linux, on Android encrypted with a key from the Android Keystore), never in plain text on disk.</p>
      <p><strong>On your device.</strong> A working copy of your data (mail, events, chats, file lists, time records) with hourly backups and one before every update, a search index, and a log for troubleshooting from which credentials and email addresses are removed.</p>
      <p><strong>Updates.</strong> On Windows, macOS and Linux the app fetches a small file stating the newest version from updates.bergwork.app (Cloudflare R2) 20 seconds after start and then regularly (stable channel every 4 hours, test channel every 10 minutes). Cloudflare sees your IP address and the channel (stable or test), not your data. The legal basis is Article 6(1)(f) GDPR: your and our interest in secure, current software. The Android version does not look for updates.</p>
      <p><strong>Only when you start it.</strong></p>
      <ul>
        <li><strong>Map:</strong> if you click “Show map” at an address (or choose “Always show”), the app loads map images from basemap.de (German Federal Agency for Cartography and Geodesy); the service sees your IP address and the map area. Links to Google Maps open in your browser.</li>
        <li><strong>Pictures in mail:</strong> the app loads pictures from other servers in mail only when you choose “Load images”; the sender's server then sees your IP address.</li>
        <li><strong>Calendar subscriptions</strong> (webcal links) are loaded from the address in the link.</li>
        <li><strong>Automations</strong> may only reach the servers you allow when you approve them.</li>
        <li><strong>Local interface</strong> (REST and MCP for scripts and AI agents): off until you switch it on, and reachable only on your own device (127.0.0.1). What a connected program does with data is up to its provider.</li>
        <li><strong>Log ZIP:</strong> saved on your device only when you press the button. Names, paths and email addresses in it are replaced by short codes. It only reaches someone if you send it yourself.</li>
      </ul>
      <p><strong>Android.</strong> The app needs internet access and may show reminders at an exact time. Reminders are created on the device; there is no push server.</p>

      <h2>5. berg:work PDF</h2>
      <p>PDF edits your documents only on your device. Stored on the device: recently opened files, open documents with their editing steps (to recover after a crash), your saved signatures, recently used colours and commands.</p>
      <p><strong>Updates.</strong> On Windows and as a Linux AppImage, the app asks updates.bergwork.app (Cloudflare R2) for the newest version shortly after the start and then regularly, and downloads it. Cloudflare sees your IP address and the channel, not your files. The legal basis is the same as for Projects. The .deb package does not look for updates.</p>
      <p><strong>Only when you start it:</strong> text recognition (OCR) in a language that is not built in (built in: German, English, French, Spanish, Italian, Portuguese) downloads the language file once from jsDelivr (cdn.jsdelivr.net) and keeps it. jsDelivr sees your IP address and which language file, not your document. “Copy diagnostics” copies technical details to your clipboard only.</p>
      <p><strong>Printing on Android.</strong> When you print, the app hands the document as it is on screen to Android's print dialog and to the printer or print service you choose there; what that service does with it is up to that service. While the print job runs, the app runs as a foreground service with the notice “Printing”, so that Android does not stop it halfway (permissions “foreground service” and “foreground service, special use”, granted without asking). The copy for the printer stays in the app's private folder and is deleted when the job ends.</p>

      <h2>6. berg:work Image</h2>
      <p>Image edits your pictures only on your device and works without internet. Stored on the device: recently opened files, recovery data, brush presets and window settings.</p>
      <p><strong>Updates.</strong> On Windows and as a Linux AppImage, the app asks updates.bergwork.app (Cloudflare R2) for the newest version shortly after the start and then regularly, and downloads it. Cloudflare sees your IP address and the channel, not your files. The legal basis is the same as for Projects. The .deb package does not look for updates.</p>
      <p><strong>Only when you start it:</strong> Larger AI models are downloaded once, the first time you use them, and kept. The models for better cut-outs and object selection come from updates.bergwork.app (Cloudflare R2), and from Hugging Face (huggingface.co, USA) only as a fallback. The upscaling model comes from Hugging Face. The service used sees your IP address and which model, never your pictures.</p>

      <h2>7. When you write to us</h2>
      <p>If you write to ${mail} (also through “For enterprise” in an app), we process your address and what you write in order to answer, and for an enterprise licence request also to make an offer (Article 6(1)(b) and (f) GDPR). Nothing is sent until you send the email from your mail program yourself. Cloudflare (Email Routing) forwards the address to a mailbox at Google (Gmail, Google Ireland Ltd.; data may also be processed in the USA, Google is certified under the EU–US Data Privacy Framework). We delete emails once they are dealt with, unless the law requires us to keep them (for example business letters for up to 6 years).</p>

      <h2>8. Your rights</h2>
      <p>You have the right of access (Article 15 GDPR), rectification (Article 16), erasure (Article 17), restriction of processing (Article 18), data portability (Article 20) and to object to processing based on legitimate interests (Article 21). Write to <a href="mailto:${mail}">${mail}</a>. You may also lodge a complaint with a data protection supervisory authority (Article 77), for example the State Commissioner for Data Protection and Freedom of Information of Baden-Württemberg (LfDI), Heilbronner Straße 35, 70191 Stuttgart, Germany.</p>
      <p>Because the apps do not send us your content, we hold nothing about it that we could disclose or delete; that data is on your device or in your Microsoft 365.</p>

      <h2>9. Changes</h2>
      <p>When the apps or the website change, we update this policy. The version on this page applies; the date above shows the current version.</p>
      <p>See also: <a href="/terms/">Terms of use</a> · <a href="/legal/">Legal notice</a></p>
    </article>`,
  };
}
