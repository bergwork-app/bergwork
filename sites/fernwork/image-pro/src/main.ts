/**
 * Fernwork's Image Pro: mounts the image editor (packages/image-editor) into tools/image-pro.html. The editor is the
 * one berg:work Image uses; Fernwork's names (product 'fernwork') and Fernwork's colours (fernwork-skin.css) are all
 * that differ. Simple edits stay in Image Tools (tools/image-tools.html), which links here.
 */
import './fernwork-skin.css';
import { mountEditor } from '../../../../packages/image-editor/src/index';
import { createBrowserHost } from '../../../../packages/image-editor/src/platform/browserHost';
import sampleUrl from '../../../../packages/image-editor/src/app/sample/backpack.png?url';

// Fernwork is English everywhere; the editor's German strings wait until the whole site can be translated (PDF-A10).
const locale = 'en' as const;

async function start(): Promise<void> {
  const root = document.getElementById('image-pro-root');
  if (!root) return;
  // The editor follows html[data-theme] afterwards; Fernwork's theme switch changes that attribute.
  const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const handle = await mountEditor(root, {
    host: createBrowserHost(), profile: 'lite', locale, theme, product: 'fernwork',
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

void start();
