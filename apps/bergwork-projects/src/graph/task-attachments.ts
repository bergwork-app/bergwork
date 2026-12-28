// Anhänge einer Aufgabe in Planner bzw. To Do – so, wie die beiden es selbst tun (Auftrag #132, 23.11.2026):
// - Planner: Verweise in den Aufgabendetails (`references`), Schlüssel = die Adresse der Datei, kodiert wie Planner es
//   verlangt (`%`, `.`, `:`, `@`, `#` als %xx). Dateien liegen in der Ablage (Projektordner in der Gruppen-Ablage),
//   verlinkt wird ihre webUrl – Kollegen öffnen sie in berg:work, Planner und Teams.
// - To Do: Dateien als `taskFileAttachment` (unter 3 MB direkt, bis 25 MB über eine Upload-Sitzung), Links und
//   größere Dateien als `linkedResources` (Verweis auf die Datei in OneDrive).
// Microsoft 365 ist die Quelle: was dort steht, zeigt berg:work; mit der Mail angeheftete Konversationen kennt Planner
// nicht, die stehen weiter nur in projekt.json. Ältere Anhänge, die nur in projekt.json stehen (vor 0.1.21 oder von
// einer älteren App), werden nachgetragen.

import type { FileNode, ID, State, Task, TaskAttachment } from "../domain/types";
import type { GraphOp } from "./ops";

/** Planner: höchstens so viele Verweise je Aufgabe (Planner-Grenze „MaximumReferencesOnTask“) */
export const PLANNER_MAX_REFS = 10;
/** To Do: direkt (ein POST mit contentBytes) nur unter 3 MB, sonst Upload-Sitzung */
export const TODO_DIRECT_MAX = 3 * 1024 * 1024;
/** To Do: größte Datei als Anhang; größere gehen als Link auf die Datei in OneDrive */
export const TODO_FILE_MAX = 25 * 1024 * 1024;
/** Name der App an Links in To Do (`linkedResource.applicationName`) */
export const TODO_APP_NAME = "berg:work";

/** Planner-Schlüssel einer Adresse: `%` zuerst, dann `.`, `:`, `@`, `#` (Microsoft: plannerExternalReferences) */
export function refKey(url: string): string {
  return url.replace(/%/g, "%25").replace(/\./g, "%2E").replace(/:/g, "%3A").replace(/@/g, "%40").replace(/#/g, "%23");
}

/** Adresse aus einem Planner-Schlüssel (Planner liefert sie kodiert zurück) */
export function refUrl(key: string): string {
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

/** Planner-Dateityp (`plannerExternalReference.type`) nach der Endung */
export function refType(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (/^docx?m?$|^dotx?$|^rtf$/.test(ext)) return "Word";
  if (/^xls[xmb]?$|^csv$/.test(ext)) return "Excel";
  if (/^pptx?m?$|^ppsx?$/.test(ext)) return "PowerPoint";
  if (ext === "one") return "OneNote";
  if (ext === "mpp") return "Project";
  if (/^vsd[xm]?$/.test(ext)) return "Visio";
  if (ext === "pdf") return "Pdf";
  return "Other";
}

/** Gehört nach Planner/To Do (Datei oder Link); angeheftete Mails bleiben in berg:work */
export const syncable = (a: TaskAttachment) => !a.conversationId && !!(a.fileId || a.url || a.todo || a.todoSource || a.blob);

/** Noch zu übertragen: steht nicht in Microsoft 365, kein offener Fehler (der wartet auf „Erneut versuchen“) */
export const unpushed = (a: TaskAttachment) => syncable(a) && !a.inM365 && (!a.error || !!a.error.wait);

/** Aufgabe liegt in Planner bzw. To Do */
export const tasksHome = (t: Task): "planner" | "todo" | null => (t.graph?.extra?.todoListId ? "todo" : t.graph?.extra?.planId ? "planner" : null);

/** Was in projekt.json steht: ohne die Gerätefelder (Mischbetrieb: ältere Apps lesen genau diese Felder) */
export function docAttachments(list: TaskAttachment[] | undefined): TaskAttachment[] | undefined {
  if (!list?.length) return undefined;
  const out = list
    .filter((a) => a.fileId || a.url || a.conversationId)
    .map((a) => ({ id: a.id, name: a.name, ...(a.fileId ? { fileId: a.fileId } : {}), ...(a.url ? { url: a.url } : {}), ...(a.conversationId ? { conversationId: a.conversationId } : {}), ...(a.messageId ? { messageId: a.messageId } : {}) }));
  return out.length ? out : undefined;
}

/** Vergleichsform für den Abgleich: welche Anhänge, und welche warten auf „Erneut versuchen“ */
export const attachmentSig = (list: TaskAttachment[] | undefined) => (list ?? []).map((a) => `${a.id}${a.error ? "!" : ""}`).join("|");

/**
 * Was beim Entfernen in Microsoft 365 weg muss (`data` der Operation, je Anhang ein eigener Schlüssel – zusammengefasste
 * Operationen behalten so alle Entfernungen)
 */
export function removedData(before: TaskAttachment[] | undefined, after: TaskAttachment[] | undefined): Record<string, unknown> {
  const now = new Set((after ?? []).map((a) => a.id));
  const out: Record<string, unknown> = {};
  for (const a of before ?? []) {
    if (now.has(a.id) || !a.inM365) continue;
    if (a.todo) out[`rm:${a.id}`] = { todo: a.todo };
    else if (a.ref) out[`rm:${a.id}`] = { ref: a.ref };
  }
  return out;
}

/** Ein Anhang, wie Planner bzw. To Do ihn liefern */
export interface RemoteAttachment {
  name: string;
  /** Planner: Adresse des Verweises; To Do: Adresse eines Links */
  url?: string;
  /** To Do: Anhang bzw. Link */
  todo?: TaskAttachment["todo"];
}

/** Planner-Details → Anhänge (`null` = gelöschter Schlüssel) */
export function plannerRemote(references: Record<string, { alias?: string | null } | null> | undefined): RemoteAttachment[] {
  return Object.entries(references ?? {})
    .filter(([, v]) => !!v)
    .map(([key, v]) => {
      const url = refUrl(key);
      return { url, name: v?.alias?.trim() || nameFromUrl(url) };
    });
}

export function nameFromUrl(url: string): string {
  const last = url.split("?")[0]!.replace(/\/+$/, "").split("/").pop() ?? url;
  try {
    return decodeURIComponent(last) || url;
  } catch {
    return last || url;
  }
}

/** Datei der Ablage zu einer Adresse (Verweis aus Planner, den berg:work oder jemand anders angelegt hat) */
function fileByUrl(files: FileNode[], url: string): FileNode | undefined {
  const norm = (u: string) => {
    try {
      return decodeURI(u).replace(/\/+$/, "").toLowerCase();
    } catch {
      return u.replace(/\/+$/, "").toLowerCase();
    }
  };
  const want = norm(url);
  return files.find((f) => f.kind === "file" && !f.trashedAt && f.graph?.webUrl && norm(f.graph.webUrl) === want);
}

/** Stabile ID eines Anhangs, den nur Microsoft 365 kennt (alle Geräte gleich, kein Flackern zwischen Abgleichen) */
export function remoteId(r: RemoteAttachment): ID {
  const key = r.todo ? `${r.todo.kind}:${r.todo.id}` : `u:${r.url ?? r.name}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return `ta-m-${h.toString(36)}`;
}

/** Präfix der IDs von Anhängen, die Planner bzw. To Do bestätigt hat (aus der Adresse bzw. To-Do-ID, überall gleich) */
export const CONFIRMED_PREFIX = "ta-m-";
export const isConfirmed = (id: ID) => id.startsWith(CONFIRMED_PREFIX);

/** ID nach der Bestätigung durch Planner/To Do (dieselbe, die jedes Gerät beim Lesen vergibt) */
export function confirmedId(a: Pick<TaskAttachment, "id" | "name" | "ref" | "todo">): ID {
  if (a.todo) return remoteId({ name: a.name, todo: a.todo });
  if (a.ref) return remoteId({ name: a.name, url: a.ref });
  return a.id;
}

/**
 * Anhänge einer Aufgabe nach dem Lesen von Planner/To Do (`remote`) und projekt.json (`doc`, `undefined` = nicht
 * gelesen). `existing` = der Stand auf diesem Gerät. Planner/To Do sind die Quelle für Dateien und Links:
 * - was dort steht, steht da (mit der Datei der Ablage, wenn die Adresse eine ist), ID `ta-m-…` (bestätigt);
 * - bestätigter Anhang (`ta-m-…`, auch aus projekt.json eines anderen Geräts) ohne Gegenstück dort: dort entfernt → weg;
 * - sonst noch nicht übertragen (eigene Neuanlage, Altbestand vor 0.1.21, ältere App) → bleibt und wird nachgetragen;
 * - angeheftete Mails aus projekt.json (sonst die eigenen).
 */
export function mergeAttachments(s: Pick<State, "files">, existing: TaskAttachment[] | undefined, remote: RemoteAttachment[], doc: TaskAttachment[] | undefined): TaskAttachment[] | undefined {
  const mine = existing ?? [];
  const pool: TaskAttachment[] = [...mine];
  for (const d of doc ?? []) if (!pool.some((a) => a.id === d.id)) pool.push(d);
  const used = new Set<ID>();
  const out: TaskAttachment[] = [];
  const take = (pred: (a: TaskAttachment) => boolean) => {
    const hit = pool.find((a) => !used.has(a.id) && !a.conversationId && pred(a));
    if (hit) used.add(hit.id);
    return hit;
  };
  for (const r of remote) {
    const file = r.url ? fileByUrl(s.files, r.url) : undefined;
    const id = remoteId(r);
    const m =
      take((a) => a.id === id) ||
      (r.todo && take((a) => a.todo?.id === r.todo!.id)) ||
      (r.url && take((a) => a.ref === r.url || a.url === r.url)) ||
      (file && take((a) => a.fileId === file.id)) ||
      // eigener Verweis, dessen Adresse dieses Gerät (noch) nicht kennt: gleicher Name, Datei der Ablage
      take((a) => !isConfirmed(a.id) && !a.inM365 && !!a.fileId && a.name === r.name && (!r.todo || r.todo.kind === "file")) ||
      undefined;
    // Datei-IDs vergibt jedes Gerät selbst: eine ID aus projekt.json (Gerät des Kollegen) gilt hier nur, wenn es die
    // Datei hier gibt – sonst bleibt die Adresse, und Öffnen sucht die Datei darüber (Rückmeldung 25.11.2026: Martin bekam bei
    // Florians Anlage „Datei nicht mehr vorhanden“, bei Florian öffnete sie)
    const known = m?.fileId && s.files.some((f) => f.id === m.fileId && !f.trashedAt) ? m.fileId : undefined;
    const fileId = file?.id ?? known;
    const a: TaskAttachment = {
      id,
      name: r.name || m?.name || "",
      ...(fileId ? { fileId } : r.url && !(r.todo?.kind === "file") ? { url: r.url } : {}),
      ...(r.url && !r.todo ? { ref: r.url } : {}),
      ...(r.todo ? { todo: r.todo } : {}),
      inM365: true,
      // Freigabe für die Kollegen fehlt noch: der Hinweis bleibt, bis sie gelingt
      ...(m?.error?.code === "share" ? { error: m.error } : {}),
      // eingefügtes Bild (#300): Prüfsumme gegen doppeltes Einfügen, Inhalt im Gerätespeicher für das Vorschaubild
      ...(m?.sha ? { sha: m.sha } : {}),
      ...(m?.blob && r.todo ? { blob: m.blob } : {}),
    };
    out.push(a);
  }
  for (const a of pool) {
    if (used.has(a.id) || !syncable(a)) continue;
    const own = mine.find((x) => x.id === a.id);
    // war in Planner/To Do (bestätigt, hier oder auf einem anderen Gerät) und ist es nicht mehr: dort entfernt
    if (isConfirmed(a.id) || own?.inM365 || a.inM365 || a.todo) continue;
    out.push(own ?? a);
  }
  // angeheftete Mails: projekt.json, wenn gelesen, sonst der eigene Stand
  for (const a of doc ?? mine) if (a.conversationId && !out.some((x) => x.conversationId === a.conversationId)) out.push(mine.find((x) => x.id === a.id) ?? a);
  return out.length ? out : undefined;
}

/**
 * Planner/To Do für diese Aufgabe noch nicht gelesen (frisches Gerät, Abruf gestört): aus projekt.json nur angeheftete
 * Mails; Dateien und Links bleiben, wie dieses Gerät sie kennt – nichts wird aus der Datei nachgetragen
 */
export function docOnlyMails(existing: TaskAttachment[] | undefined, doc: TaskAttachment[]): TaskAttachment[] | undefined {
  const out = (existing ?? []).filter((a) => !a.conversationId);
  for (const d of doc) if (d.conversationId) out.push({ ...existing?.find((x) => x.id === d.id), ...d });
  return out.length ? out : undefined;
}

/** projekt.json führt Dateien/Links, die nach dem Lesen von Planner/To Do nicht mehr (oder unter anderer ID) dastehen */
export function docOutdated(doc: TaskAttachment[] | undefined, merged: TaskAttachment[] | undefined): boolean {
  const now = new Set((docAttachments(merged) ?? []).map((a) => a.id));
  return (doc ?? []).some((a) => !a.conversationId && !now.has(a.id));
}

/** Nach dem Abgleich: Aufgaben in Planner/To Do mit noch nicht übertragenen Anhängen (ohne wartende eigene Änderung) */
export function attachmentRepairOps(s: Pick<State, "tasks">, pendingRefs: Set<ID>): GraphOp[] {
  return s.tasks
    .filter((t) => !t.deleted && tasksHome(t) && !pendingRefs.has(t.id) && t.attachments?.some(unpushed))
    .map((t) => ({ key: `task.attachments:${t.id}`, kind: "task.attachments" as const, ref: t.id }));
}
