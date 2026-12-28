import {
  __wbg_set_wasm,
  __wbindgen_string_new,
  __wbindgen_throw,
  convertE57 as convertE57Sync,
} from './e57_bg.js';

let initPromise = null;

async function initWasm() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const imports = {
      './e57_bg.js': {
        __wbindgen_string_new,
        __wbindgen_throw,
      },
    };
    const url = new URL('./e57_bg.wasm', import.meta.url);
    let result;
    if (WebAssembly.instantiateStreaming) {
      try {
        result = await WebAssembly.instantiateStreaming(fetch(url), imports);
      } catch {
        const bytes = await fetch(url).then((res) => res.arrayBuffer());
        result = await WebAssembly.instantiate(bytes, imports);
      }
    } else {
      const bytes = await fetch(url).then((res) => res.arrayBuffer());
      result = await WebAssembly.instantiate(bytes, imports);
    }
    __wbg_set_wasm(result.instance.exports);
  })();
  return initPromise;
}

export async function convertE57(data, format) {
  await initWasm();
  return convertE57Sync(data, format);
}
