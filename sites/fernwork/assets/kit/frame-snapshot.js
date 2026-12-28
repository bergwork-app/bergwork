// Fernwork One · a PNG of what a same-origin <iframe> shows (ES module, browser). Used by the "For enterprise" dialog's
// "Download preview": the frame's DOM is copied with its CSS, fonts and images inlined (data: URLs), drawn as an SVG
// <foreignObject> into a canvas at `scale`, and encoded as PNG. Only the frame's viewport at its scroll origin is drawn;
// <canvas>, <video> and cross-origin content inside the frame come out empty (the start page and the preview tool
// have none).
const inlined = new Map(); // absolute URL → Promise<data: URL>

function dataUrl(url) {
  if (url.startsWith('data:')) return Promise.resolve(url);
  if (!inlined.has(url)) {
    inlined.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.blob();
    }).then((blob) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    })).catch((err) => { inlined.delete(url); throw err; }));
  }
  return inlined.get(url);
}

/** Every rule of the frame's stylesheets, with url(…) (fonts, images) replaced by data: URLs. */
async function frameCss(doc) {
  const parts = [];
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; } // another origin: not ours
    const base = sheet.href || doc.baseURI;
    for (const rule of rules) parts.push({ text: rule.cssText, base });
  }
  const out = await Promise.all(parts.map(async ({ text, base }) => {
    const urls = [...text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)];
    let css = text;
    for (const [whole, , ref] of urls) {
      try { css = css.replace(whole, `url("${await dataUrl(new URL(ref, base).href)}")`); } catch { /* left out */ }
    }
    return css;
  }));
  // Inside the SVG, :root is the <svg>, not <html>; `:is(html, .x)` matches <html> with :root's specificity (0,1,0),
  // so token blocks and the tenant's higher-specificity overrides keep their order.
  return out.join('\n').replace(/:root\b/g, ':is(html, .fw-snapshot-root)');
}

/**
 * Renders the frame's current view. Returns a PNG Blob of (frame width × scale) × (frame height × scale) pixels.
 * Throws when the browser refuses to read the drawn canvas back.
 */
export async function snapshotFrame(frame, { scale = 2 } = {}) {
  const doc = frame.contentDocument;
  if (!doc?.documentElement) throw new Error('The preview is not loaded yet.');
  const width = frame.offsetWidth; const height = frame.offsetHeight;
  const css = await frameCss(doc);
  const root = doc.documentElement.cloneNode(true);
  root.querySelectorAll('script, noscript, link[rel~="stylesheet"], style, iframe, template').forEach((el) => el.remove());
  // Images: same order in the copy and the original.
  const from = [...doc.querySelectorAll('img')]; const to = [...root.querySelectorAll('img')];
  await Promise.all(to.map(async (img, i) => {
    const src = from[i]?.currentSrc || from[i]?.src;
    img.removeAttribute('srcset'); img.removeAttribute('loading');
    if (!src) return;
    try { img.setAttribute('src', await dataUrl(src)); } catch { img.removeAttribute('src'); }
  }));
  const style = doc.createElement('style');
  style.textContent = `${css}\nhtml{width:${width}px;height:${height}px;overflow:hidden}`;
  (root.querySelector('head') || root).append(style);
  const body = root.querySelector('body');
  const scrolled = doc.scrollingElement?.scrollTop || 0;
  if (body && scrolled) body.style.marginTop = `-${scrolled}px`;
  const xhtml = new XMLSerializer().serializeToString(root);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
  // A data: URL, not a blob: one: Chromium marks a canvas that drew a blob: SVG with <foreignObject> as tainted.
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(doc.body).backgroundColor || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let blob = null;
    try { blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png')); } catch { /* tainted: below */ }
    if (!blob) throw new Error('This browser does not allow saving the preview.');
    return blob;
  }
}
