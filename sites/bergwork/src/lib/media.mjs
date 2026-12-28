import { access } from 'node:fs/promises';
import path from 'node:path';
import { escapeHtml } from './html.mjs';

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function prepareMedia(media, sourceDir, fingerprintAsset, warnings) {
  const prepared = new Map();
  for (const slot of media) {
    const names = [slot.file, slot.poster].filter(Boolean);
    if (!(await Promise.all(names.map((name) => exists(path.join(sourceDir, name))))).every(Boolean)) {
      warnings.push(`Missing media slot ${slot.id}: ${names.join(' + ')}`);
      continue;
    }
    const urls = {};
    for (const [key, name] of [['file', slot.file], ['poster', slot.poster]]) {
      if (!name) continue;
      urls[key] = await fingerprintAsset(path.join(sourceDir, name), `media/${name}`);
    }
    prepared.set(slot.id, { ...slot, ...urls });
  }
  return prepared;
}

/**
 * The media of one language. German pages take the German capture of a slot when there is one (`<id>-de`, the app
 * in German) and otherwise the same file with its German alt text and caption (`alt_de`, `caption_de`).
 */
export function mediaFor(media, lang) {
  if (lang !== 'de') return { get: (id) => media.get(id) };
  return {
    get(id) {
      const slot = media.get(`${id}-de`) || media.get(id);
      if (!slot) return undefined;
      return { ...slot, lang: 'de', alt: slot.alt_de || slot.alt, caption: slot.caption_de || slot.caption };
    },
  };
}

/** One picture; with `scale` the file has that many pixels per CSS pixel. */
export function picture(file, attributes, scale = 0) {
  return `<img src="${file}"${scale ? ` srcset="${file} ${scale}x"` : ''} ${attributes} />`;
}

/**
 * A short take: it plays muted in a loop while it is on screen (site.js) and has its own pause button. The still lies over
 * the video until it runs, so without JavaScript and with reduced motion the picture stays; the size is fixed, nothing jumps.
 */
export function renderClip(slot) {
  const scale = slot.scale || 2;
  const size = `width="${Math.round(slot.width / scale)}" height="${Math.round(slot.height / scale)}"`;
  return `<div class="clip"><video muted loop playsinline preload="none" ${size} data-in-view-video aria-label="${escapeHtml(slot.alt)}"><source src="${slot.file}" type="video/mp4" /></video>
      <div class="still">${picture(slot.poster, `alt="" ${size} loading="lazy" decoding="async"`)}</div>
      <button class="video-toggle" type="button" data-video-toggle aria-label="${slot.lang === 'de' ? 'Aufnahme anhalten' : 'Pause the recording'}" hidden><span aria-hidden="true"></span></button></div>`;
}

/**
 * One screenshot or one short take. Media are made at 2× (media.json gives their pixel size), so they are marked as
 * 2× and never shown larger than they are sharp; a slot with `scale` (the Projects clips, 960 px wide) is shown at its
 * pixel size divided by that.
 */
export function renderMedia(slot) {
  if (!slot) return '';
  const scale = slot.scale || 2;
  const caption = slot.caption ? `<figcaption>${escapeHtml(slot.caption)}</figcaption>` : '';
  if (slot.kind === 'video') return `<figure class="media-frame media-frame--video">${renderClip(slot)}${caption}</figure>`;
  return `<figure class="media-frame">
    ${picture(slot.file, `alt="${escapeHtml(slot.alt)}" width="${Math.round(slot.width / scale)}" height="${Math.round(slot.height / scale)}" loading="lazy" decoding="async"`, scale)}
    ${caption}
  </figure>`;
}

/** A small picture (or two stacked) next to a short explanation. `body` is trusted HTML from the page module. */
export function featureRow(slots, title, body, { actions = '', example = '' } = {}) {
  const list = (Array.isArray(slots) ? slots : [slots]).filter(Boolean);
  if (!list.length && !example) return '';
  return `<article class="feature-row">
    <div class="feature-row-media">${example || list.map(renderMedia).join('')}</div>
    <div class="feature-row-text">
      <h3>${escapeHtml(title)}</h3>
      ${body}
      ${actions}
    </div>
  </article>`;
}

/** A typeset example on the original editor toolbar. Both lines use the same font and size. */
export function dateExample(img, lang) {
  const de = lang === 'de';
  const date = (day) => de ? `Montage am <mark>${day}.</mark> Juni` : `Installation on <mark>${day}</mark> June`;
  return `<span class="revision">
    <span class="toolbar">${picture(img['pdf-edit'], 'alt="" width="684" height="140" loading="lazy" decoding="async"')}</span>
    <span class="date-example edit">${date(12)}</span>
    <span class="change">${de ? 'Nach der Änderung' : 'After editing'}</span>
    <span class="date-example">${date(19)}</span>
  </span>`;
}
