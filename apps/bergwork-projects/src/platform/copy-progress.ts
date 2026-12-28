// Kopieren/Verschieben von oder auf ein Laufwerk (USB-Stick, „Dieser PC“): Eintrag in der Übertragungsliste mit den
// bisher geschriebenen Bytes (Rust zählt mit, `files_copy_progress`); Größe aus dem Zustand, soweit bekannt. Nachgeladen
// vom Dateiabgleich (platform/filesync.ts), nur wenn ein Laufwerk beteiligt ist.

import type { FileNode, FileRoot, ID } from "../domain/types";
import type { FilesApi } from "./types";
import type { PlannedOp } from "./localfs";
import { getState } from "../store/store";
import { folderStats } from "../domain/files";
import { LOUD_BYTES, LOUD_ITEMS, startTransfer, type TransferHandle } from "./transfers";
import { toast } from "../store/ui";
import { isCancelError } from "./localfs";
import { platform } from "./index";
import { t } from "../i18n";
import "../i18n/laufwerke";
// Texte „Abbrechen“/„Kopieren abgebrochen“ (Abbrechen gibt es nur bei diesen Kopien)
import "../i18n/auswahl";

export async function tracked<T>(moving: Extract<PlannedOp, { op: "copy" | "move" }>[], target: FileRoot | undefined, files: FilesApi, run: () => Promise<T>): Promise<T> {
  const s = getState();
  const parent = moving[0]!.to.replace(/[\\/][^\\/]*$/, "");
  const last = parent.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const targetName = target ? (target.localPaths?.[platform.info.deviceId]?.replace(/[\\/]+$/, "") === parent.replace(/[\\/]+$/, "") ? target.label : last || target.label) : last;
  const size = moving.reduce((n, o) => {
    const node = s.files.find((f) => f.id === o.id);
    return n + (!node ? 0 : node.kind === "file" ? (node.size ?? 0) : folderStats(s, node.id).size);
  }, 0);
  const cancel = files.copyCancel;
  const handle = startTransfer({ name: t(moving.every((o) => o.op === "move") ? "drives.movingTo" : "drives.copyingTo", { target: targetName }), kind: "copy", total: size || undefined, nodes: moving.map((o) => o.id), cancel: cancel ? () => void cancel().catch(() => undefined) : undefined });
  const progress = files.copyProgress!;
  // still: Fortschritt ohne Basis zählt ab 0
  const base = await progress().catch(() => 0);
  let total = size;
  const timer = setInterval(() => {
    void progress().then((n) => {
      const loaded = n - base;
      // Ordnerinhalt war nicht ganz bekannt: Größe unbekannt, nur die geschriebenen Bytes zeigen
      if (loaded > total) total = 0;
      handle.progress(loaded, total || undefined);
    }, () => undefined);
  }, 250);
  try {
    const result = await run();
    clearInterval(timer);
    const failed = Array.isArray(result) ? (result as { ok: boolean; error?: string }[]).find((r) => !r.ok && !isCancelError(r.error)) : undefined;
    if (failed) handle.fail(failed.error ?? t("platform.unknownError"));
    else handle.done();
    if (handle.canceled) toast(t("auswahl.copyCanceled"));
    void import("./drives").then((m) => m.refreshDrives());
    return result;
  } catch (error) {
    clearInterval(timer);
    handle.fail(error);
    throw error;
  }
}

// ---------------------------------------------------------------- Kopien/Verschiebungen ohne Laufwerk (je Element)

/** So oft fragt der Fortschritt Rust nach den geschriebenen Bytes einer laufenden Kopie (ms) */
const POLL_MS = 250;

export interface PerItem {
  /** Gehört der Vorgang zu dieser Übertragung? */
  has(id: ID): boolean;
  /** Während ein Element läuft: Bytes aus Rust (`files_copy_progress`) mitzählen; liefert das Ende des Zählens */
  watch(id: ID, copyProgress?: () => Promise<number>): () => void;
  /** Element fertig */
  step(id: ID): void;
  end(failed: string[]): void;
  readonly canceled: boolean;
}

/**
 * Übertragung für die Kopien/Verschiebungen eines Plans (#296: jede Kopie und jedes Verschieben in einen anderen Ordner
 * steht in den Aktivitäten, mit Abschluss bzw. Fehler; der Fortschritt erscheint auch an den Zeilen). `slow`: Vorgänge,
 * die dauern (Kopie, anderes Laufwerk) – nur sie lassen die Liste aufklappen. Größen aus dem Zustand.
 */
export function perItem(ops: Extract<PlannedOp, { op: "copy" | "move" }>[], cancel?: () => void, slow: ReadonlySet<PlannedOp> = new Set(ops)): PerItem {
  const s = getState();
  const kids = new Map<ID, FileNode[]>();
  for (const f of s.files) if (f.parentId && !f.trashedAt) kids.set(f.parentId, [...(kids.get(f.parentId) ?? []), f]);
  const byId = new Map(s.files.map((f) => [f.id, f]));
  const bytes = (node: FileNode | undefined): number => (!node ? 0 : node.kind === "file" ? node.size ?? 0 : (kids.get(node.id) ?? []).reduce((n, c) => n + bytes(c), 0));
  const size = new Map(ops.map((o) => [o.id, bytes(byId.get(o.id))]));
  const total = [...size.values()].reduce((a, b) => a + b, 0);
  const slowOps = ops.filter((o) => slow.has(o));
  const slowBytes = slowOps.reduce((n, o) => n + (size.get(o.id) ?? 0), 0);
  const first = byId.get(ops[0]!.id)?.name ?? "";
  // ohne bekannte Größen zählen die Elemente (Ordner nie geöffnet: Inhalt unbekannt)
  const byCount = total === 0;
  const handle: TransferHandle = startTransfer({
    name: ops.length === 1 ? first : t("files.items2", { count: ops.length }),
    kind: ops.every((o) => o.op === "move") ? "move" : "copy",
    total: byCount ? ops.length : total,
    ...(byCount ? { unit: "items" as const } : {}),
    nodes: ops.map((o) => o.id),
    quiet: slowBytes < LOUD_BYTES && slowOps.length < LOUD_ITEMS,
    cancel,
  });
  const ids = new Set(ops.map((o) => o.id));
  let loaded = 0;
  let done = 0;
  const report = (extra = 0) => (byCount ? handle.progress(done, ops.length) : handle.progress(loaded + extra, total));
  return {
    has: (id) => ids.has(id),
    watch(id, copyProgress) {
      const own = size.get(id) ?? 0;
      if (!copyProgress || !own || byCount) return () => undefined;
      let base: number | null = null;
      let stopped = false;
      void copyProgress().then((n) => void (base = n), () => undefined);
      const timer = setInterval(() => {
        void copyProgress().then((n) => {
          if (stopped || base === null) return;
          // Größe aus dem Zustand zu klein (Ordner nicht ganz eingelesen): nie über das Element hinaus zählen
          const within = Math.min(own, Math.max(0, n - base));
          report(within);
          handle.part(id, within / own);
        }, () => undefined);
      }, POLL_MS);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
    step(id) {
      loaded += size.get(id) ?? 0;
      done += 1;
      handle.part(id, 1);
      report();
    },
    end(failed) {
      if (handle.canceled) return toast(t("auswahl.copyCanceled"));
      if (failed.length) handle.fail(failed[0]);
      else handle.done();
    },
    get canceled() {
      return handle.canceled;
    },
  };
}
