// 404-Seite der deutschen Fassung: Cloudflare zeigt für unbekannte Adressen unter /de/ die nächstgelegene 404.html.
export function render() {
  return {
    current: 'not-found',
    lang: 'de',
    path: '/de/404.html',
    switchTo: '/',
    title: 'Seite nicht gefunden',
    description: 'Unter dieser Adresse gibt es auf bergwork.app keine Seite.',
    body: `<section class="message-page"><p class="kicker">404</p><h1>Seite nicht gefunden</h1><p>Unter dieser Adresse gibt es keine Seite. Über die folgenden Links geht es weiter.</p><p class="band-actions"><a class="button" href="/de/">Startseite</a> <a class="text-link" href="/de/projects/">berg:work Projects <span aria-hidden="true">→</span></a> <a class="text-link" href="/de/download/">Downloads <span aria-hidden="true">→</span></a> <a class="text-link" href="https://fernwork.net/tools/pdf-tools">PDF Tools auf Fernwork <span aria-hidden="true">→</span></a> <a class="text-link" href="https://fernwork.net/tools/image-pro">Image Pro auf Fernwork <span aria-hidden="true">→</span></a></p></section>`,
  };
}
