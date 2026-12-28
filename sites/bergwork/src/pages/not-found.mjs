export function render() {
  return {
    current: 'not-found',
    path: '/404.html',
    switchTo: '/de/',
    title: 'Page not found',
    description: 'There is no page at this address on bergwork.app.',
    body: `<section class="message-page"><p class="kicker">404</p><h1>Page not found</h1><p>There is no page at this address. Continue to one of the main pages below.</p><p class="band-actions"><a class="button" href="/">Home page</a> <a class="text-link" href="/projects/">berg:work Projects <span aria-hidden="true">→</span></a> <a class="text-link" href="/download/">Downloads <span aria-hidden="true">→</span></a> <a class="text-link" href="https://fernwork.net/tools/pdf-tools">PDF Tools on Fernwork <span aria-hidden="true">→</span></a> <a class="text-link" href="https://fernwork.net/tools/image-pro">Image Pro on Fernwork <span aria-hidden="true">→</span></a></p></section>`,
  };
}
