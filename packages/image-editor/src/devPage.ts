/**
 * The editor's development page (index.html): the editor alone in the window, with the browser host and the sample
 * image (`?sample` opens it). Products mount the editor in their own window (apps/bergwork-image,
 * sites/fernwork/image-pro).
 */
import sampleUrl from './app/sample/backpack.png?url';

const locale: 'de' | 'en' = navigator.language.startsWith('de') ? 'de' : 'en';
document.documentElement.lang = locale;

export async function startDevPage(root: HTMLElement): Promise<void> {
  const [{ mountEditor }, { createBrowserHost }] = await Promise.all([import('./index'), import('./platform/browserHost')]);
  const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const handle = await mountEditor(root, {
    host: createBrowserHost(), profile: 'lite', locale, theme,
    sample: {
      name: 'backpack.png',
      async load(): Promise<Blob> {
        const response = await fetch(sampleUrl);
        if (!response.ok) throw new Error(`The sample image could not be loaded (HTTP ${response.status}).`);
        return response.blob();
      },
    },
  });
  const url = new URL(location.href);
  if (url.searchParams.has('sample')) {
    url.searchParams.delete('sample');
    history.replaceState(history.state, '', url);
    void handle.openSample?.();
  }
}
