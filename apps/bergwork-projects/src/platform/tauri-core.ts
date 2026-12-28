// @tauri-apps/api/core mit Seitennummer (#400). vite.config.ts lenkt beim Bauen jeden Import von dessen core.js hierher um –
// auch die relativen innerhalb von @tauri-apps/api (`./core.js` aus event, window, webview …). Alles andere kommt
// unverändert aus dem Original; nur `invoke` geht über `seiteAufruf` (platform/seite.ts). Innerhalb von core.js selbst
// (Resource.close, addPluginListener) bleibt der Originalaufruf ohne Nummer – Rust nimmt ihn an und protokolliert ihn.
export * from "@tauri-apps/api/core";
import type { InvokeArgs, InvokeOptions } from "@tauri-apps/api/core";
import { seiteAufruf } from "./seite";

export async function invoke<T>(cmd: string, args: InvokeArgs = {}, options?: InvokeOptions): Promise<T> {
  return seiteAufruf<T>(cmd, args, options);
}
