import config from '../../site.config.mjs';
import { escapeHtml } from '../lib/html.mjs';

// Answered by worker.js with status 503 when a download link cannot reach the update server.
export function render() {
  return {
    current: 'download-unavailable',
    path: '/download/unavailable/',
    noindex: true,
    title: 'Download not available right now',
    description: 'The download link could not be generated right now. Please try again shortly.',
    body: `<section class="message-page"><p class="kicker">Download</p><h1>Not available right now</h1><p>The download server did not respond, so the link could not be generated. Please try again in a few minutes. If the problem continues, <a href="mailto:${escapeHtml(config.contactEmail)}?subject=${encodeURIComponent('berg:work download unavailable')}">let us know by email</a>.</p><p class="band-actions"><a class="button" href="/download/">Back to downloads</a></p></section>`,
  };
}
