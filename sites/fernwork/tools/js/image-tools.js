import { loadCSS } from '../../assets/utils.js';

let controller = null;

export async function init() {
  const host = document.getElementById('img-workbench-root');
  if (!host) return;
  await loadCSS('./vendor/image-tools/oo-image-tools.css?v=20261023u');
  const bundle = await import('../vendor/image-tools/oo-image-tools.js?v=20261023u');
  controller = bundle.mount(host);
}

export function destroy() {
  controller?.unmount();
  controller = null;
}
