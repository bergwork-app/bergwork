import React from 'react';
import { createRoot } from 'react-dom/client';
import { OfficeApp } from './shell/OfficeApp.jsx';

const here = new URL('.', import.meta.url).href; // dist/office/ (this file is the entry, chunks sit in chunks/)

/**
 * Mounts an Office app into `root`: mountOffice(root, { app: 'word' | 'sheets' | 'slides', base }). `base` is the
 * URL of the folder holding office-worker.js and runtime-manifest.json (default: next to this file). `notify(text, { type })`
 * shows success messages (the site's toast); errors stay in the editor.
 * @returns {() => void} unmount
 */
export function mountOffice(root, { app = 'word', base = here, notify } = {}) {
  const reactRoot = createRoot(root);
  reactRoot.render(<OfficeApp app={app} base={base} notify={notify} />);
  return () => reactRoot.unmount();
}
