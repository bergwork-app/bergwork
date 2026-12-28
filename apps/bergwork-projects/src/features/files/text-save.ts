// Speichern aus dem Texteditor (Vorschau/Vollansicht): bewusst bearbeitet → in der ursprünglichen Kodierung, mit BOM
// und Zeilenenden zurück. UTF-8 ohne BOM bleibt Text im Zustand (synchron, kein Nachladen); alles andere wird über
// domain/text-encoding.ts kodiert und als Blob gespeichert (Modul liegt mit der Dateien-Ansicht im nachgeladenen Teil).

import type { ID } from "../../domain/types";
import { nodeById, saveEdited } from "../../domain/files";
import { storedBytes, type TextFormat } from "../../domain/stored-content";
import { editedBytes, withLineEnds } from "../../domain/text-encoding";
import { getState, mutate } from "../../store/store";
import { t } from "../../i18n";

export function saveEditedText(id: ID, draft: string, format: TextFormat): Promise<void> {
  if (format.encoding === "utf-8" && !format.bom) {
    const text = withLineEnds(draft, format.crlf);
    mutate(t("common.fileSaved"), (d) => saveEdited(d, id, { type: "text", text }, new TextEncoder().encode(text).length));
    return Promise.resolve();
  }
  return (async () => {
    const bytes = editedBytes(draft, format);
    const content = await storedBytes(bytes, false, nodeById(getState(), id)?.mime ?? "");
    mutate(t("common.fileSaved"), (d) => saveEdited(d, id, content, bytes.length));
  })();
}
