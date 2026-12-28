import { renderHome } from '../home/render.mjs';

// The home page lives in src/home/ (its own look, style sheet and script).
export function render(context) {
  return renderHome(context, 'en');
}
