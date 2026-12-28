// Bild in die Notiz einer Aufgabe einfügen (Strg+V) oder auf die Aufgabe ziehen (#300): Bytes in den Gerätespeicher
// (Schlüssel aus der Prüfsumme), dann im Zustand als Datei im Projektordner bzw. als To-Do-Anhang (domain/task-images.ts).
// Hochladen und Verweis laufen über die Warteschlange wie jeder andere Schreibvorgang (offline: später).

import type { ID } from "../../domain/types";
import { putBlob } from "../../domain/blobs";
import { imageMime, isImageName, ownImageKey, placeTaskImage, type PlacedImage } from "../../domain/task-images";
import { appLog, kurz } from "../../platform/applog";
import { mutate } from "../../store/store";
import { toast } from "../../store/ui";
import { t as tr } from "../../i18n";
import "../../i18n/aufgaben-bilder";

/** Bilder einer Zwischenablage bzw. eines Ziehens (Dateien mit Bildtyp oder Bild-Endung) */
export function imageFiles(list: FileList | File[] | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => f.size > 0 && (f.type.startsWith("image/") || isImageName(f.name)));
}

/**
 * Einfügen in die Aufgabe? Nur, wenn die Zwischenablage Bilder und keinen Text trägt: Word und Excel legen zur Auswahl
 * auch ein Bild dazu – dort ist der Text gemeint
 */
export function pastedImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.getData("text/plain").trim()) return [];
  return imageFiles(data.files);
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Bilder an die Aufgabe; liefert, was mit jedem geschah (Datei, To-Do-Anhang, schon da, ging nicht) */
export async function addTaskImages(taskId: ID, files: File[], how: "paste" | "drop"): Promise<PlacedImage[]> {
  const out: PlacedImage[] = [];
  for (const file of files) {
    const bytes = await file.arrayBuffer();
    const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
    const mime = file.type || imageMime(file.name || "image.png");
    const key = await putBlob(new Blob([bytes], { type: mime }), ownImageKey(sha));
    let placed: PlacedImage = { kind: "none" };
    mutate(tr("taskImg.added"), (d) => void (placed = placeTaskImage(d, taskId, { name: file.name, mime, size: bytes.byteLength, sha, content: { type: "blob", key } }, how, tr("taskImg.fallbackName"))));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "aufgaben", `Bild an Aufgabe ${kurz(taskId)} (${how === "paste" ? "eingefügt" : "gezogen"}, ${Math.round(bytes.byteLength / 1024)} kB): ${placed.kind}`);
    out.push(placed);
  }
  if (out.length && out.every((p) => p.kind === "dup")) toast(tr("dnd.alreadyAttached"));
  else if (out.some((p) => p.kind === "none")) toast(tr("dnd.projectHasNoStorage"));
  return out;
}
