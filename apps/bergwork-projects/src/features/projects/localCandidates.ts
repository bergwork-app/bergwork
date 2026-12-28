// Hauptablage auf einem Netzlaufwerk oder lokal (nicht in einem OneDrive-Sync-Ordner): die Unterordner liest das Gerät
// selbst (Rust list_local_dirs) – sonst erschienen nach der Wahl keine „Ordner ohne Projekt“ (Bürotest 20.11.2026).

import { applyExternal, getState, mutate } from "../../store/store";
import { companySetup, oneDriveStorage } from "../../domain/workspace";
import { applyLocalTree, localPathOfStorage, storageFromLocalPath } from "../../domain/storage-pick";
import { projectDepth, type FolderNode } from "../../domain/project-depth";
import { projectBases } from "../../domain/project-bases";
import { chooseMainStorage } from "../../domain/onboarding-setup";
import { graphSync } from "../../graph/boot";
import { t } from "../../i18n";
import { nativeCommand } from "../../platform/session";
import { isNative } from "../../platform";
import { appLog, errorText } from "../../platform/applog";
import { pickFolder, syncRootsHere } from "../../platform/filesync";
import { resolveStorage } from "../../graph/pull";
import type { StorageLocation } from "../../domain/types";
import { runActivity, storageShort, type ActivityHandle } from "../../platform/activity";

let running: Promise<string | null> | null = null;

/**
 * Liest die Unterordner aller Projekt-Überordner auf Netzlaufwerk/lokal (Firmen-Hauptablage und persönliche,
 * domain/project-bases.ts); Fehlertext der Hauptablage oder null.
 */
export function refreshLocalCandidates(): Promise<string | null> {
  if (!isNative) return Promise.resolve(null);
  running ??= (async () => {
    let result: string | null = null;
    try {
      result = await refreshCompany();
      for (const b of projectBases(getState()).filter((x) => x.scope === "personal" && x.storage.kind === "network")) {
        try {
          const nodes = await runActivity({ key: `projects:${b.id}`, kind: "projects", scope: storageShort(b.storage), logArea: "projektordner", retry: () => void refreshLocalCandidates() }, (h) => readLocalTree(localPathOfStorage(b.storage), b.depth, h));
          let added = 0;
          applyExternal((d) => void (added = applyLocalTree(d, b.storage, nodes, b.depth, new Date(), b.id)));
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("info", "projektordner", `persönlicher Projekt-Überordner gelesen (Tiefe ${b.depth}): ${nodes.length} Ordner oben, ${added} neu`);
        } catch (error) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("warn", "projektordner", `persönlicher Projekt-Überordner nicht lesbar: ${errorText(error)}`);
        }
      }
      return result;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Firmen-Hauptablage auf Netzlaufwerk/lokal (bzw. Umstellung, wenn sie in einem Sync-Ordner liegt) */
async function refreshCompany(): Promise<string | null> {
  const base = companySetup(getState()).projectsStorage;
  if (base.kind !== "network") return null;
  const path = localPathOfStorage(base);
  try {
    // Liegt der Ordner in einem OneDrive-/SharePoint-Sync-Ordner (0.1.9 speicherte ihn als Netzlaufwerk): auf die
    // Cloud-Ablage umstellen – dann liest Microsoft 365 und alle im Team sehen dieselbe Hauptablage
    const roots = await syncRootsHere();
    const cloud = storageFromLocalPath(path, roots, oneDriveStorage(getState(), getState().me));
    if (cloud.kind !== "network") {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "hauptablage", `lokaler Ordner liegt in einem Sync-Ordner → ${cloud.kind}${cloud.path ? " mit Unterordner" : ""}`);
      mutate(t("onboarding.mainStorageChosen"), (d) => chooseMainStorage(d, cloud), { undoable: false });
      void graphSync()?.syncNow();
      return null;
    }
    // Projekte N Ebenen tiefer: Gruppenordner Ebene für Ebene lesen (domain/project-depth.ts)
    const depth = projectDepth(getState());
    // sichtbar, wenn das Netzlaufwerk länger braucht (Rückmeldung 23.11.2026, platform/activity.ts)
    const nodes = await runActivity({ key: "projects:main", kind: "projects", scope: storageShort(base), logArea: "hauptablage", retry: () => void refreshLocalCandidates() }, (h) => readLocalTree(path, depth, h));
    let added = 0;
    applyExternal((d) => void (added = applyLocalTree(d, base, nodes, depth)));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "hauptablage", `lokale Hauptablage gelesen (Tiefe ${depth}): ${nodes.length} Ordner oben, ${added} neu als Projekt übernommen`);
    return null;
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hauptablage", `lokale Hauptablage nicht lesbar: ${errorText(error)}`);
    return errorText(error);
  }
}

/**
 * Unterordner eines lokalen Ordners bis `levels` Ebenen tief (Gruppen) – je Ebene ein list_local_dirs. Fortschritt an
 * `job`: gelesene Ordner von allen bisher gefundenen (die Gesamtzahl wächst mit jeder gelesenen Ebene).
 */
export async function readLocalTree(path: string, levels: number, job?: Pick<ActivityHandle, "progress">): Promise<FolderNode[]> {
  const sep = path.includes("\\") ? "\\" : "/";
  let found = 0;
  let read = 0;
  const visit = async (dir: string, left: number): Promise<FolderNode[]> => {
    const dirs = await nativeCommand<{ name: string; mtimeMs: number; fileId?: string }[]>("list_local_dirs", { path: dir });
    const shown = dirs.filter((d) => !d.name.startsWith("."));
    if (left > 0) found += shown.length;
    job?.progress(read, found || undefined);
    return Promise.all(
      shown.map(async (d) => {
        // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
        const children = left > 0 ? await visit(`${dir.replace(/[\\/]+$/, "")}${sep}${d.name}`, left - 1).catch(() => []) : undefined;
        if (left > 0) job?.progress((read += 1), found);
        return { id: d.name, name: d.name, modifiedAt: d.mtimeMs ? new Date(d.mtimeMs).toISOString() : undefined, ...(d.fileId ? { fileId: d.fileId } : {}), ...(children ? { children } : {}) };
      }),
    );
  };
  return visit(path, Math.max(0, levels));
}

export type PickResult = { ok: true; storage: StorageLocation } | { ok: false; reason: string } | null;

/**
 * „Ordner im Explorer wählen“ (Unternehmenseinstellungen und Ersteinrichtung): liegt der Ordner in einem Sync-Ordner,
 * die Cloud-Ablage – aber erst nach Prüfung über Microsoft 365. Bei teilweise synchronisierten Bibliotheken zeigt die
 * Registry auf die Bibliothekswurzel, der Zwischenpfad fehlt → falscher Ort; dann nichts speichern, sondern den Link-Weg
 * nennen. null = abgebrochen.
 */
export async function pickMainStorageFolder(): Promise<PickResult> {
  const path = await pickFolder(t("storage.pickInExplorer"));
  if (!path) return null;
  const roots = await syncRootsHere();
  const loc = storageFromLocalPath(path, roots, oneDriveStorage(getState(), getState().me));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "hauptablage", `Ordner gewählt → ${loc.kind}${loc.path ? " mit Unterordner" : ""} (${roots.length} Sync-Ordner bekannt)`);
  if (loc.kind === "network") return { ok: true, storage: loc };
  const sync = graphSync();
  if (!sync?.status().account) return { ok: true, storage: loc };
  try {
    await resolveStorage(sync.transport, loc);
    return { ok: true, storage: loc };
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hauptablage", `Sync-Ordner zugeordnet, aber in Microsoft 365 nicht gefunden: ${errorText(error)}`);
    return { ok: false, reason: t("storage.syncMismatch") };
  }
}
