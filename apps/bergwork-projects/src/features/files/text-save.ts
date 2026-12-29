// Speichern aus dem Texteditor (Vorschau/Vollansicht): bewusst bearbeitet → in der ursprünglichen Kodierung, mit BOM
// und Zeilenenden zurück. UTF-8 ohne BOM bleibt Text im Zustand (synchron, kein Nachladen); alles andere wird über
// domain/text-encoding.ts kodiert und als Blob gespeichert (Modul liegt mit der Dateien-Ansicht im nachgeladenen Teil).

import { recordVersion } from "../../domain/files-share";
import type { FileContent, ID } from "../../domain/types";
import { nodeById, saveEdited } from "../../domain/files";
import { storedBytes, type TextFormat } from "../../domain/stored-content";
import { editedBytes, withLineEnds } from "../../domain/text-encoding";
import { getState, mutate } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";

export async function saveEditedText(id: ID, draft: string, format: TextFormat, etag?: string): Promise<boolean> {
  let content: FileContent;
  let size: number;
  if (format.encoding === "utf-8" && !format.bom) {
    const text = withLineEnds(draft, format.crlf);
    content = { type: "text", text };
    size = new TextEncoder().encode(text).length;
  } else {
    const bytes = editedBytes(draft, format);
    content = await storedBytes(bytes, false, nodeById(getState(), id)?.mime ?? "");
    size = bytes.length;
  }
  let conflict = "";
  mutate(t("common.fileSaved"), (d) => {
    const node = nodeById(d, id);
    if (etag && node?.graph && node.graph.etag !== etag) {
      // Kein Upload auf Grundlage der fremden Fassung. Der eigene Text bleibt wiederherstellbar.
      const at = new Date().toISOString();
      recordVersion(node, { content, size, modifiedBy: d.me, modifiedAt: at });
      conflict = t("sync.wasChangedInOnedriveSharepoint", { name: node.name });
      node.graph.conflict = { at, text: conflict };
      return;
    }
    saveEdited(d, id, content, size);
  });
  if (conflict) toast(t("sync.conflict", { text: conflict }));
  return !conflict;
}
