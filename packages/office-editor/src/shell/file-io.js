import { MIME } from './apps.js';

export const baseName = (name) => String(name || 'document').replace(/\.[^.\\/]+$/, '') || 'document';
export const extOf = (name) => (String(name).match(/\.([^.\\/]+)$/)?.[1] || '').toLowerCase();

/** Whether a file name matches an `accept` list like ".docx,.odt". */
export function accepts(accept, name) {
  const ext = `.${extOf(name)}`;
  return accept.split(',').some((item) => item.trim().toLowerCase() === ext);
}

/** Offers bytes as a download (an object URL on a temporary link; nothing leaves the device). */
export function download(name, bytes) {
  const blob = new Blob([bytes], { type: MIME[extOf(name)] || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
