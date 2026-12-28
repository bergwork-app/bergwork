// A frame written in a font the editor ships embeds a subset; verifying it
// after a cold reopen fetches the full program relative to the worker URL
// (tools/vendor/pdf-tools/fallback-fonts/ in the browser). Unit tests bundle
// the worker from vendor/build/src and Node's fetch cannot read file: URLs,
// so serve fallback-fonts/** from the built tools/vendor/pdf-tools copy, or
// from the package's assets when it is not built yet (the laptop runs unit
// tests before prepare:shared; the latin library has the same layout there).
import { readFile } from 'node:fs/promises';

const pdfToolsRoot = new URL('../../tools/vendor/pdf-tools/', import.meta.url);
const packageFontsRoot = new URL('../../../../packages/pdf-editor/assets/', import.meta.url);

export function serveBundledFontsToWorker(t) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input?.url ?? input));
    const index = url.pathname.indexOf('/fallback-fonts/');
    if (url.protocol !== 'file:' || index < 0) return original(input, init);
    for (const root of [pdfToolsRoot, packageFontsRoot]) {
      try {
        return new Response(await readFile(new URL(`.${url.pathname.slice(index)}`, root)));
      } catch {}
    }
    return new Response(null, { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; });
}
