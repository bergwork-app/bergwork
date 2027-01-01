// Startseite in zwei Sprachen. Die Mappe zeigt je Reiter das ganze Fenster. Erst beim Öffnen werden
// das drehbare Schichtenmodell und die vollständige Projects-Demo gebraucht.
import config from '../../site.config.mjs';
import { stage } from '../lib/paper.mjs';
import { escapeHtml, productMark } from '../lib/html.mjs';
import { mediaFor, renderClip, picture } from '../lib/media.mjs';
import { emoji, ico } from './icons.mjs';

// Reiter des Projects-Fensters. x: Lage des Reiters im Fenster (1240 × 775) in px, je Sprache [links, rechts]. cuts: Ausschnitt [Bild, x, y, b, h im
// Fenster, dann links, oben, Breite in % der Scheibe, Zusatzklasse]; die Ausschnitte liegen versetzt, damit sie sich in
// der Schrägansicht nicht überdecken.
export const TABS = [
  { id: 'files', ico: 'folder', x: { en: [291, 368], de: [291, 387] }, cuts: [['row', 546, 202, 660, 102, 4, 8, 46], ['tree', 286, 132, 440, 312, 58, 6, 40]] },
  { id: 'mail', ico: 'mail', x: { en: [370, 461], de: [389, 480] }, cuts: [['row', 289, 136, 291, 77, 4, 11, 42], ['msg', 679, 262, 545, 103, 4, 37, 48]] },
  { id: 'tasks', ico: 'task', x: { en: [463, 565], de: [482, 611] }, cuts: [['card', 905, 190, 284, 152, 58, 12, 38]] },
  { id: 'chat', ico: 'chat', x: { en: [568, 644], de: [614, 690] }, cuts: [['talk', 297, 460, 560, 164, 4, 12, 46, 'fade']] },
  { id: 'calendar', ico: 'cal', x: { en: [646, 768], de: [692, 814] }, cuts: [['week', 470, 276, 250, 168, 58, 8, 34]] },
];
const TAB_X = [22, 37, 52, 66.5, 80];

export const LIVE_HASH = '#/project/p-sonnenhain/files';
/** Bild der Startseite in der Sprache: `<name>[-de].webp` */
const still = (img, name, lang) => img[`${name}${lang === 'de' ? '-de' : ''}`];

const pct = (v, of) => `${(v / of * 100).toFixed(2)}%`;

/** Erzeugte Regeln für home.css: Höhe jeder Scheibe, Lage und Bild jedes Ausschnitts (deutsche Seiten: die
 * deutschen Ausschnitte, wenn es sie gibt). */
export function homeCss(img) {
  const rules = [];
  const url = (name) => { if (!img[name]) throw new Error(`Bild der Startseite fehlt: ${name}.webp`); return img[name]; };
  TABS.forEach((t, i) => {
    rules.push(`#prig [data-t="${t.id}"] { --z: ${(TABS.length - i) * 56}px; --tx: ${TAB_X[i]}%; }`);
    for (const [code, [from, to]] of Object.entries(t.x)) rules.push(`${code === 'de' ? 'html[lang="de"] ' : ''}#prig .hot[data-t="${t.id}"] { left: ${pct(from, 1240)}; width: ${pct(to - from, 1240)}; }`);
    for (const [n, x, y, w, h, x1, y1, w1] of t.cuts) {
      const name = `f-${t.id}-${n}`, frag = `.frag-${t.id}-${n}`;
      rules.push(`${frag} { --x0: ${pct(x, 1240)}; --y0: ${pct(y, 775)}; --w0: ${pct(w, 1240)}; --x1: ${x1}%; --y1: ${y1}%; --w1: ${w1}%; --ar: ${w} / ${h}; background-image: url(${url(name)}); }`);
      rules.push(`html[lang="de"] ${frag} { background-image: url(${url(`${name}-de`)}); }`);
    }
  });
  return rules.join('\n');
}

const T = {
  en: {
    title: 'berg:work — Apps for Microsoft 365, PDF and images',
    description: 'berg:work makes three apps: Projects organises Microsoft 365 by project, PDF edits existing PDF files directly, and Image edits photos and graphics in layers.',
    h1: 'One window<br /><em>per project</em>',
    lead: 'Pick a project to see its emails, files, tasks, Teams chats and calendar entries together. Your emails, files and chats stay in Microsoft 365.',
    download: 'Download Projects', tryIt: 'Open web demo', hold: 'Pause the motion', go: 'Resume the motion',
    sample: 'Sample project', apart: 'Expand layers', together: 'Stack layers', turn: 'Rotate', stackHint: 'Click any tab to switch views.',
    tabs: { files: ['Files', 'SharePoint and OneDrive folders'], mail: ['Mail', 'Project emails from Outlook'], tasks: ['Tasks', 'Project board via Planner'], chat: ['Chat', 'Dedicated Teams channel'], calendar: ['Calendar', 'Project appointments'] },
    cards: { projects: 'Project workspace for Microsoft&nbsp;365 · Windows, macOS, Linux, Android', pdf: 'Edit existing PDFs · In your browser or as an app', image: 'Edit images in layers · In your browser or as an app' },
    projectsH2: 'Try it in<br /><em>your browser</em>',
    projectsLead: 'Explore the app directly in your browser with a sample office. Each tab shows only the items belonging to the active project.',
    downloadShort: 'Download Projects', everything1: 'All features', it: 'Information for IT', fullSize: 'Open in new tab',
    sampleProject: 'Sunnyside office move',
    binderNote: 'The app with a sample office. Choose a tab to see what belongs to the project.',
    liveTitle: 'berg:work Projects web demo', useApp: 'Launch demo',
    close: 'Close', movie: 'Watch recording', window: (tab, detail) => `berg:work Projects, ${tab} tab: ${detail}`,
    projectsTake: 'In the recording: choose the Sunnyside office move, then see its emails, tasks, calendar and files.',
    pdfTake: 'In the recording: move a heading, move the table in the plan together with its label, then change the text.',
    imageTake: 'In the recording: cut out the backpack, place it in the mountains, then add a title with a shadow and brighten the picture.',
    staysH: 'Works right on your<br />Microsoft 365',
    staysLead: 'berg:work Projects reads and writes directly to your existing Microsoft&nbsp;365. Emails, files and chats stay where they are, so colleagues using Outlook or Teams keep working as usual.',
    map: [['Files', 'Project folder in SharePoint or OneDrive'], ['Mail', 'Assigned conversations, stored in Outlook'], ['Tasks', 'Project board synced with Planner'], ['Chat', 'Project channel inside Microsoft Teams']],
    pdfH2: '<span class="grab">Edit</span><br /><em class="grab">PDF files</em>',
    pdfLead: 'Edit existing text, images and vector drawings directly on the page. Change wording in the document’s own font and save a standard PDF.',
    pdfDownload: 'Download berg:work PDF', pdfOpen: 'Open in browser (Fernwork)', everything: 'All features',
    tools: [['Pages', 'Add, reorder, rotate and delete pages, or export a page range.'], ['Redaction', 'Permanently removes selected text from the file instead of covering it.'], ['Signatures', 'Place drawn, typed or image signatures, or sign with a certificate.'], ['OCR', 'Makes scanned pages searchable directly on your device (measured at 2 to 4 seconds on a sample page).']],
    imageH2: 'Edit images<br /><em>in layers</em>',
    imageLead: 'Remove backgrounds locally, combine photos with masks and adjustment layers, and add vector shapes or text. Every layer stays editable until export.',
    imageDownload: 'Download berg:work Image', imageOpen: 'Open in browser (Fernwork)',
    stats: [['27', 'Blend modes', 'Full set of standard layer blend modes.'], ['16', 'Bits per channel', '16-bit documents with ICC colour profile support for PNG, JPEG and TIFF.'], ['5', 'Export formats', 'Export as PNG, JPEG, WebP, AVIF or TIFF at 1×, 2× and 3× scale.'], ['0', 'File uploads', 'Images and local background removal stay on your computer.']],
    goodH: 'Runs on your device',
    facts: [['No berg:work server', 'berg:work Projects connects directly to Microsoft&nbsp;365. Emails, files and chats never pass through our servers.'], ['Local file handling', 'The PDF and image editors open and save files directly on your device.'], ['Optional AI assistant access', 'You can connect Claude Code, Codex, Claude Desktop or VS Code locally on your computer.'], ['No tracking', 'Neither this website nor the apps use cookies, analytics or crash telemetry.']],
  },
  de: {
    title: 'berg:work — Apps für Microsoft 365, PDF und Bilder',
    description: 'berg:work entwickelt drei Programme: Projects ordnet Microsoft 365 nach Projekten, PDF bearbeitet Inhalte direkt im PDF und Image bearbeitet Bilder in Ebenen.',
    h1: 'Ein Projekt,<br /><em>ein Fenster</em>',
    lead: 'Wähl ein Projekt, und E-Mails, Dateien, Aufgaben, Chats und Termine zeigen nur noch, was dazu gehört. E-Mails, Dateien und Chats bleiben dabei in eurem Microsoft 365.',
    download: 'Projects herunterladen', tryIt: 'Web-Demo öffnen', hold: 'Bewegung anhalten', go: 'Bewegung fortsetzen',
    sample: 'Beispielprojekt', apart: 'Ebenen trennen', together: 'Zusammensetzen', turn: 'Drehen', stackHint: 'Klicke auf einen Reiter, um die Ansicht zu wechseln.',
    tabs: { files: ['Dateien', 'Ordner aus SharePoint und OneDrive'], mail: ['Mail', 'Projekt-E-Mails aus Outlook'], tasks: ['Aufgaben', 'Aufgabenboard über Planner'], chat: ['Chat', 'Projektkanal in Teams'], calendar: ['Kalender', 'Termine des Projekts'] },
    cards: { projects: 'Projektansicht für Microsoft&nbsp;365 · Windows, macOS, Linux, Android', pdf: 'PDFs direkt bearbeiten · Im Browser oder als App', image: 'Bilder in Ebenen · Im Browser oder als App' },
    projectsH2: 'Probier es im<br /><em>Browser aus</em>',
    projectsLead: 'Öffne die App mit einem Beispielbüro direkt im Browser. Jeder Reiter zeigt nur die Einträge des ausgewählten Projekts.',
    downloadShort: 'Projects herunterladen', everything1: 'Alle Funktionen', it: 'Infos für die IT', fullSize: 'In neuem Tab öffnen',
    sampleProject: 'Büroumzug Sonnenhain',
    binderNote: 'Die App mit einem Beispielbüro. Wähl einen Reiter und sieh, was zum Projekt gehört.',
    liveTitle: 'berg:work Projects Web-Demo', useApp: 'Demo starten',
    close: 'Schließen', movie: 'Video ansehen', window: (tab, detail) => `berg:work Projects, Reiter ${tab}: ${detail}`,
    projectsTake: 'Im Video: das Projekt Büroumzug Sonnenhain wählen, dann seine Mails, Aufgaben, Termine und Dateien ansehen.',
    pdfTake: 'Im Video: eine Überschrift verschieben, den Tisch im Plan samt Beschriftung versetzen, dann den Text ändern.',
    imageTake: 'Im Video: den Rucksack freistellen, in die Berge setzen, dann einen Titel mit Schatten ergänzen und das Bild aufhellen.',
    staysH: 'Direkt auf eurem<br />Microsoft 365',
    staysLead: 'berg:work Projects liest und schreibt direkt in euer bestehendes Microsoft&nbsp;365. E-Mails, Dateien und Chats bleiben dort, und wer weiter Outlook oder Teams nutzt, arbeitet normal weiter.',
    map: [['Dateien', 'Projektordner in SharePoint oder OneDrive'], ['Mail', 'Zugeordnete Unterhaltungen, weiterhin in Outlook'], ['Aufgaben', 'Projektboard als Planner-Aufgaben'], ['Chat', 'Projektkanal in Microsoft Teams']],
    pdfH2: '<span class="grab">PDFs direkt</span><br /><em class="grab">bearbeiten</em>',
    pdfLead: 'Bearbeite vorhandenen Text, Bilder und Zeichnungen direkt auf der Seite. Ändere Wörter in der Schrift des Dokuments und speichere ein normales PDF.',
    pdfDownload: 'berg:work PDF herunterladen', pdfOpen: 'Im Browser öffnen (Fernwork)', everything: 'Alle Funktionen',
    tools: [['Seiten', 'Seiten ergänzen, umsortieren, drehen, löschen oder als Auswahl speichern.'], ['Schwärzen', 'Löscht markierten Text endgültig aus der Datei, statt ihn nur zu überdecken.'], ['Unterschreiben', 'Unterschrift zeichnen, tippen, als Bild einfügen oder mit Zertifikat signieren.'], ['Texterkennung', 'Macht gescannte Seiten direkt auf deinem Gerät durchsuchbar (gemessen: 2 bis 4 Sekunden an einer Beispielseite).']],
    imageH2: 'Arbeiten<br /><em>in Ebenen</em>',
    imageLead: 'Stelle Motive lokal auf deinem Rechner frei, kombiniere Fotos mit Masken und Korrekturebenen und ergänze Text oder Formen. Alle Ebenen bleiben bis zum Export bearbeitbar.',
    imageDownload: 'berg:work Image herunterladen', imageOpen: 'Im Browser öffnen (Fernwork)',
    stats: [['27', 'Füllmethoden', 'Alle gängigen Füllmethoden für Ebenen sind enthalten.'], ['16', 'Bit pro Kanal', '16-Bit-Dokumente mit Farbprofil-Unterstützung für PNG, JPEG und TIFF.'], ['5', 'Exportformate', 'Export als PNG, JPEG, WebP, AVIF oder TIFF in 1×, 2× und 3×.'], ['0', 'Uploads', 'Dateien und das lokale Freistellen bleiben auf deinem Rechner.']],
    goodH: 'Direkt auf deinem Gerät',
    facts: [['Kein berg:work-Server', 'berg:work Projects verbindet sich direkt mit Microsoft&nbsp;365. Mails, Dateien und Chats laufen über keinen Zwischenserver.'], ['Dateien bleiben lokal', 'PDF- und Bildeditor öffnen und speichern deine Dateien direkt auf deinem Gerät.'], ['Optionale KI-Schnittstelle', 'Auf Wunsch lassen sich Claude Code, Codex, Claude Desktop oder VS Code lokal auf deinem Rechner verbinden.'], ['Kein Tracking', 'Weder diese Webseite noch die Apps nutzen Cookies, Statistik-Dienste oder Absturzberichte.']],
  },
};

const at = (lang, p) => (lang === 'de' ? `/de${p}` : p);
const arrow = (s = 16) => ico('arrow', s);

function stackHtml(t, img, lang) {
  // Die weiteren vier Ansichten laden beim Öffnen des Fensters.
  const shots = TABS.map((tab, i) => {
    const file = still(img, `win-${tab.id}`, lang);
    const attributes = `alt="" data-t="${tab.id}" width="1600" height="1000" decoding="async"`;
    return i ? `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" data-src="${file}" ${attributes} />`
      : picture(file, `${attributes} class="on" loading="lazy"`);
  }).join('');
  const base = `<div class="pane base">${shots}<div class="cover"></div>${TABS.map((tab) => `<button class="hot" type="button" data-t="${tab.id}" aria-label="${t.tabs[tab.id][0]}" tabindex="-1"></button>`).join('')}</div>`;
  const glass = TABS.map((tab) => `<div class="pane glass" data-t="${tab.id}">${tab.cuts.map(([n, , , , , , , , cls]) => `<i class="frag frag-${tab.id}-${n}${cls ? ` ${cls}` : ''}"></i>`).join('')}<span class="tab">${emoji(tab.ico, 18)}${t.tabs[tab.id][0]}</span></div>`).join('');
  return `<div class="stack flat" id="pstack"><div class="rig" id="prig">${base}${glass}</div><div class="hint off" id="phint">${t.stackHint}</div></div>`;
}


const closeButton = (t) => `<button class="close" type="button" aria-label="${t.close}" data-close>×</button>`;
const enlarge = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg>`;
const expand = `<span class="enlarge" aria-hidden="true">${enlarge}</span>`;

function binder(t, img, lang) {
  const tabs = TABS.map(({ id }) => `<button type="button" data-tab="${id}" aria-pressed="${id === 'mail'}">${t.tabs[id][0]}</button>`);
  const pictures = TABS.map(({ id }) => {
    return `<span data-id="${id}"${id === 'mail' ? '' : ' hidden'}>${picture(still(img, `win-${id}`, lang), `alt="${escapeHtml(t.window(...t.tabs[id]))}" width="1600" height="1000" decoding="async"${id === 'mail' ? '' : ' loading="lazy"'}`)}</span>`;
  });
  return `<div class="binder">
    <div class="binder-title">${t.sampleProject}</div>
    <div class="tabs interactive" role="group" aria-label="${t.sampleProject}">${tabs.join('')}</div>
    <button class="sample" disabled type="button" data-open="model" aria-label="${t.apart} – ${t.sampleProject}" aria-haspopup="dialog">
      ${pictures.join('')}${expand}
    </button>
    <p class="take-note">${t.binderNote}</p>
  </div>`;
}

/** Die ganze App im Film, er läuft im Bild von selbst. Der runde Knopf öffnet ihn groß. */
function recording(id, t, m, clip = renderClip) {
  const tape = m.get(id === 'projects' ? 'projects-take' : `${id}-schliff`);
  if (!tape) return '';
  const label = { projects: 'Projects', pdf: 'PDF', image: 'Image' }[id];
  return `<div class="recording">
      <div class="sheet-paper">${clip(tape)}<button class="enlarge" disabled type="button" data-open="${id}-take" aria-label="${label} – ${t.movie}" aria-haspopup="dialog">${enlarge}</button></div>
      <p class="take-note">${t[`${id}Take`]}</p>
    <dialog id="${id}-take" aria-label="${label}">
      <div class="bar"><b>berg:work ${label}</b>${closeButton(t)}</div>
      ${renderClip(tape)}
    </dialog></div>`;
}

/** Der Film von Projects. Sein Halteknopf hält auch die Szene oben an. Bis er läuft, steht sein erstes Bild
 * da (`start`), damit beim Start nichts springt; bei reduzierter Bewegung das gewohnte Standbild. */
const projectsClip = (t, start) => (take) => `<div class="clip"><video muted loop playsinline preload="none" width="${take.width}" height="${take.height}" data-in-view-video aria-label="${escapeHtml(take.alt)}"><source src="${take.file}" type="video/mp4" /></video>
      <div class="still"><picture><source media="(prefers-reduced-motion: no-preference)" srcset="${start}" type="image/webp" /><img src="${take.poster}" alt="" width="${take.width}" height="${take.height}" loading="lazy" decoding="async" /></picture></div>
      <button class="video-toggle hold" type="button" hidden aria-label="${t.hold}" data-off="${t.hold}" data-on="${t.go}"><span aria-hidden="true"></span></button></div>`;

export function renderHome({ assets, media }, lang = 'en') {
  const t = T[lang], img = assets.home, m = mediaFor(media, lang);
  const demo = escapeHtml(config.projectsPreview(lang) + LIVE_HASH);
  const body = `
<header class="hero" id="top">
  <div class="scene">
    ${stage(assets.hero)}
    <div class="note">
      <p class="eyebrow">berg:work Projects</p>
      <h1 class="display">${t.h1}</h1>
      <p class="lead">${t.lead}</p>
      <div class="choices"><a class="choice choice--red" href="${demo}" data-open="live">${t.tryIt}</a><a class="choice" href="${at(lang, '/download/projects/')}">${t.download}</a></div>
    </div>
    ${binder(t, img, lang)}
  </div>
  <div class="shelf"><div class="wrap">
    ${[['projects', 'Projects'], ['pdf', 'PDF'], ['image', 'Image']].map(([key, title]) =>
      `<a href="#${key}"><img class="model" src="${assets.hero[`model-${key}`]}" alt="" width="121" height="110" /><span><b>${title}</b><small>${t.cards[key].replace(' · ', '&nbsp;· ')}</small></span>${arrow(21)}</a>`).join('')}
  </div></div>
</header>

<section class="level" id="projects">
  <div class="wrap">
    <div class="duo">
      <div class="copy">
        <div class="gate">${productMark('projects')}Projects</div>
        <h2 class="display">${t.projectsH2}</h2>
        <p class="lead">${t.projectsLead}</p>
        <div class="row"><a class="btn" href="${demo}" data-open="live">${t.useApp}${arrow()}</a><a class="link" href="${at(lang, '/projects/')}">${t.everything1} ${arrow()}</a></div>
      </div>
      ${recording('projects', t, m, projectsClip(t, still(img, 'take-start', lang)))}
    </div>
    <dialog id="model" aria-label="${t.sampleProject}">
      <div class="bar"><b>berg:work Projects</b>${closeButton(t)}</div>
      <div class="layers">
        ${stackHtml(t, img, lang)}
        <div class="lpanel" id="ppanel">
          <div class="ph"><span class="pj">${emoji('box', 20)}</span>${t.sampleProject}<span>${t.sample}</span></div>
          <div id="prows">${TABS.map((tab) => `<button class="lrow" type="button" data-t="${tab.id}"><span class="th">${emoji(tab.ico, 22)}</span><span><b>${t.tabs[tab.id][0]}</b><small>${t.tabs[tab.id][1]}</small></span>${ico('arrow', 17).replace('class="ic"', 'class="ic go"')}</button>`).join('')}</div>
          <div class="pf"><button class="btn ghost sm" type="button" id="pflat" data-on="${t.together}" data-off="${t.apart}">${t.apart}</button><button class="btn ghost sm" type="button" id="pspin">${t.turn}</button></div>
        </div>
      </div>
    </dialog>
    <dialog id="live" aria-label="${t.liveTitle}">
      <div class="bar"><a class="link" href="${demo}" target="_blank" rel="noopener">${t.fullSize} ${arrow()}</a>${closeButton(t)}</div>
      <iframe id="liveframe" title="${t.liveTitle}" data-src="${demo}"></iframe>
    </dialog>
    <div class="stays">
      <div><h3>${t.staysH}</h3><p class="lead">${t.staysLead}</p>
      <div class="row"><a class="link" href="${at(lang, '/projects/it/')}">${t.it} ${arrow()}</a><a class="link" href="${at(lang, '/download/projects/')}">${t.downloadShort} ${arrow()}</a></div></div>
      <div class="map">${t.map.map(([h, detail]) => `<div><b>${h}</b><span>${detail}</span></div>`).join('')}</div>
    </div>
  </div>
</section>

<section class="level" id="pdf">
  <div class="wrap">
    <div class="duo">
      <div class="copy">
        <div class="gate">${productMark('pdf')}PDF</div>
        <h2 class="display">${t.pdfH2}</h2>
        <p class="lead">${t.pdfLead}</p>
        <div class="row"><a class="btn" href="${at(lang, '/download/pdf/')}">${t.pdfDownload}</a><a class="link" href="https://fernwork.net/tools/pdf-tools">${t.pdfOpen} ${arrow()}</a><a class="link" href="${at(lang, '/pdf/')}">${t.everything} ${arrow()}</a></div>
      </div>
      ${recording('pdf', t, m)}
    </div>
    <div class="tools">${t.tools.map(([h, s]) => `<div><b>${h}</b>${s}</div>`).join('')}</div>
  </div>
</section>

<section class="level" id="image">
  <div class="wrap">
    <div class="duo">
      <div class="copy">
        <div class="gate">${productMark('image')}Image</div>
        <h2 class="display">${t.imageH2}</h2>
        <p class="lead">${t.imageLead}</p>
        <div class="row"><a class="btn" href="${at(lang, '/download/image/')}">${t.imageDownload}</a><a class="link" href="https://fernwork.net/tools/image-pro">${t.imageOpen} ${arrow()}</a><a class="link" href="${at(lang, '/image/')}">${t.everything} ${arrow()}</a></div>
      </div>
      ${recording('image', t, m)}
    </div>
    <div class="stats">${t.stats.map(([n, h, s]) => `<div><b>${n}</b><strong>${h}</strong><span>${s}</span></div>`).join('')}</div>
  </div>
</section>

<section class="level" id="good">
  <div class="wrap">
    <h2 class="display">${t.goodH}</h2>
    <div class="facts">${t.facts.map(([h, s]) => `<div><h3>${h}</h3>${s}</div>`).join('')}</div>
  </div>
</section>`;
  return {
    current: 'home', shell: 'home', path: lang === 'de' ? '/de/' : '/', lang,
    fullTitle: t.title, title: t.title, description: t.description, body,
  };
}
