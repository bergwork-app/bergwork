// Mail #7: Der Abgleich liest Mail nur 120 Tage zurück (Handy 30). Öffnet man am Desktop ein Projekt bzw. einen
// Outlook-Projektordner, lädt die App dessen ältere Mails einmal je Sitzung nach (im Hintergrund, nur echter Betrieb); sie
// bleiben danach im Zustand. Am Handy nichts von selbst: „Ältere Mails laden“ am Ende der Liste holt die nächste Seite –
// eines Ordners (`loadOlderPage`), von „Alle Mails“ und den Projektmails (`loadOlderCombined`). Lesen: graph/older.ts, alles
// davon nur zum Lesen (`MailMessage.aufAbruf`).

import type { ID } from "../../domain/types";
import { mailWindowDays } from "../../domain/mail";
import { inFolder } from "../../domain/mail-actions";
import type { OlderCursor, OlderDeps, OlderView } from "../../graph/older";
import { platform } from "../../platform";
import { appLog, errorText } from "../../platform/applog";
import { applyExternal, getMode, getState } from "../../store/store";

const done = new Set<ID>();

export function loadOlderOnce(folderIds: ID[]) {
  // Handy: bis zu 1 000 Mails je Projekt nur auf Wunsch (Speicher, Datenvolumen)
  if (getMode() !== "real" || platform.caps.mobile) return;
  for (const id of folderIds) {
    if (done.has(id)) continue;
    done.add(id);
    void load(id).catch((error) => {
      done.delete(id);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `ältere Mails des Projektordners nicht geladen: ${errorText(error)}`);
    });
  }
}

/** Zugang zum Abgleich; null = nicht angemeldet */
async function olderDeps(): Promise<OlderDeps | null> {
  const sync = (await import("../../graph/boot")).graphSync();
  if (!sync?.status().account) return null;
  const before = new Date(Date.now() - mailWindowDays(platform.caps.mobile) * 86_400_000).toISOString();
  return { transport: sync.transport, getState, apply: (fn) => applyExternal(fn), before };
}

async function load(folderId: ID) {
  const deps = await olderDeps();
  if (!deps) return void done.delete(folderId);
  const { loadFolderBefore } = await import("../../graph/older");
  const started = Date.now();
  const { read, added } = await loadFolderBefore(deps, folderId);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "mail", `Projektordner: ${read} ältere Mails gelesen, ${added} neu, ${Date.now() - started} ms`);
}

/** Lesestand je Ansicht in dieser Sitzung */
const cursors = new Map<string, OlderCursor>();

export interface OlderPage {
  /** neue Mails, die in dieser Ansicht stehen */
  added: number;
  end: boolean;
  /** Namen der Postfächer ohne Zugriff bzw. gerade nicht lesbar */
  denied: string[];
  failed: string[];
  searchedTo?: string;
}

/** Zusammengefasste Ansicht mit älteren Mails auf Abruf: „Alle Mails“ eines Postfachs, Projektmails (ohne Entwürfe, Papierkorb) */
export function hasOlderCombined(folder: ID, projectId: ID | null): boolean {
  if (getMode() !== "real") return false;
  if (projectId) return folder === "project:all" || folder === "project:inbox" || folder === "project:sent";
  return folder.endsWith(":all") && !!getState().mailboxes.find((b) => folder === `${b.id}:all`)?.graph;
}

/** Nächste ältere Seite eines Outlook-Ordners */
export function loadOlderPage(folderId: ID): Promise<OlderPage> {
  const mailboxId = getState().mailFolders.find((f) => f.id === folderId)?.mailboxId ?? "";
  // i18n-ignore (Protokoll, nicht für Nutzer)
  return nextPage("Ordner", { projectId: null, mailboxId, folderId }, folderId);
}

/** Nächste ältere Seite einer zusammengefassten Ansicht */
export function loadOlderCombined(folder: ID, projectId: ID | null): Promise<OlderPage> {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  return nextPage(projectId ? "Projektmails" : "Alle Mails", { projectId, mailboxId: folder.slice(0, -":all".length) }, folder);
}

/** So viele Seiten je Klick, wenn keine geladene Mail in der Ansicht steht (z. B. „Gesendet“ im Projekt: nur eingegangene) */
const MAX_PAGES = 4;

async function nextPage(art: string, view: OlderView, folder: ID): Promise<OlderPage> {
  const deps = await olderDeps();
  if (!deps) throw new Error("kein Abgleich"); // i18n-ignore (Protokoll)
  const { loadOlder, olderCursor } = await import("../../graph/older");
  const key = `${getState().me}|${view.projectId ?? view.folderId ?? view.mailboxId}`;
  const cursor = cursors.get(key) ?? cursors.set(key, olderCursor()).get(key)!;
  const started = Date.now();
  let added = 0;
  let read = 0;
  let oldest = "";
  for (let page = 1; ; page += 1) {
    const r = await loadOlder(deps, view, cursor);
    read += r.added.length;
    const s = getState();
    const ids = new Set(r.added);
    for (const m of s.mails) {
      if (!ids.has(m.id)) continue;
      if (inFolder(s, m, folder, view.projectId)) added += 1;
      if (!oldest || m.date < oldest) oldest = m.date;
    }
    if (!added && r.added.length && !r.end && !r.failed.length && page < MAX_PAGES) continue;
    const searchedTo = r.searchedTo ?? (!added && !r.end && oldest ? oldest : undefined);
    const nameOf = (id: ID) => s.mailboxes.find((b) => b.id === id)?.name ?? "";
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog(r.denied.length || r.failed.length ? "warn" : "info", "mail", `${art} auf Abruf: ${read} ältere geladen, ${added} in der Ansicht, ${Date.now() - started} ms${r.end ? ", Ende" : ""}${r.denied.length ? `, ${r.denied.length} Postfach ohne Zugriff` : ""}${r.failed.length ? `, ${r.failed.length} nicht lesbar` : ""}`);
    return { added, end: r.end, denied: r.denied.map(nameOf), failed: r.failed.map(nameOf), ...(searchedTo ? { searchedTo } : {}) };
  }
}

/** Hat dieser Ordner ein Gegenstück in Outlook (dann gibt es ältere Mails auf Abruf)? */
export function hasOlderOnDemand(folderId: ID): boolean {
  const s = getState();
  const folder = s.mailFolders.find((f) => f.id === folderId);
  return getMode() === "real" && !!folder?.graph && !!s.mailboxes.find((b) => b.id === folder.mailboxId)?.graph;
}
