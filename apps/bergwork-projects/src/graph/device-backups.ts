// Sicherungen des Zustands je Konto auf dem Desktop (src-tauri statefile `keep`/`kept_for`/`restore`/`forget`) für den
// Abgleich (graph/sync.ts StoreApi). Eigenes Modul, mit dem Abgleich nachgeladen – nicht im Startpfad (Bundle-Budget).
// Prüfung An-/Abmeldung 20.11.2026, Befund 5.

import type { State } from "../domain/types";
import { deleteBlobs } from "../domain/blobs";
import { nativeCommand } from "../platform/session";
import { stopDurableSaves } from "../platform/persist";
import type { StoreApi } from "./sync";

export function deviceBackups(store: { getState(): State; flush(): Promise<void> }): Pick<StoreApi, "keepBeforeReset" | "keptFor" | "restoreKept" | "forgetAccount" | "reload"> {
  return {
    // Stand vor dem Neubeginn mit einem anderen Konto bzw. beim Abmelden sichern – mit dem Konto, dem er gehört
    async keepBeforeReset(reason, account) {
      await store.flush();
      await nativeCommand("state_keep", { reason, account: account ?? null });
    },
    async keptFor(account) {
      const secs = await nativeCommand<number | null>("state_kept", { account });
      return secs ? { at: new Date(secs * 1000).toISOString() } : null;
    },
    // Ab der Anforderung schreibt die Rust-Seite bis zum Neuladen nichts mehr (meldet aber Erfolg): vorher nichts mehr
    // als dauerhaft zusagen (Merker vor `POST …/send`, platform/persist.ts)
    async restoreKept(account) {
      stopDurableSaves();
      const ok = await nativeCommand<boolean>("state_restore_kept", { account }).catch((error: unknown) => {
        stopDurableSaves(false);
        throw error;
      });
      if (!ok) stopDurableSaves(false);
      return ok ? "reload" : false;
    },
    reload: () => location.reload(),
    async forgetAccount(account) {
      await nativeCommand("state_forget", { account });
      // abgelegte Anhänge/Uploads dieses Stands (IndexedDB); Beispieldaten haben eigene Schlüssel
      const s = store.getState();
      const keys = [...`${JSON.stringify(s.files)}${JSON.stringify(s.mails)}`.matchAll(/"type":"blob","key":"([^"]+)"/g)].map((m) => m[1]!).filter((k) => !k.startsWith("sample:"));
      await deleteBlobs(keys);
    },
  };
}
