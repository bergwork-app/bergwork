// Anhang, der nur in To Do steht (dort angehängt, keine Datei der Ablage): Inhalt bei Bedarf laden und speichern wie
// jeden Download (Übertragungsliste, danach „Öffnen“). Fehler stehen in der Übertragungsliste und als Hinweis.

import type { Task, TaskAttachment } from "../../domain/types";
import { startTransfer } from "../../platform/transfers";
import { saveDownload } from "../../platform/filesync";
import { appLog, errorText } from "../../platform/applog";
import { toast } from "../../store/ui";
import { t as tr } from "../../i18n";
import "../../i18n/aufgaben-anhaenge";

export async function openTodoAttachment(task: Task, a: TaskAttachment) {
  const listId = task.graph?.extra?.todoListId;
  if (!listId || !task.graph || a.todo?.kind !== "file") return;
  const handle = startTransfer({ name: a.name, kind: "attachment", total: a.todo.size });
  try {
    const sync = (await import("../../graph/boot")).graphSync();
    if (!sync) throw new Error("offline"); // i18n-ignore (Protokoll)
    const { base64ToBytes } = await import("../../graph/http");
    const res = await sync.transport.request<string>({
      method: "GET",
      path: `/me/todo/lists/${listId}/tasks/${task.graph.id}/attachments/${a.todo.id}/$value`,
      responseType: "base64",
      onProgress: (loaded, total) => handle.progress(loaded, total ?? a.todo?.size),
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`); // i18n-ignore (Protokoll)
    await saveDownload(new Blob([base64ToBytes(res.body) as BlobPart], { type: a.todo.mime || "application/octet-stream" }), a.name, handle);
  } catch (error) {
    handle.fail(error);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "aufgaben", `To-Do-Anhang nicht ladbar: ${errorText(error)}`);
    toast(tr("taskAtt.openFailed", { name: a.name }));
  }
}

/**
 * Bild, das nur in To Do hängt (#300, z. B. am Handy angehängt): Inhalt für Vorschaubild und Vorschau einmal laden
 * (still in der Übertragungsliste) und auf dem Gerät behalten; Schlüssel im Gerätespeicher, null = nicht ladbar
 */
const todoKeys = new Map<string, Promise<string | null>>();
export function todoImageKey(task: Task, a: TaskAttachment): Promise<string | null> {
  const listId = task.graph?.extra?.todoListId;
  const att = a.todo;
  if (!listId || !task.graph || att?.kind !== "file") return Promise.resolve(null);
  const key = `todo-${att.id}`;
  const known = todoKeys.get(key);
  if (known) return known;
  const job = (async () => {
    const { getBlob, putBlob } = await import("../../domain/blobs");
    if (await getBlob(key).catch(() => undefined)) return key;
    const sync = (await import("../../graph/boot")).graphSync();
    if (!sync) return null;
    const handle = startTransfer({ name: a.name, kind: "attachment", total: att.size, quiet: true });
    try {
      const { base64ToBytes } = await import("../../graph/http");
      const res = await sync.transport.request<string>({ method: "GET", path: `/me/todo/lists/${listId}/tasks/${task.graph!.id}/attachments/${att.id}/$value`, responseType: "base64", onProgress: (loaded, total) => handle.progress(loaded, total ?? att.size) });
      if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`); // i18n-ignore (Protokoll)
      await putBlob(new Blob([base64ToBytes(res.body) as BlobPart], { type: att.mime || "application/octet-stream" }), key);
      handle.done();
      return key;
    } catch (error) {
      handle.fail(error);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "aufgaben", `To-Do-Bild nicht ladbar: ${errorText(error)}`);
      todoKeys.delete(key);
      return null;
    }
  })();
  todoKeys.set(key, job);
  return job;
}
