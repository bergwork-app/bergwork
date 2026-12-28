import config from '../../../site.config.mjs';
import { escapeHtml } from '../../lib/html.mjs';

// worker.js antwortet damit (Status 503), wenn ein Download-Link den Update-Server nicht erreicht.
export function render() {
  return {
    current: 'download-unavailable',
    lang: 'de',
    path: '/de/download/unavailable/',
    noindex: true,
    title: 'Download gerade nicht erreichbar',
    description: 'Der Download-Link konnte gerade nicht erzeugt werden. Bitte versuch es in ein paar Minuten erneut.',
    body: `<section class="message-page"><p class="kicker">Download</p><h1>Gerade nicht erreichbar</h1><p>Der Download-Server hat nicht geantwortet, daher konnte der Link nicht erzeugt werden. Bitte versuch es in ein paar Minuten erneut. Falls das Problem bestehen bleibt, <a href="mailto:${escapeHtml(config.contactEmail)}?subject=${encodeURIComponent('berg:work Download nicht erreichbar')}">schreib kurz per E-Mail</a>.</p><p class="band-actions"><a class="button" href="/de/download/">Zurück zu den Downloads</a></p></section>`,
  };
}
