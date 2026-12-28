// Dateien aus berg:work hinausziehen – in den Explorer, auf den Desktop, in eine Outlook-Mail, auf einen USB-Stick
// (Rückmeldung 23.11.2026 im Büro: ausgewählte Dateien lassen sich nicht aus der App hinausziehen).
//
// Windows: Das Ziehen der Webview kennt keine Dateien. Beim Start des Ziehens übernimmt darum das Betriebssystem
// (src-tauri/src/dragout.rs) mit allen Dateien der Auswahl; innerhalb der App kommt dasselbe Ziehen als „Dateien“ an
// und wird an `outgoing` wieder als Verschieben/Kopieren der Knoten erkannt. Dateien ohne Datei auf der Platte (Inhalt
// nur in der App) werden vorher als Zwischendatei abgelegt, ebenso Dateien, die am errechneten Ort noch fehlen (Inhalt
// aus Microsoft 365, #379); OneDrive-Platzhalter holt der Explorer beim Ablegen.
// Linux: Ziehen der Webview mit `text/uri-list` (Dateimanager verstehen das), innen unverändert.

import type { FileNode, ID } from "../../domain/types";
import { platform } from "../../platform";
import { localPathOf } from "../../platform/filesync";
import { appLog } from "../../platform/applog";
import { getState } from "../../store/store";
import { rootById } from "../../domain/files";
import { fileWebUrl } from "../../domain/m365";
import { nativeDragOut, startPreparedDragOut } from "./drag-bridge";
export { nativeDragOut, startPreparedDragOut };

let outgoing: ID[] | null = null;

/** Knoten des laufenden Hinausziehens (innerhalb der App abgelegt = Verschieben/Kopieren dieser Knoten) */
export const draggingOut = (): ID[] | null => outgoing;


/** Datei nicht am errechneten Ort (online zuerst angelegt bzw. über Microsoft 365 hochgeladen, der OneDrive-Client
 * hat sie noch nicht geholt; Rückmeldung 21.12.2026: „Hinausziehen hat nicht geklappt – unerwarteter Fehler“, Windows bekam
 * keinen einzigen Pfad). OneDrive-Platzhalter („nur online“) sind da: die holt der Explorer beim Ablegen selbst. */
async function missingOnDisk(path: string): Promise<boolean> {
  const presence = platform.files?.presence;
  if (!presence) return false;
  return presence(path).then(
    () => false,
    (e: unknown) => /os error [23]\b|no such file/i.test(String(e)),
  );
}

/** Inhalt einer Datei ohne Datei auf der Platte: aus der App (Text, erzeugt, noch nicht abgelegt), sonst aus Microsoft 365 */
async function contentOf(node: FileNode): Promise<Uint8Array | null> {
  const c = node.content;
  // `local:` = Datei im Ordner – die fehlt hier gerade
  if (c && !(c.type === "blob" && c.key.startsWith("local:"))) {
    const { fileBlob } = await import("./download");
    const blob = await fileBlob(node).then((r) => r.blob, () => null);
    if (blob && (blob.size > 0 || !node.size)) return new Uint8Array(await blob.arrayBuffer());
  }
  const s = getState();
  const root = rootById(s, node.rootId);
  let webUrl: string | null = node.graph?.webUrl ?? null;
  if (!webUrl && root) {
    try {
      webUrl = fileWebUrl(s, root, node);
    } catch {
      webUrl = null;
    }
  }
  if (!webUrl) return null;
  const { graphContent } = await import("../preview/graph");
  return graphContent(webUrl);
}

/** Nichts der Auswahl ließ sich übergeben (fehlt auf dem PC und nicht ladbar) */
const NOT_LOADED = "not-loaded";

/**
 * Pfade der Auswahl fürs Betriebssystem. Fehlt eine Datei am errechneten Ort, kommt ihr Inhalt als Zwischendatei mit –
 * nur für die fehlenden. `withoutPath`: Dateien ohne lokalen Ort ebenso (Hinausziehen), sonst übergangen (Zwischenablage).
 */
async function preparePaths(nodes: FileNode[], what: "drag" | "copy", withoutPath: boolean): Promise<string[]> {
  let missing = 0;
  let loaded = 0;
  const temp = platform.files?.preview?.tempFile;
  const viaTemp = async (node: FileNode): Promise<string | null> => {
    if (node.kind !== "file" || !temp) return null;
    const bytes = await contentOf(node).catch(() => null);
    if (!bytes) return null;
    return temp(node.name, bytes).catch(() => null);
  };
  const found = await Promise.all(
    nodes.map(async (node): Promise<string | null> => {
      // abgelegter Mailanhang, dessen Inhalt noch lädt: liegt nicht im Ordner, kein Pfad ins Leere
      if (node.kind === "file" && node.sourceMailId && !node.content) return null;
      const local = localPathOf(node);
      if (!local) return withoutPath ? viaTemp(node) : null;
      if (!(await missingOnDisk(local))) return local;
      missing++;
      const path = await viaTemp(node);
      if (path) loaded++;
      return path;
    }),
  );
  const paths = found.filter((p): p is string => !!p);
  if (missing) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(loaded < missing ? "warn" : "info", "hinausziehen", `${what}: ${nodes.length} Einträge, ${missing} lokal nicht da, ${loaded} aus der App bzw. Microsoft 365 geladen, ${missing - loaded} nicht geladen`);
  }
  if (!paths.length && nodes.length) throw new Error(missing ? NOT_LOADED : "drag-files-unavailable");
  return paths;
}

/** Windows: Ziehen der Auswahl an das Betriebssystem übergeben; `done` nach dem Loslassen bzw. Abbrechen */
export async function startDragOut(nodes: FileNode[], done: () => void): Promise<void> {
  outgoing = nodes.map((n) => n.id);
  try {
    await startPreparedDragOut(() => preparePaths(nodes, "drag", true), () => {
      outgoing = null;
      done();
    });
  } catch (error) {
    console.warn("Hinausziehen", error); // i18n-ignore (Protokoll)
    void import("../../platform/hinweis-melden").then((m) => m.meldeHinausziehen(error));
  }
}

/** Linux/macOS (Ziehen der Webview): Dateipfade als `text/uri-list` mitgeben */
export function addUriList(dt: DataTransfer, nodes: FileNode[]) {
  setUriList(dt, nodes.map((n) => localPathOf(n)).filter((p): p is string => !!p));
}

const setUriList = (dt: DataTransfer, paths: string[]) => {
  const uris = paths.map((p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`);
  if (uris.length) dt.setData("text/uri-list", uris.join("\r\n"));
};

/**
 * Fertige Downloads (Übertragungsliste oben rechts, #188 „will se raustiehen“): Datei liegt schon auf der Platte –
 * wie im Browser aus der Downloadliste in Explorer, Outlook oder ein Projekt ziehen. Windows übergibt an das
 * Betriebssystem (Ablegen in der App kommt dort als „Dateien“ an = Hochladen), sonst `text/uri-list`.
 */
export function dragPathsOut(e: { preventDefault(): void; dataTransfer: DataTransfer }, paths: string[], names: string[] = []): void {
  if (!paths.length) return;
  if (nativeDragOut()) {
    e.preventDefault();
    void platform.files!.dragOut!(paths).catch((error: unknown) => {
      console.warn("Hinausziehen", error); // i18n-ignore (Protokoll)
      void import("../../platform/hinweis-melden").then((m) => m.meldeHinausziehen(error));
    });
    return;
  }
  setUriList(e.dataTransfer, paths);
  if (names.length) e.dataTransfer.setData("text/plain", names.join("\n"));
  e.dataTransfer.effectAllowed = "copy";
}

/** Wirkung, die die Quelle erlaubt: das eigene Hinausziehen bietet nur Kopieren an (Explorer verschöbe sonst) – innen
 * zeigt der Zeiger dann „Kopieren“, verschoben wird trotzdem nach den Tasten (FilesView `dropIds`) */
export function allowed(dt: DataTransfer, want: "copy" | "move"): "copy" | "move" {
  const a = (dt.effectAllowed || "all").toLowerCase();
  return want === "move" && !/move|all|uninitialized/.test(a) ? "copy" : want;
}

/**
 * Strg C/Strg X im Dateien-Reiter (Windows-App): die Dateien zusätzlich in die Zwischenablage des Betriebssystems,
 * damit Strg V im Explorer, auf dem Desktop oder in Outlook sie einfügt. Wie beim Hinausziehen immer als Kopie: der
 * Explorer verschiebt nie eine Datei aus der Ablage. Nur Dateien mit Ort auf der Platte (keine Zwischendateien bei
 * jedem Kopieren); fehlt eine dort noch (online zuerst, OneDrive hat sie noch nicht geholt), kommt sie wie beim
 * Hinausziehen als Zwischendatei. Läuft nach `textWritten`, sonst überschriebe der Text der App die Dateiliste.
 */
export async function copyFilesOut(nodes: FileNode[], textWritten: Promise<void>): Promise<boolean> {
  const copy = platform.files?.copyToClipboard;
  if (!copy || platform.info.platform !== "win32") return false;
  const withPath = nodes.filter((n) => !!localPathOf(n));
  if (!withPath.length) return false;
  try {
    const [paths] = await Promise.all([preparePaths(withPath, "copy", false), textWritten.catch(() => undefined)]);
    await copy(paths);
    ownSequence = (await platform.files?.clipboardSequence?.().catch(() => null)) ?? null;
    return true;
  } catch (error) {
    console.warn("Zwischenablage", error); // i18n-ignore (Protokoll)
    return false;
  }
}

/** Zwischenablage-Nummer nach dem eigenen Kopieren (Windows) */
let ownSequence: number | null = null;

/**
 * Zurück im Fenster (z. B. aus dem Explorer): hat dort jemand kopiert, gilt der Dateien-Inhalt der App nicht mehr –
 * Strg V fügt dann ein, was im Explorer kopiert wurde, nicht das alte Kopierte aus der App.
 */
export function onForeignCopy(listener: () => void): () => void {
  const seq = platform.files?.clipboardSequence;
  if (!seq) return () => undefined;
  const check = () => {
    if (ownSequence === null) return;
    void seq().then((n) => {
      if (ownSequence !== null && n !== ownSequence) {
        ownSequence = null;
        listener();
      }
    }, () => undefined);
  };
  window.addEventListener("focus", check);
  return () => window.removeEventListener("focus", check);
}
