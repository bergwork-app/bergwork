/**
 * System clipboard helpers of the Word view. Copy and cut write text/html and text/plain together (the promise form of
 * ClipboardItem keeps the user gesture alive in Safari while the engine answers); paste reads both, or an image.
 */

/** Writes { text, html } to the clipboard. Falls back to plain text where rich items are refused. */
export async function writeClipboard({ text = '', html = '' }) {
  try {
    if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      return true;
    }
  } catch { /* fall through to plain text */ }
  try { await navigator.clipboard?.writeText(text); return true; } catch { /* no clipboard access */ }
  return legacyCopy(text);
}

function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('aria-hidden', 'true');
  Object.assign(area.style, { position: 'fixed', top: '0', left: '0', opacity: '0' });
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Reads the clipboard: { text, html, image (base64) }; empty strings when the browser refuses. */
export async function readClipboard() {
  const out = { text: '', html: '', image: '' };
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      if (item.types.includes('text/html')) out.html ||= await (await item.getType('text/html')).text();
      if (item.types.includes('text/plain')) out.text ||= await (await item.getType('text/plain')).text();
      const image = item.types.find((t) => t.startsWith('image/'));
      if (image && !out.html && !out.text) out.image = await toBase64(await item.getType(image));
    }
    if (out.html || out.text || out.image) return out;
  } catch { /* permission denied or not supported: try plain text */ }
  try { out.text = await navigator.clipboard.readText(); } catch { out.denied = true; }
  return out;
}

/** Lets the user pick a picture file; resolves { name, data (base64), width (pt at 96 dpi) } or null when cancelled. */
export function pickPicture() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp';
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) { resolve(null); return; }
      const data = await toBase64(file);
      let width = 0;
      try { const bitmap = await createImageBitmap(file); width = bitmap.width * 0.75; bitmap.close(); } catch { /* the engine reads the size itself */ }
      resolve({ name: file.name, data, width });
    });
    input.addEventListener('cancel', () => { input.remove(); resolve(null); });
    document.body.appendChild(input);
    input.click();
  });
}
