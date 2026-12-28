// „Öffnen mit“ wie im Windows-Explorer und das Symbol des zugeordneten Programms je Dateiendung.
// Die Daten kommen aus Windows (src-tauri/src/openwith.rs) und werden hier je Endung zwischengespeichert; außerhalb
// von Windows (Linux, Web-Vorschau, Handy) fehlen die Plattform-Befehle und alles bleibt wie bisher.

import type { ReactNode } from "react";
import type { FileNode } from "../../domain/types";
import type { OpenWithApp } from "../../platform/types";
import { filesync, localPathOf, opensLocally } from "../../platform/filesync-here";
import { toast } from "../../store/ui";
import type { MenuEntry } from "../../ui/menu";
import { api, changed, clearTypes, extOf, resetTypes, typeInfoOf } from "./fileTypes";

export { extOf, typeInfoOf, useTypeInfo } from "./fileTypes";
import { AppWindow, CloudDownload, CloudOff, Printer } from "../../ui/icons";
import { t as tr } from "../../i18n";
import { userError } from "../../ui/errors";

/** Endung → Programme; `null` = wird geladen */
const apps = new Map<string, OpenWithApp[] | null>();

/** Programme für „Öffnen mit ›“ der Datei (undefined = lädt bzw. nicht verfügbar) */
export function appsFor(node: FileNode): OpenWithApp[] | undefined {
  const list = api()?.openWithList;
  const path = localPathOf(node);
  const ext = extOf(node.name);
  if (!list || !path || !ext) return undefined;
  const known = apps.get(ext);
  if (known !== undefined) return known ?? undefined;
  apps.set(ext, null);
  // gemerkte Liste sofort zeigen (Platte), frische Liste von Windows ersetzt sie
  void import("../../platform/diskcache").then(({ cacheGet }) =>
    cacheGet<string>("openwith", ext).then((hit) => {
      if (hit && apps.get(ext) === null) {
        apps.set(ext, JSON.parse(hit) as OpenWithApp[]);
        changed();
      }
    }),
  );
  list(path)
    .then((found) => {
      apps.set(ext, found);
      void import("../../platform/diskcache").then(({ cachePut }) => cachePut("openwith", ext, JSON.stringify(found)));
    })
    .catch(() => apps.set(ext, []))
    .finally(changed);
  return undefined;
}

/** Nach dem Windows-Dialog kann „Immer diese App verwenden“ das Standardprogramm geändert haben */
export function forgetTypes() {
  clearTypes();
  apps.clear();
  changed();
}

/** OneDrive-Sync-Ordner dieses Geräts (klein geschrieben, ohne Trenner am Ende); `null` = noch nicht gelesen */
let oneDrive: string[] | null = null;
let oneDriveLoading = false;
const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

function inOneDrive(path: string): boolean {
  if (oneDrive === null) {
    const read = api()?.syncRoots;
    if (read && !oneDriveLoading) {
      oneDriveLoading = true;
      read()
        .then((roots) => (oneDrive = roots.map((r) => norm(r.path))))
        .catch(() => (oneDrive = []))
        .finally(changed);
    }
    return false;
  }
  const p = norm(path);
  return oneDrive.some((root) => p === root || p.startsWith(`${root}\\`) || p.startsWith(`${root}/`));
}

/** Nur für Tests */
export function resetOpenWith() {
  oneDrive = null;
  oneDriveLoading = false;
  apps.clear();
  resetTypes();
}

// ---------------------------------------------------------------- Aktionen

/** Datei „nur online“ (OneDrive): Windows lädt sie beim Öffnen – Fortschritt an der Datei und in der Übertragungsliste */
export function announceDownload(node: FileNode) {
  if (node.cloud === "online") void filesync().then((m) => m.trackCloudOpen(node));
}

async function withPath(node: FileNode, run: (path: string) => Promise<unknown>): Promise<void> {
  const path = localPathOf(node);
  if (!path) return;
  await (await filesync()).settled();
  try {
    await run(path);
  } catch (e) {
    toast(userError(e, "open"));
  }
}

/** Mit einem bestimmten Programm öffnen */
export function openWithApp(node: FileNode, app: OpenWithApp): Promise<void> {
  announceDownload(node);
  return withPath(node, (path) => api()!.openWith!(path, app.id));
}

/** Windows-Dialog „Öffnen mit“ (mit „Immer diese App verwenden“) */
export function chooseApp(node: FileNode): Promise<void> {
  return withPath(node, async (path) => {
    const done = await api()!.openWithDialog!(path);
    if (done) {
      announceDownload(node);
      forgetTypes();
    }
  });
}

export function printFile(node: FileNode): Promise<void> {
  announceDownload(node);
  return withPath(node, (path) => api()!.print!(path));
}

export function systemProperties(node: FileNode): Promise<void> {
  return withPath(node, (path) => api()!.systemProperties!(path));
}

/** Gibt es „Öffnen mit“ für diese Datei? (Windows, echte Datei in einer Ablage mit lokalem Ordner) */
export function canOpenWith(node: FileNode): boolean {
  return node.kind === "file" && !node.trashedAt && !!api()?.openWithDialog && opensLocally(node.rootId);
}

// ---------------------------------------------------------------- Oberfläche

/** Programm-Symbol (PNG aus Windows) in Menügröße */
export function AppIcon({ src, size = 16 }: { src: string; size?: number }) {
  return <img className="fx-app-icon" src={src} width={size} height={size} alt="" draggable={false} />;
}

/** Symbol für „Öffnen“: das Standardprogramm, sonst das bisherige */
export function openIcon(node: FileNode, fallback: ReactNode): ReactNode {
  const info = canOpenWith(node) ? typeInfoOf(node.name) : undefined;
  return info?.appIcon ? <AppIcon src={info.appIcon} /> : fallback;
}

/** Untermenü „Öffnen mit ›“ wie im Explorer: empfohlene Programme mit Symbol, dann „Andere App auswählen …“ */
export function openWithEntry(node: FileNode): MenuEntry {
  if (!canOpenWith(node)) return null;
  const list = api()?.openWithList ? appsFor(node) : [];
  const items: MenuEntry[] = list === undefined
    ? [{ label: tr("openWith.loading"), disabled: true }]
    : list.map((app) => ({
        label: app.name,
        icon: app.icon ? <AppIcon src={app.icon} /> : <AppWindow size={16} />,
        hint: app.default ? tr("openWith.default") : undefined,
        onSelect: () => void openWithApp(node, app),
      }));
  return {
    label: tr("openWith.menu"),
    icon: <AppWindow size={16} />,
    items: [...items, items.length > 0 && "divider", { label: tr("openWith.choose"), icon: <AppWindow size={16} />, opens: true, onSelect: () => void chooseApp(node) }],
  };
}

/** „Drucken“, wenn das Programm der Endung es anbietet (wie im Explorer) */
export function printEntry(node: FileNode): MenuEntry {
  if (!canOpenWith(node) || !api()?.print || !typeInfoOf(node.name)?.canPrint) return null;
  return { label: tr("openWith.print"), icon: <Printer size={16} />, onSelect: () => void printFile(node) };
}

/** OneDrive wie im Explorer: „Immer auf diesem Gerät behalten“ (Haken) und „Speicherplatz freigeben“ */
export function offlineEntries(node: FileNode): MenuEntry[] {
  const set = api()?.setOffline;
  const path = localPathOf(node);
  if (!set || !path || node.trashedAt || !opensLocally(node.rootId) || !inOneDrive(path)) return [];
  const run = (keep: boolean) =>
    void withPath(node, async (p) => {
      await set(p, keep);
      toast(tr(keep ? "openWith.keptOffline" : "openWith.freedUp", { name: node.name }));
    });
  const pinned = node.cloud === "pinned";
  return [
    { label: tr("openWith.keepOnDevice"), icon: <CloudDownload size={16} />, checked: pinned, onSelect: () => run(!pinned) },
    { label: tr("openWith.freeUpSpace"), icon: <CloudOff size={16} />, disabled: node.kind === "file" && node.cloud === "online", onSelect: () => run(false) },
  ];
}
