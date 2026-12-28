// Leichte gemeinsame OS-Übergabe für Datei- und Mailquellen; lädt keine Dateisynchronisierung im Mail-Startpfad.
import { platform } from "../../platform";

export const nativeDragOut = () => platform.kind === "tauri" && platform.info.platform === "win32" && !!platform.files?.dragOut;

/** Vorbereitete Originaldateien an die bestehende OS-Bridge; App-Payload erst nach dem Drop aufräumen. */
export async function startPreparedDragOut(prepare: () => Promise<string[]>, done: () => void): Promise<"copy" | "none"> {
  try {
    const paths = await prepare();
    if (!paths.length || !platform.files?.dragOut) throw new Error("drag-files-unavailable");
    return await platform.files.dragOut(paths);
  } finally {
    setTimeout(done, 0);
  }
}
