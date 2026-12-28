// Dateien aus einem Drop oder einer Dateiauswahl einsammeln (muss im Ereignis selbst laufen, darum klein und im
// Startpfad). Das eigentliche Anlegen (upload.ts samt Kodierungs-Kern domain/stored-content.ts) wird nachgeladen.

import { platform } from "../../platform";
import { appLog } from "../../platform/applog";

type WebView = { postMessageWithAdditionalObjects?: (message: unknown, objects: FileList) => void };
let dropSeq = 0;

/**
 * Im `drop`-Ereignis (synchron, #305): die gezogenen Einträge an WebView2 reichen, damit Rust ihre echten Pfade kennt
 * (src-tauri/src/dropweg.rs, features/files/pfad-import.ts). Liefert die Kennung oder null (kein WebView2).
 */
export function postDrop(dt: DataTransfer): { id: string; names: string[] } | null {
  const wv = (globalThis as unknown as { chrome?: { webview?: WebView } }).chrome?.webview;
  const n = dt.files?.length ?? 0;
  const ohne = !wv ? "kein-webview2" : !wv.postMessageWithAdditionalObjects ? "kein-postMessageWithAdditionalObjects" : !platform.files?.dropPaths ? "keine-pfad-befehle" : !n ? "keine-dateien" : "";
  if (ohne || !wv?.postMessageWithAdditionalObjects) {
    // Weg je Eintrag ins Protokoll (Leitstand 05:42); Linux/Web ohne WebView2 nur eine Zeile
    for (let i = 0; i < Math.max(1, n); i += 1) appLog("info", "drop", `eintrag ${i + 1}/${n} weg=seite grund=${ohne}`);
    return null;
  }
  dropSeq += 1;
  const id = `drop-${Date.now().toString(36)}-${dropSeq}`;
  // Namen in derselben Reihenfolge wie die Pfade aus Rust (je Eintrag: ohne echten Pfad liest die Seite)
  const names = Array.from(dt.files).map((f) => f.name);
  try {
    // Text, kein Objekt: bei einem Objekt endet wrys Handler mit Fehler und WebView2 ruft dropweg.rs nicht mehr auf
    // (Windows-Abnahme 04.12.). Als JSON-Zeichenkette, damit Tauris Antwort (kein Aufruf → `console.error`) die Kennung
    // nennt und applog.ts sie gezielt aus dem Protokoll lässt
    wv.postMessageWithAdditionalObjects(JSON.stringify(`bergwork-drop:${id}`), dt.files);
    // i18n-ignore (Protokoll)
    appLog("info", "drop", `${id}: ${n} Einträge an WebView2 gereicht`);
    return { id, names };
  } catch (e) {
    // i18n-ignore (Protokoll)
    appLog("warn", "drop", `postMessageWithAdditionalObjects: ${e instanceof Error ? e.name : "Fehler"}; ${n} Einträge weg=seite`);
    return null;
  }
}

export interface Incoming {
  /** relativer Pfad mit „/“, z. B. `Fotos/IMG_1.jpg` */
  path: string;
  file: File;
  /** Ließ sich nicht lesen (z. B. Pfad über 260 Zeichen unter Windows): wird beim Namen gemeldet, der Rest kommt an */
  error?: unknown;
}

export function fromFileList(list: FileList | File[]): Incoming[] {
  return Array.from(list).map((file) => ({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, file }));
}

/** Drop vom Betriebssystem inkl. Ordnern */
export async function fromDataTransfer(dt: DataTransfer): Promise<Incoming[]> {
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === "file");
  const entries = items.map((i) => (i as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[];
  if (!entries.length) return fromFileList(dt.files);
  const out: Incoming[] = [];
  // Ein unlesbarer Eintrag (Chromium: NotFoundError bei Pfaden über 260 Zeichen) verwarf bis #303 das ganze Ablegen still
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      try {
        const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
        out.push({ path: `${prefix}${file.name}`, file });
      } catch (error) {
        out.push({ path: `${prefix}${entry.name}`, file: new File([], entry.name), error });
      }
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const children: FileSystemEntry[] = [];
      try {
        for (;;) {
          const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch.length) break;
          children.push(...batch);
        }
      } catch (error) {
        out.push({ path: `${prefix}${entry.name}/`, file: new File([], ""), error });
        return;
      }
      if (!children.length) out.push({ path: `${prefix}${entry.name}/`, file: new File([], "") });
      for (const c of children) await walk(c, `${prefix}${entry.name}/`);
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}
