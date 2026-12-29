// Sicherungen des Zustands je Konto auf dem Desktop (src-tauri statefile `keep`/`read_session`/`release_session`/`forget`) für den
// Abgleich (graph/sync.ts StoreApi). Eigenes Modul, mit dem Abgleich nachgeladen – nicht im Startpfad (Bundle-Budget).
// Prüfung An-/Abmeldung 20.11.2026, Befund 5.

import type { State } from "../domain/types";
import { accountPrefs } from "../domain/account-prefs";
import { blobKeysInUse } from "../domain/files";
import { deleteBlobs } from "../domain/blobs";
import { nativeCommand } from "../platform/session";
import { decodeLines } from "../platform/sections";
import { applyPatches, type Patch } from "../store/patches";
import { migrateState, repairDataKeys } from "../domain/status";
import type { Envelope } from "../platform/types";
import { t } from "../i18n";
import "../i18n/hinweise";
import type { StoreApi } from "./sync";

/** Wie beim Start, aber ohne den offenen Stand oder dessen Journal anzutasten. */
export function readSession(snapshot: string, journal: string): State {
  const env = decodeLines<Envelope>(snapshot.split("\n"), false);
  if (env.format !== 1 || env.state?.version !== 3) throw new Error(t("anm.restore.failed"));
  const state = migrateState(env.state);
  const entries = journal.split("\n").filter(Boolean).map(line => JSON.parse(line) as { seq: number; patches?: Patch[] });
  if (entries.some(e => !Number.isSafeInteger(e.seq))) throw new Error(t("anm.restore.failed"));
  applyPatches(state, entries.filter(e => e.seq > (env.seq ?? 0)).sort((a, b) => a.seq - b.seq).flatMap(e => e.patches ?? []));
  repairDataKeys(state);
  return state;
}

export function deviceBackups(store: { getState(): State; flush(): Promise<void>; persistDurably?(): Promise<boolean> }): Pick<StoreApi, "keepBeforeReset" | "sessions" | "readSession" | "releaseSession" | "forgetAccount"> {
  return {
    async keepBeforeReset(reason, account) {
      await store.flush();
      if (account && store.persistDurably && !(await store.persistDurably())) throw new Error(t("hw.save.failed"));
      const path = await nativeCommand<string | null>("state_keep", { reason, account: account ?? null });
      if (account && !path) throw new Error(t("hw.save.failed"));
      return path?.split(/[\\/]/).pop();
    },
    sessions: account => nativeCommand<string[]>("state_sessions", { account }),
    async readSession(account, name) {
      const [snapshot, journal] = await nativeCommand<[string, string]>("state_read_session", { account, name });
      return readSession(snapshot, journal);
    },
    releaseSession: (account, name) => nativeCommand<void>("state_release_session", { account, name }),
    async forgetAccount(account) {
      await nativeCommand("state_forget", { account });
      // abgelegte Anhänge/Uploads dieses Stands (IndexedDB); Beispieldaten haben eigene Schlüssel
      const s = store.getState();
      const keys = blobKeysInUse(s);
      for (const task of s.tasks) for (const a of task.attachments ?? []) if (a.blob) keys.add(a.blob);
      const prefs = accountPrefs();
      if (prefs.owner === account) for (const a of Object.values(prefs.draftFiles()).flat()) if (a.content?.type === "blob") keys.add(a.content.key);
      await deleteBlobs([...keys].filter((k) => !k.startsWith("sample:")));
    },
  };
}
