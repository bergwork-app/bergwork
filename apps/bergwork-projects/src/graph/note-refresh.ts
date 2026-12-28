// Geöffnete OneNote-Seite frisch lesen (Notizen-Ansicht): Die Seitenliste von OneNote meldet Änderungen aus dem
// OneNote-Programm oft erst spät (geänderter Stand fehlt) – im Rückmeldung 25.11. zeigte berg:work eine Seite mit dem Stand beim
// Anlegen, in OneNote stand längst Text. Beim Öffnen holt berg:work deshalb den Inhalt direkt (höchstens einmal je
// Minute und Seite). Nur lesen: Änderungen von außen schreiben die Adapter nie zurück (store `applyExternal`).
// #290: mit Freihand (`includeInkML=true`, zweiter Teil der Antwort); Bilder lädt die Ansicht danach selbst
// (features/notes/noteMedia.ts).

import type { GraphTransport } from "./types";
import { oneNoteBase, oneNoteHtmlToBlocks } from "./util";
import { splitPageContent } from "./onenote-html";
import { applyExternal } from "../store/store";
import { logInfo } from "../platform/applog";

/**
 * Ergebnis: neuer Inhalt übernommen, unverändert (bzw. vor weniger als einer Minute gelesen), Lesen fehlgeschlagen,
 * Abgleich noch nicht bereit (App-Start: kein Transport – die Ansicht fragt gleich wieder, wie die Liste in useNotesRead)
 */
export type PageRead = "changed" | "same" | "failed" | "pending";
type Page = { id: string; graph?: { id: string; extra?: Record<string, string> } };

// je Sitzung (Transport): höchstens einmal je Minute und Seite – gezählt ab dem erfolgreichen Lesen (#312: nach 429 oder
// offline las erneutes Öffnen sonst eine Minute lang nichts); gleichzeitiges Öffnen fragt einmal
const memoOf = new WeakMap<object, { lastAt: Map<string, number>; running: Map<string, Promise<PageRead>> }>();

export function refreshOpenPage(t: GraphTransport | null | undefined, page: Page, now = Date.now(), apply: typeof applyExternal = applyExternal): Promise<PageRead> {
  const gid = page.graph?.id;
  if (!gid) return Promise.resolve("failed");
  if (!t) return Promise.resolve("pending");
  const memo = memoOf.get(t) ?? memoOf.set(t, { lastAt: new Map(), running: new Map() }).get(t)!;
  if ((memo.lastAt.get(gid) ?? 0) > now - 60_000) return Promise.resolve("same");
  const running = memo.running.get(gid);
  if (running) return running;
  const read = readPage(t, page, gid, apply)
    .then((r) => {
      if (r !== "failed") memo.lastAt.set(gid, now);
      return r;
    })
    .finally(() => memo.running.delete(gid));
  memo.running.set(gid, read);
  return read;
}

async function readPage(t: GraphTransport, page: Page, gid: string, apply: typeof applyExternal): Promise<PageRead> {
  const base = oneNoteBase(page.graph?.extra?.owner);
  // kodierung-ok: OneNote-Seiten (HTML der Graph-API), keine Datei
  const res = await t.request<string>({ method: "GET", path: `${base}/pages/${gid}/content?includeInkML=true`, responseType: "text" });
  if (res.status !== 200 || typeof res.body !== "string") return "failed";
  const { html, inkml } = splitPageContent(res.body, res.headers["content-type"] ?? "");
  const blocks = oneNoteHtmlToBlocks(html, page.id, base, inkml);
  let changed = false;
  apply((d) => {
    const p = d.pages.find((x) => x.id === page.id);
    if (!p || JSON.stringify(p.blocks) === JSON.stringify(blocks)) return false;
    p.blocks = blocks;
    changed = true;
  });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (changed) logInfo("notizen", `geöffnete Seite neu gelesen: Inhalt war veraltet${inkml ? ", mit Freihand" : ""}`);
  return changed ? "changed" : "same";
}
