// Offline-Seite der deutschen Fassung; der Service Worker zeigt sie für Adressen unter /de/.
export function render() {
  return {
    current: 'offline',
    lang: 'de',
    path: '/de/offline/',
    title: 'Offline',
    description: 'Diese Seite von berg:work ist offline nicht verfügbar.',
    body: `<section class="message-page"><p class="kicker">Verbindung</p><h1>Offline</h1><p>Diese Seite ist nicht auf deinem Gerät zwischengespeichert. Stelle wieder eine Verbindung her und lade neu, oder gehe zurück zur gespeicherten Startseite.</p><a class="button" href="/de/">Zur Startseite</a></section>`,
  };
}
