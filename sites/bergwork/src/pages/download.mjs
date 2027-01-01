import { scene } from '../lib/paper.mjs';
import config from '../../site.config.mjs';
import { isPublished, openPlatforms } from '../../downloads.config.mjs';
import { escapeHtml, productMark, status } from '../lib/html.mjs';
import { localPath } from '../lib/layout.mjs';

// Downloads in both languages. /download/ only asks which app it is; /download/<product>/ shows one app and nothing of the
// others above the last line, so nobody who comes from PDF picks up Projects. The product pages link straight to
// the page of their product, header and footer to the choice (Florian, 2026-12-28). Every package is in the page twice, as a download and as “coming soon”; worker.js
// shows the one that is true (from the stable channel of the product), writes version, date, file names, sizes and digests
// into the elements with data-release and answers the addresses. Without an answer from the update
// server the page stays as built: only packages known to be out (`published` in downloads.config.mjs) have a link.
const ids = ['projects', 'pdf', 'image'];
const FERNWORK = { pdf: 'https://fernwork.net/tools/pdf-tools', image: 'https://fernwork.net/tools/image-pro' };

const T = {
  en: {
    title: 'Downloads', kicker: 'Downloads', h1: 'Choose an app',
    lead: 'Select one of the three berg:work apps to open its download page.',
    description: 'Download pages for berg:work Projects, berg:work PDF and berg:work Image.',
    what: {
      projects: 'Organise Microsoft 365 emails, files, tasks, Teams chat and calendar by project.',
      pdf: 'Edit existing text, images, pages, forms and signatures directly inside PDF files.',
      image: 'Edit photos and graphics in layers, from local background removal to export.',
    },
    pick: (name) => `Download ${name}`,
    platformNames: { windows: 'Windows', linux: 'Linux', deb: 'Debian, Ubuntu', android: 'Android', macos: 'macOS' },
    openFor: (list) => `For ${list}`, and: ' and ', later: (list) => `, ${list} coming soon`,
    pageTitle: (name) => `Download ${name}`,
    pageDescription: (name) => `Download packages and installation instructions for ${name}.`,
    soon: 'Coming soon', soonNote: 'This package is not available yet. It will appear here once released.',
    early: 'Early version', earlyText: (mail) => `This app is in early development and updates frequently. If you run into a bug, <a href="${mail}">send a short report</a>.`, earlySubject: (name) => `${name}: bug report`,
    closedH: 'Coming soon',
    closed: (name) => `The first public release of ${name} is not available yet. Downloads will appear on this page once it is ready.`,
    now: {
      projects: ['In the meantime, you can explore the web demo in your browser with sample data and no sign-in.', 'Open Projects web demo', config.projectsPreview('en')],
      pdf: ['In the meantime, you can use the shared editor in your browser via Fernwork PDF Tools. Files stay on your computer.', 'Open PDF Tools on Fernwork', FERNWORK.pdf],
      image: ['In the meantime, you can use the shared editor in your browser via Fernwork Image Pro. Photos stay on your computer.', 'Open Image Pro on Fernwork', FERNWORK.image],
    },
    notify: 'Notify me on release', notifySubject: (name) => `${name}: release notification`,
    release: 'Version', releaseLater: 'current release', dateLater: 'see update server',
    get: 'Download', getFor: (name, platform) => `Download ${name} for ${platform}`,
    fileLater: 'current release', sizeLater: 'see server', digestLater: 'see',
    kinds: { windows: 'Installer (.exe), 64-bit', macos: 'Disk image (.dmg), Intel and Apple chips', linux: 'AppImage, x86-64', deb: '.deb package, amd64', android: 'APK, 64-bit (arm64)' },
    notes: {
      windows: 'Installs for your user account and keeps itself up to date.',
      macos: 'Drag it into the Applications folder. Tested on macOS 15. macOS blocks the first start; see below. Updates automatically.',
      linux: 'Make executable and launch. Updates automatically.',
      deb: 'Install via apt. Updates arrive as new .deb packages rather than inside the app.',
      android: 'Install the APK directly. To update later, install the newer APK over the existing version.',
    },
    recentLinux: {
      all: 'Currently runs only on very recent Linux systems. Ubuntu and Debian will follow.',
      appImage: 'AppImage: for very recent Linux systems (glibc 2.44). On Ubuntu 24.04, please use the .deb.',
    },
    install: {
      windows: (name) => ['Windows SmartScreen warning', `<p>Because the installer is not code-signed yet, Windows shows a SmartScreen notice (“Windows protected your PC”). Choose <strong>More info</strong> and then <strong>Run anyway</strong>. ${name} installs for your user account.</p>
        <p>If <strong>Smart App Control</strong> is enabled, Windows blocks unsigned installers completely. You can view this setting under Windows Security › App &amp; browser control. On managed work computers, check with your IT department first.</p>`],
      macos: (name) => ['macOS: first start', `<p>${name} is not registered with Apple yet, so macOS blocks the first start and says it could not check the app. Choose <strong>Done</strong>, not “Move to Trash”. Then open <strong>System Settings › Privacy &amp; Security</strong>, scroll down and choose <strong>Open Anyway</strong> next to the name of the app. You confirm this once with your password.</p>
        <p>Drag the app into the Applications folder first. Started from the disk image, it cannot update itself.</p>`],
      linux: () => ['Linux (AppImage)', '<p>Save the AppImage anywhere, mark it executable with <code>chmod +x</code> and run it. It requires FUSE 2; without FUSE, launch it with <code>APPIMAGE_EXTRACT_AND_RUN=1</code>.</p>'],
      deb: (name, id) => ['Debian and Ubuntu', `<p><code>sudo apt install ./bergwork-${id}_*_amd64.deb</code></p>`],
      android: () => ['Android (APK)', `<p>Since this app is installed outside the Play Store, Android asks once whether your browser may install apps. Allow it for the installation; you can disable the setting again afterwards.</p>
        <p>If Google Play Protect recommends a scan, agree to it. Android then sends details of the app to Google for a check and shows you the result.</p>`],
      verify: (at, sums) => ['Verify checksum', `<p>Compare your download’s SHA-256 checksum with the value above or in <a href="${at}${sums}">${sums}</a>: in PowerShell with <code>Get-FileHash .\\file.exe</code>, or on Linux with <code>sha256sum file</code>.</p>`],
    },
    others: 'Other apps:',
    sourceH: 'Source code and licence', source: (repo, license) => `<p>The source code is public <a href="${repo}">on GitHub</a>. Usage terms are summarised under <a href="${license}">Licence</a>.</p>`,
  },
  de: {
    title: 'Downloads', kicker: 'Downloads', h1: 'App wählen',
    lead: 'Wähle eine der drei berg:work-Apps aus, um zur jeweiligen Download-Seite zu gelangen.',
    description: 'Download-Seiten für berg:work Projects, berg:work PDF und berg:work Image.',
    what: {
      projects: 'E-Mails, Dateien, Aufgaben, Teams-Chat und Kalender aus Microsoft 365 nach Projekten geordnet.',
      pdf: 'Text, Bilder, Seiten, Formulare und Unterschriften direkt in PDF-Dateien bearbeiten.',
      image: 'Fotos und Grafiken in Ebenen bearbeiten, vom lokalen Freistellen bis zum Export.',
    },
    pick: (name) => `${name} herunterladen`,
    platformNames: { windows: 'Windows', linux: 'Linux', deb: 'Debian, Ubuntu', android: 'Android', macos: 'macOS' },
    openFor: (list) => `Für ${list}`, and: ' und ', later: (list) => `, ${list} kommt bald`,
    pageTitle: (name) => `${name} herunterladen`,
    pageDescription: (name) => `Download-Pakete und Installationshinweise für ${name}.`,
    soon: 'Kommt bald', soonNote: 'Dieses Paket ist noch nicht verfügbar. Sobald es erscheint, steht der Download hier.',
    early: 'Frühe Version', earlyText: (mail) => `Diese App befindet sich in früher Entwicklung und ändert sich regelmäßig. Wenn dir ein Fehler auffällt, <a href="${mail}">schreib kurz Bescheid</a>.`, earlySubject: (name) => `${name}: Fehler melden`,
    closedH: 'Kommt bald',
    closed: (name) => `Die erste öffentliche Version von ${name} ist noch nicht verfügbar. Sobald sie bereitsteht, erscheint der Download auf dieser Seite.`,
    now: {
      projects: ['Bis dahin kannst du die Web-Demo mit einem Beispielbüro direkt im Browser testen, ganz ohne Anmeldung.', 'Projects Web-Demo öffnen', config.projectsPreview('de')],
      pdf: ['Bis dahin steht dir derselbe Editor im Browser über Fernwork PDF Tools zur Verfügung. Deine Dateien bleiben auf deinem Rechner.', 'PDF Tools auf Fernwork öffnen', FERNWORK.pdf],
      image: ['Bis dahin steht dir derselbe Editor im Browser über Fernwork Image Pro zur Verfügung. Deine Fotos bleiben auf deinem Rechner.', 'Image Pro auf Fernwork öffnen', FERNWORK.image],
    },
    notify: 'Bei Veröffentlichung benachrichtigen', notifySubject: (name) => `${name}: Benachrichtigung zum Release`,
    release: 'Version', releaseLater: 'aktuelle Version', dateLater: 'siehe Update-Server',
    get: 'Herunterladen', getFor: (name, platform) => `${name} für ${platform} herunterladen`,
    fileLater: 'aktuelle Version', sizeLater: 'siehe Server', digestLater: 'siehe',
    kinds: { windows: 'Installer (.exe), 64 Bit', macos: 'Installations-Image (.dmg), Intel und Apple-Chips', linux: 'AppImage, x86-64', deb: '.deb-Paket, amd64', android: 'APK, 64 Bit (arm64)' },
    notes: {
      windows: 'Installiert sich für dein Benutzerkonto und hält sich selbst aktuell.',
      macos: 'In den Ordner „Programme“ ziehen. Geprüft mit macOS 15. Den ersten Start blockiert macOS, siehe unten. Aktualisiert sich automatisch.',
      linux: 'Ausführbar machen und starten. Aktualisiert sich automatisch.',
      deb: 'Installation über apt. Updates erscheinen als neues .deb-Paket, nicht innerhalb der App.',
      android: 'APK direkt installieren. Für Updates installierst du die neuere APK einfach über die vorhandene Version.',
    },
    recentLinux: {
      all: 'Läuft derzeit nur auf sehr aktuellen Linux-Systemen. Ubuntu und Debian folgen.',
      appImage: 'AppImage: für sehr aktuelle Linux-Systeme (glibc 2.44). Ubuntu 24.04: bitte das .deb nehmen.',
    },
    install: {
      windows: (name) => ['Windows SmartScreen-Hinweis', `<p>Da der Installer noch nicht signiert ist, zeigt Windows beim Start ein SmartScreen-Fenster („Der Computer wurde durch Windows geschützt“). Klicke auf <strong>Weitere Informationen</strong> und dann auf <strong>Trotzdem ausführen</strong>. ${name} installiert sich für dein Benutzerkonto.</p>
        <p>Ist die <strong>intelligente App-Steuerung</strong> aktiviert, blockiert Windows unsignierte Installer vollständig. Du findest die Einstellung unter Windows-Sicherheit › App- und Browsersteuerung. Auf Firmenrechnern kläre das vorher mit der IT.</p>`],
      macos: (name) => ['macOS: erster Start', `<p>${name} ist noch nicht bei Apple angemeldet. Darum blockiert macOS den ersten Start und meldet, dass es die App nicht prüfen konnte. Wähle <strong>Fertig</strong>, nicht „In den Papierkorb legen“. Öffne dann <strong>Systemeinstellungen › Datenschutz &amp; Sicherheit</strong>, scrolle nach unten und wähle neben dem Namen der App <strong>Dennoch öffnen</strong>. Das bestätigst du einmal mit deinem Passwort.</p>
        <p>Zieh die App vorher in den Ordner „Programme“. Direkt aus dem Image gestartet, kann sie sich nicht aktualisieren.</p>`],
      linux: () => ['Linux (AppImage)', '<p>Speichere das AppImage an einem beliebigen Ort, mache es mit <code>chmod +x</code> ausführbar und starte es. Es benötigt FUSE 2; ohne FUSE startest du es mit <code>APPIMAGE_EXTRACT_AND_RUN=1</code>.</p>'],
      deb: (name, id) => ['Debian und Ubuntu', `<p><code>sudo apt install ./bergwork-${id}_*_amd64.deb</code></p>`],
      android: () => ['Android (APK)', `<p>Da die App außerhalb des Play Stores installiert wird, fragt Android einmalig nach der Erlaubnis für deinen Browser, Apps zu installieren. Nach der Installation kannst du diese Berechtigung wieder ausschalten.</p>
        <p>Empfiehlt Google Play Protect einen Scan, stimme ihm zu. Android sendet dann Angaben zur App zur Prüfung an Google und zeigt dir das Ergebnis.</p>`],
      verify: (at, sums) => ['Prüfsumme vergleichen', `<p>Vergleiche die SHA-256-Prüfsumme deiner Datei mit dem Wert oben oder in <a href="${at}${sums}">${sums}</a>: in der PowerShell mit <code>Get-FileHash .\\datei.exe</code> oder unter Linux mit <code>sha256sum datei</code>.</p>`],
    },
    others: 'Weitere Apps:',
    sourceH: 'Quellcode und Lizenz', source: (repo, license) => `<p>Der Quellcode liegt öffentlich <a href="${repo}">auf GitHub</a>. Die Nutzungsregeln sind unter <a href="${license}">Lizenz</a> zusammengefasst.</p>`,
  },
};

const mailto = (subject) => `mailto:${escapeHtml(config.contactEmail)}?subject=${encodeURIComponent(subject)}`;

export function render(context, lang = 'en') {
  const t = T[lang];
  const cards = ids.map((id) => {
    const name = config.products[id];
    // What is out, then what is still to come, as on the page of the product.
    const shown = openPlatforms(id).filter((platform) => platform !== 'deb');
    const names = (out) => shown.filter((platform) => isPublished(id, platform) === out).map((platform) => t.platformNames[platform]);
    const join = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')}${t.and}${list.at(-1)}` : list[0]);
    const later = names(false);
    return `<article id="${id}">
      ${productMark(id)}
      <h2>${escapeHtml(name.replace('berg:work ', ''))}</h2>
      <p>${t.what[id]}</p>
      <p class="platforms">${t.openFor(join(names(true)))}${later.length ? t.later(join(later)) : ''}</p>
      <a class="button" href="${localPath(`/download/${id}/`, lang)}">${t.pick(escapeHtml(name))}</a>
    </article>`;
  }).join('');
  return {
    current: 'download', lang, path: localPath('/download/', lang), title: t.title, description: t.description,
    body: `<header class="page-band"><div><p class="kicker">${t.kicker}</p><h1>${t.h1}</h1><p>${t.lead}</p></div></header>
    <section class="pick-section" aria-label="${t.title}"><div class="pick">${cards}</div></section>`,
  };
}

/** The APKs and the Mac packages are not in the SHA256SUMS of the desktop packages; latest.json of the product has their digest. */
const sumsFile = (platform) => (platform === 'android' || platform === 'macos' ? 'latest.json' : 'SHA256SUMS');
/** Parts of the page the Worker switches (showPackages): for one platform, or for the product as a whole. */
const when = (id, platform, state, body) => `<div data-package="${platform}" data-when="${state}"${(state === 'ready') === isPublished(id, platform) ? '' : ' hidden'}>${body}</div>`;
const any = (id, state, body) => `<div data-any="${state}"${(state === 'ready') === openPlatforms(id).some((platform) => isPublished(id, platform)) ? '' : ' hidden'}>${body}</div>`;

/**
 * Which Linux packages need a very recent glibc: `all` (AppImage and .deb) or only the AppImage. Measured on the published
 * packages of 2026-12-27: Projects 0.1.105 needs glibc 2.44, the .deb of PDF 0.1.2 and Image 0.1.3 need 2.39 (Ubuntu
 * 24.04). Take an app out once its new packages are up.
 */
const RECENT_LINUX_ONLY = { projects: 'all', pdf: 'appImage', image: 'appImage' };

function packageCard(t, id, platform, at) {
  const name = config.products[id];
  return `<article class="package" data-download-row="${platform}">
        <h2>${t.platformNames[platform]}</h2>
        ${when(id, platform, 'ready', `<p class="package-meta">${t.kinds[platform]} · ${platform === 'android' || platform === 'macos' ? `${t.release} <span data-release="version-${platform}">${t.fileLater}</span>` : `<span data-release="file-${platform}">${t.fileLater}</span>`} · <span data-release="size-${platform}">${t.sizeLater}</span></p>
        <p><a class="button" href="${at}${platform}" aria-label="${escapeHtml(t.getFor(name, t.platformNames[platform]))}">${t.get}</a></p>
        <p class="package-notes">${t.notes[platform]}</p>${RECENT_LINUX_ONLY[id] && (platform === 'linux' || (platform === 'deb' && RECENT_LINUX_ONLY[id] === 'all')) ? `
        <p class="package-notes">${t.recentLinux[RECENT_LINUX_ONLY[id]]}</p>` : ''}
        <p class="digest">SHA-256: <span data-release="sha256-${platform}"><a href="${at}${sumsFile(platform)}">${t.digestLater} ${sumsFile(platform)}</a></span></p>`)}
        ${when(id, platform, 'soon', `<p>${status(t.soon)}</p><p class="package-notes">${t.soonNote}</p>`)}
      </article>`;
}

/** The page of one product: only its own packages, its own name in heading, buttons and notes. */
export function renderProduct(context, id, lang = 'en') {
  const t = T[lang], name = config.products[id], at = localPath(`/download/${id}/`, lang);
  const open = openPlatforms(id);
  const [nowText, nowLabel, nowHref] = t.now[id];
  const soon = `<div class="closed-note"><h2>${t.closedH}</h2><p>${t.closed(escapeHtml(name))}</p><p>${nowText}</p>
        <p class="cta-actions"><a class="button" href="${escapeHtml(nowHref)}">${nowLabel}</a> <a class="text-link" href="${mailto(t.notifySubject(name))}">${t.notify} <span aria-hidden="true">→</span></a></p></div>`;
  const section = ([heading, body]) => `<section><h3>${heading}</h3>${body}</section>`;
  const { on, repository } = config.publicSource;
  const packages = `<p class="early">${status(t.early)} <span>${t.earlyText(mailto(t.earlySubject(name)))}</span></p>
      <p class="release-line">${t.release} <strong data-release="version">${t.releaseLater}</strong> · <span data-release="date">${t.dateLater}</span></p>
      <div class="package-grid">${open.map((platform) => packageCard(t, id, platform, at)).join('')}</div>
      <div data-release="notes" hidden></div>
      <div class="install-grid">${open.map((platform) => when(id, platform, 'ready', section(t.install[platform](escapeHtml(name), id)))).join('')}${section(t.install.verify(at, 'latest.json'))}${on ? section([t.sourceH, t.source(escapeHtml(repository), localPath('/license/', lang))]) : ''}</div>`;
  return {
    current: `download-${id}`, product: id, lang, path: at, og: { projects: 'ogProjects', pdf: 'ogPdf', image: 'ogImage' }[id],
    title: t.pageTitle(name), description: t.pageDescription(name),
    body: `<header class="page-band product-band illustrated"><div>${productMark(id, 'large')}<p class="kicker kicker--name">Download</p><h1>${escapeHtml(name)}</h1><p>${t.what[id]} <a href="${localPath(`/${id}/`, lang)}">${lang === 'de' ? 'Mehr zur App' : 'App details'}</a></p></div>${scene(id)}</header>
    <section class="download-main" aria-label="${escapeHtml(t.pageTitle(name))}">
      ${any(id, 'ready', packages)}${any(id, 'soon', soon)}
      <p class="other-products">${t.others} ${ids.filter((other) => other !== id).map((other) => `<a class="text-link" href="${localPath(`/download/${other}/`, lang)}">${escapeHtml(config.products[other])}</a>`).join(' ')}</p>
    </section>`,
  };
}
