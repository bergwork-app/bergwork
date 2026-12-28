// berg:work Image for the web: berg:work's window (title bar, appearance, home link) around the editor.
// Schliff-Look (packages/ui-bergwork/schliff) vor dem ersten Bild des Fensters: das Thema setzt public/appearance.js,
// die Schliff-Tokens lesen es an hc-theme-light/-dark (danach hält useAppearance beides aktuell).
document.documentElement.dataset['look'] = 'schliff';
document.documentElement.classList.add(document.documentElement.dataset['theme'] === 'light' ? 'hc-theme-light' : 'hc-theme-dark');
const root = document.getElementById('root');
if (root) void import('./standalone').then(({ startStandalone }) => startStandalone(root));
export {};
