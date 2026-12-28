import { renderHome } from '../../home/render.mjs';

// Die Startseite liegt in src/home/ (eigener Look, eigene Styles und eigenes Skript).
export function render(context) {
  return renderHome(context, 'de');
}
