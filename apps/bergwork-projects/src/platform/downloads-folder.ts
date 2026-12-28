// Downloads-Ordner dieses Geräts (domain/downloads.ts): aus der Systemabfrage (Windows Known Folder
// FOLDERID_Downloads, Linux XDG `user-dirs.dirs`, macOS ~/Downloads – über `knownFolder`, Rust `dirs`), nicht fest
// verdrahtet. Verlegte Ordner kommen so mit ihrem echten Ort. Die Wurzel ist eine gewöhnliche Ablage-Wurzel unter
// „Meine Dateien“: Einlesen und Beobachten übernimmt der Dateiabgleich (platform/filesync → Rust watch.rs), hier gibt
// es keinen eigenen Wächter. Diese Datei ist die eine Stelle, die den Ort bestimmt (später austauschbar, z. B. gegen
// ein gemeinsames Ort-Register der Indizes).

import { platform } from "./index";
import { applyExternal, getState, mutate } from "../store/store";
import { downloadsCountMode, downloadsRoot } from "../domain/downloads";
import { setDownloadsFolder } from "../domain/downloads-edit";
import { t } from "../i18n";
import "../i18n/downloads";

/** Erkannter Ort laut System (null: Web, mobil oder nicht ermittelbar) */
export async function systemDownloadsPath(): Promise<string | null> {
  const api = platform.files;
  if (!api?.knownFolder || platform.caps.mobile) return null;
  // still: null = nicht erkannt; detectDownloadsFolder meldet es
  return (await api.knownFolder("downloads").catch(() => null)) || null;
}

const samePath = (a: string | undefined, b: string) => !!a && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/**
 * Beim Start (Desktop): Downloads-Wurzel anlegen, falls sie fehlt und das Zählen nicht aus ist; ist sie aus dem
 * System erkannt und hat das System den Ordner inzwischen verlegt, zieht sie mit. Selbst gewählte Orte bleiben.
 */
export async function detectDownloadsFolder(): Promise<void> {
  const s = getState();
  if (downloadsCountMode(s) === "off") return;
  const root = downloadsRoot(s);
  const deviceId = platform.info.deviceId;
  const here = root?.localPaths?.[deviceId];
  if (here && !root?.extra?.auto) return;
  const api = platform.files;
  let path: string | null = null;
  let error: unknown = null;
  if (api?.knownFolder && !platform.caps.mobile) path = (await api.knownFolder("downloads").catch((e: unknown) => ((error = e), null))) || null;
  // nicht erkannt und noch kein Ort: früher nur Konsole, „Downloads“ zählte still nichts – jetzt Hinweis mit „Ordner wählen“
  if (!path && !here && (error || api?.knownFolder)) {
    void import("./hinweis-melden").then((m) => m.meldeDownloads(error, detectDownloadsFolder, chooseDownloadsFolder));
    return;
  }
  if (!path || samePath(here, path)) return;
  void import("./hinweise").then((m) => m.behoben("downloads"));
  applyExternal((d) => void setDownloadsFolder(d, { path, deviceId, label: t("files.downloads"), auto: true }));
}

/** Einstellungen „ändern“: Ordner selbst wählen */
export async function chooseDownloadsFolder(): Promise<boolean> {
  const api = platform.files;
  if (!api) return false;
  const current = downloadsRoot(getState())?.localPaths?.[platform.info.deviceId];
  // still: Ordnerwahl abgebrochen
  const path = await api.pickFolder(t("downloads.pickTitle"), current).catch(() => null);
  if (!path) return false;
  mutate(t("downloads.folderChanged"), (d) => void setDownloadsFolder(d, { path, deviceId: platform.info.deviceId, label: t("files.downloads"), auto: false }));
  return true;
}

/** Einstellungen „Systemordner verwenden“: zurück zur Erkennung */
export async function useSystemDownloadsFolder(): Promise<boolean> {
  const path = await systemDownloadsPath();
  if (!path) return false;
  mutate(t("downloads.folderChanged"), (d) => void setDownloadsFolder(d, { path, deviceId: platform.info.deviceId, label: t("files.downloads"), auto: true }));
  return true;
}
