// Puts the postal address into the legal pages of a finished build. It is not in this repository: the build reads it from
// BERGWORK_POSTAL_ADDRESS ("street|postal code and city"). A build for the live sites stops when a page would go out without one;
// any other build keeps the link to the published imprint.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The terms of berg:work only link to the legal notice.
const PAGES = {
  fernwork: { notice: 'legal/imprint.html', privacy: 'legal/privacy.html', terms: 'legal/tos.html' },
  bergwork: { notice: 'legal/index.html', privacy: 'privacy/index.html' },
};
const LINK = {
  fernwork: 'Anschrift / Address: <a href="https://fernwork.net/legal/imprint">fernwork.net/legal/imprint</a><br>\n\n',
  bergwork: 'Anschrift / Address: <a href="https://bergwork.app/legal/">bergwork.app/legal</a>',
};
const TERMS = { '': ', Germany (details in the <a href="imprint">', 'de/': ' an (Angaben im <a href="imprint">' };

/** Does the page name a postal address? The privacy page also has the one of the supervisory authority. */
function complete(html, page, marker) {
  if (page === 'terms') return /\d{5} \S[^<]{0,80}$/.test(html.split(marker)[0]) && html.includes(marker);
  return (html.match(/\b\d{5} \p{Lu}/gu) ?? []).length >= (page === 'privacy' ? 2 : 1) && !html.includes(marker);
}

export async function insertAddress(dist, site, { env = process.env, live = process.argv.includes('--live') || env.WORKERS_CI === '1' || env.BERGWORK_LIVE === '1' } = {}) {
  const address = env.BERGWORK_POSTAL_ADDRESS;
  const fields = (address ?? '').split('|').map((s) => s.trim());
  if (address && (fields.length !== 2 || fields.some((s) => !s || /[\r\n<>&]/.test(s)) || !/^\d{5} \S/.test(fields[1]))) {
    throw new Error('BERGWORK_POSTAL_ADDRESS must be "street|postal code and city".');
  }
  if (!address && !live) return;
  const [street, city] = fields;
  for (const prefix of ['', 'de/']) {
    for (const [page, name] of Object.entries(PAGES[site])) {
      const file = path.join(dist, prefix + name);
      const marker = page === 'terms' ? TERMS[prefix] : LINK[site];
      let html = await readFile(file, 'utf8');
      if (address && !complete(html, page, marker)) {
        const text = page === 'terms' ? `, ${street}, ${city}${prefix ? ',' : ''}${marker}`
          : site === 'fernwork' ? `${street}<br>\n        ${city}<br>\n` : `${street}<br />${city}`;
        html = html.replace(marker, () => text);
        await writeFile(file, html);
      }
      if (!complete(html, page, marker) || (address && !(html.includes(street) && html.includes(city)))) {
        throw new Error(`${prefix}${name}: no postal address. ${address ? 'Check the template.' : 'Set BERGWORK_POSTAL_ADDRESS for a live build.'}`);
      }
    }
  }
}
