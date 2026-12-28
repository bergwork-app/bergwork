export function render() {
  return {
    current: 'offline',
    path: '/offline/',
    title: 'Offline',
    description: 'This berg:work page is not available offline.',
    body: `<section class="message-page"><p class="kicker">Connection</p><h1>Offline</h1><p>This page is not cached on your device. Reconnect and reload, or return to the cached home page.</p><a class="button" href="/">Go to home page</a></section>`,
  };
}
