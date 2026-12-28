// Beim Bauen: jeder Import von @tauri-apps/api/core.js geht über platform/tauri-core.ts (Seitennummer an jedem Aufruf,
// #400) – auch die relativen innerhalb des Pakets (`./core.js` aus event, window, webview, path …), deshalb über den
// aufgelösten Pfad statt über einen Alias auf den Paketnamen. Am Ende des Baus: bindet noch etwas anderes als der Shim
// das Original ein, bricht der Bau ab (so bleibt kein Aufruf ohne Nummer im Bündel).
import { normalizePath, type Plugin } from "vite";

const ORIGINAL = /[\\/]@tauri-apps[\\/]api[\\/]core\.js$/;

export function tauriKernMitSeite(shimPfad: string): Plugin {
  const shim = normalizePath(shimPfad);
  return {
    name: "bergwork-tauri-core-seite",
    enforce: "pre",
    apply: "build",
    async resolveId(source, importer, options) {
      if (!importer || normalizePath(importer) === shim) return null;
      if (source !== "@tauri-apps/api/core" && !source.endsWith("/core.js")) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      return r && ORIGINAL.test(r.id) ? shim : null;
    },
    buildEnd(fehler) {
      if (fehler) return;
      for (const id of this.getModuleIds()) {
        if (!ORIGINAL.test(id)) continue;
        const fremd = (this.getModuleInfo(id)?.importers ?? []).filter((i) => normalizePath(i) !== shim);
        if (fremd.length) this.error(`@tauri-apps/api/core ohne Seitennummer eingebunden von: ${fremd.join(", ")} (#400, scripts/vite-tauri-core.ts)`);
      }
    },
  };
}
