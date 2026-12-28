import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';
import { localPath } from '../lib/layout.mjs';

// Who uses berg:work free of charge, who needs a licence, and how to ask for a price (Florian, 2026-12-28). Everything here
// is taken from /license/ (license.mjs, LICENSING.md); no price, discount or service that is not there. Both languages.
const T = {
  en: {
    title: 'Pricing', kicker: 'Projects, PDF and Image', h1: 'Pricing',
    lead: 'Free for private use and for offices with up to 3 people. Larger companies need a licence, with the price on request.',
    description: 'berg:work is free for private use and for offices and companies with up to 3 people. Larger companies get an enterprise licence, price on request.',
    freeH: 'Free',
    free: ['<strong>Private individuals</strong>, for example for hobbies, household and learning', '<strong>Offices and companies with up to 3 people</strong>, including paid work for clients', '<strong>Schools, universities and non-profit research</strong>', '<strong>Companies of any size</strong> that want to try and test berg:work'],
    freeNote: 'No registration and no licence key.', get: 'Go to downloads',
    firmH: 'Enterprise licence', price: 'Price on request',
    firm: 'If more than 3 people in your company use berg:work in everyday work, you need an enterprise licence. Everyone who works there counts, part-time staff, trainees and interns included. If your company grows past 3, you have 90 days to get it.',
    ask: 'Tell us your company name, the number of people and which apps you want to use.',
    button: 'Ask for a price', subject: 'Enterprise licence berg:work', mailLabel: 'Email',
    more: (href) => `This is a summary. All rules and the full licence text are on the <a href="${href}">licence page</a>.`,
  },
  de: {
    title: 'Preise', kicker: 'Projects, PDF und Image', h1: 'Preise',
    lead: 'Kostenlos für Privatpersonen und für Büros mit höchstens 3 Personen. Größere Firmen brauchen eine Lizenz, den Preis gibt es auf Anfrage.',
    description: 'berg:work ist kostenlos für Privatpersonen und für Büros und Firmen mit höchstens 3 Personen. Größere Firmen bekommen eine Firmenlizenz, Preis auf Anfrage.',
    freeH: 'Kostenlos',
    free: ['<strong>Privatpersonen</strong>, etwa für Hobby, Haushalt und Lernen', '<strong>Büros und Firmen mit höchstens 3 Personen</strong>, auch für bezahlte Aufträge', '<strong>Schulen, Hochschulen und gemeinnützige Forschung</strong>', '<strong>Firmen jeder Größe</strong>, die berg:work ausprobieren und testen wollen'],
    freeNote: 'Ohne Anmeldung und ohne Lizenzschlüssel.', get: 'Zu den Downloads',
    firmH: 'Firmenlizenz', price: 'Preis auf Anfrage',
    firm: 'Arbeiten in eurer Firma mehr als 3 Personen im Alltag mit berg:work, braucht ihr eine Firmenlizenz. Gezählt werden alle, die mitarbeiten, auch Teilzeit, Auszubildende und Praktikanten. Wächst eure Firma über 3 Personen, habt ihr 90 Tage Zeit dafür.',
    ask: 'Schreib uns euren Firmennamen, die Anzahl der Personen und welche Apps ihr nutzen wollt.',
    button: 'Preis anfragen', subject: 'Firmenlizenz berg:work', mailLabel: 'E-Mail',
    more: (href) => `Das ist eine Zusammenfassung. Alle Regeln und den Lizenztext findest du auf der Seite <a href="${href}">Lizenz</a>.`,
  },
};

export function render(context, lang = 'en') {
  const t = T[lang], at = (path) => localPath(path, lang), mail = escapeHtml(config.contactEmail);
  return {
    current: 'pricing', lang, path: at('/pricing/'), title: t.title, description: t.description,
    body: `<header class="page-band"><div><p class="kicker">${t.kicker}</p><h1>${t.h1}</h1><p>${t.lead}</p></div></header>
    <section class="pick-section" aria-label="${t.title}">
      <div class="plans">
        <article><h2>${t.freeH}</h2><ul>${t.free.map((item) => `<li>${item}</li>`).join('')}</ul><p>${t.freeNote}</p><a class="button button--cream" href="${at('/download/')}">${t.get}</a></article>
        <article><h2>${t.firmH}</h2><p class="plan-price">${t.price}</p><p>${t.firm}</p><p>${t.ask}</p><a class="button" href="mailto:${mail}?subject=${encodeURIComponent(t.subject)}">${t.button}</a><p>${t.mailLabel}: <a href="mailto:${mail}?subject=${encodeURIComponent(t.subject)}">${mail}</a></p></article>
      </div>
      <p class="plans-more">${t.more(at('/license/'))}</p>
    </section>`,
  };
}
