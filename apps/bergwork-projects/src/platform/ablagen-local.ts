// Gerätepfad → Ort fürs Team (domain/ablagen.ts, Wahrheitsquellen-Plan Schritt 4). Ein am Desktop gewählter Ordner
// ist erst einmal ein Pfad dieses Geräts. Fürs Team taugt er nur als
// - UNC-Pfad (`\\nas\cad\Projekt`): gilt auf jedem Windows-Gerät;
// - Netzlaufwerk (`Z:\CAD\Projekt`): Windows löst den Buchstaben in den UNC-Pfad auf (src-tauri/src/drives.rs);
// - Ordner in einer mit OneDrive synchronisierten Bibliothek: deren Adresse und der Pfad darin.
// Alles andere (lokaler Ordner, `subst`, USB-Stick) bleibt Gerätesache und kommt nie in die Datei.

import { getState, applyExternal, mutate, subscribe } from "../store/store";
import { isUnc, shareCompanyStorage, uncStorage } from "../domain/ablagen";
import { connectLocalRoot } from "../domain/files";
import { canManageCompany } from "../domain/onboarding";
import type { Device, ID, State, StorageLocation } from "../domain/types";
import { platform } from "./index";

const normPath = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

function decode(x: string): string {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
}

/** Ordner in einer hier synchronisierten Bibliothek → Ort in Microsoft 365 (Adresse der Bibliothek + Pfad darin) */
export function syncedStorage(device: Device | undefined, path: string): StorageLocation | null {
  const target = normPath(path);
  const hit = (device?.syncs ?? []).filter((x) => x.url && x.localPath).find((x) => target === normPath(x.localPath) || target.startsWith(`${normPath(x.localPath)}\\`));
  if (!hit) return null;
  const rest = path.replace(/\//g, "\\").replace(/\\+$/, "").slice(hit.localPath.replace(/[\\/]+$/, "").length).split("\\").filter(Boolean).join("/");
  const url = hit.url.replace(/\/+$/, "");
  const personal = /-my\.sharepoint\.|\/personal\//i.test(url);
  const parts = new URL(url).pathname.split("/").filter(Boolean).map(decode);
  const site = personal ? "OneDrive" : (parts[parts.indexOf("sites") + 1] ?? parts[0] ?? "");
  return { kind: personal ? "onedrive" : "sharepoint", site, library: parts.at(-1) ?? "", path: rest, url };
}

/** Ort fürs Team zu einem Pfad dieses Geräts; null = nur dieses Gerät */
export async function teamStorageForPath(s: State, path: string): Promise<StorageLocation | null> {
  if (isUnc(path)) return uncStorage(path);
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  const synced = syncedStorage(device, path);
  if (synced) return synced;
  if (/^[a-z]:/i.test(path)) {
    const unc = await platform.drives?.uncPath?.(path).catch(() => null);
    if (unc && isUnc(unc)) return uncStorage(unc);
  }
  return null;
}

/** Unternehmensablage auf diesem Gerät verbinden; wer die Einrichtung verwaltet, verbindet sie für alle */
export async function connectCompanyFolder(rootId: ID, path: string, label: string) {
  const storage = await teamStorageForPath(getState(), path);
  mutate(label, (d) => {
    connectLocalRoot(d, rootId, platform.info.deviceId, path);
    const root = d.fileRoots.find((r) => r.id === rootId);
    if (!root) return;
    const steward = canManageCompany(d.people.find((p) => p.id === d.me), d);
    if (storage) root.storage = storage;
    else delete root.storage;
    // Verwalter: Ort mit Adresse gilt für alle, lokaler Ordner bewusst nur hier. Sonst: lokaler Ordner nur hier, ein Ort
    // mit Adresse bleibt Gerätesache, bis das Team einen festlegt (dann gilt der). Nie für alle zurückgesetzt.
    if (steward) shareCompanyStorage(d, !!storage);
    else if (!storage) root.team = "local";
    else delete root.team;
  });
}

let started = false;

/**
 * Übergang: Unternehmensablage und weitere Projektordner, die bisher nur als Pfad dieses Geräts verbunden sind, bekommen
 * ihren Ort fürs Team (ohne ihn zu teilen – das entscheidet der Abgleich, graph/sync.ts). Nachgeladen nach dem Start.
 */
export function startAblagenLocal(): () => void {
  if (started || !platform.files) return () => undefined;
  started = true;
  let roots: unknown = null;
  let busy = false;
  const tried = new Set<string>();
  const run = async () => {
    const s = getState();
    if (busy || s.fileRoots === roots) return;
    roots = s.fileRoots;
    busy = true;
    try {
      const dev = platform.info.deviceId;
      const wanted = s.fileRoots.filter((r) => (r.linked || (r.kind === "company" && r.storageFrom !== "main")) && !r.storage && r.localPaths?.[dev] && !tried.has(`${r.id}|${r.localPaths[dev]}`));
      for (const r of wanted) {
        const path = r.localPaths![dev]!;
        tried.add(`${r.id}|${path}`);
        const storage = await teamStorageForPath(getState(), path);
        if (storage) applyExternal((d) => void d.fileRoots.filter((x) => x.id === r.id && !x.storage).forEach((x) => (x.storage = storage)));
      }
    } finally {
      busy = false;
    }
  };
  const off = subscribe(() => void run());
  void run();
  return () => {
    off();
    started = false;
  };
}
