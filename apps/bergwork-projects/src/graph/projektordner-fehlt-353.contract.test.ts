// #353 (Notiz project-folder-404-waits-forever.md, Büro-Tag BT02): Antwortet der Projektordner mit 404, wartete das
// Schreiben von projekt.json für immer auf „Projektordner wird noch angelegt“. Jetzt dieselbe Frist wie die Ablauf-Sperre
// (graph/exec.ts `PROJECT_FOLDER_WAIT_MS`), danach „Projektordner fehlt“ als Hinweis mit Auswegen; der Auftrag bleibt und
// geht durch, sobald der Ordner da ist. Uhr gefälscht (vi.useFakeTimers, nur Date), kein echtes Warten. Namen erfunden.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "../domain/types";
import { instantiate } from "../domain/templates";
import { createFolder, projectRootId } from "../domain/files";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { onAppLog } from "../platform/applog";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import { FLOW_LOCK_STALE_MS } from "./exec-planner";
import { harness, type Harness } from "./testing";

const P = "p-hang-353";
const NAME = "Bauplatz Am Hang";
const create = (d: State) => void instantiate(d, { id: P, templateId: "tpl-verm", name: NAME, number: "26-353", ownerId: d.me, memberIds: [], variables: { gemarkung: "Talheim", flurstueck: "12/3" }, roleContacts: {} });
/** Frist wie die Ablauf-Sperre (graph/exec.ts `PROJECT_FOLDER_WAIT_MS` = `FLOW_LOCK_STALE_MS`) */
const PROJECT_FOLDER_WAIT_MS = FLOW_LOCK_STALE_MS;
/** danach erneut nach (graph/exec.ts `PROJECT_FOLDER_RETRY_MS`) */
const PROJECT_FOLDER_RETRY_MS = 5 * 60_000;
/** Anlegen eines Ordners in SharePoint (Projektordner, Vorlagenordner) */
const FOLDER_POST = /^\/drives\/[^/]+\/items\/[^/]+\/children$/;

/** Alles Fällige abarbeiten (wartende Aufträge sofort fällig machen; die Uhr läuft nicht) */
async function flush(h: Harness) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

const docOp = (h: Harness) => h.sync.queue.ops.find((o) => o.kind === "project.doc" && o.ref === P);
const hinweis = () => getHinweise().find((x) => x.key === `projektordner:${P}`);
const projektJson = (h: Harness) => h.mock.requests.filter((r) => r.method === "PUT" && /projekt\.json/.test(r.path));
const vor = (ms: number) => vi.setSystemTime(Date.now() + ms);

/**
 * Uhr in Schritten von 30 s vorstellen und abarbeiten, bis `fertig` gilt – höchstens `bis` ms. Liefert die vergangene
 * Zeit; alter Stand: wartet über jede Grenze hinaus (rot)
 */
async function bisFehlt(h: Harness, fertig: () => boolean, bis: number): Promise<number> {
  const start = Date.now();
  while (!fertig() && Date.now() - start < bis) {
    vor(30_000);
    await flush(h);
  }
  expect(fertig(), `nach ${(Date.now() - start) / 60_000} min noch nicht „Projektordner fehlt“`).toBe(true);
  return Date.now() - start;
}

let log: string[] = [];
let off: () => void = () => undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  log = [];
  off = onAppLog((_, text) => void log.push(text));
});
afterEach(() => {
  off();
  vi.useRealTimers();
  resetHinweise();
  resetAuftragHinweise();
});

describe("Projektordner antwortet mit 404 (#353)", () => {
  it("neues Projekt: projekt.json wartet höchstens die Frist, dann „Projektordner fehlt“ mit Auswegen; Erneut versuchen legt an und schreibt", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: FOLDER_POST, status: 404 });
    await h.change(create);
    await flush(h);
    // Ordner nicht angelegt; projekt.json wartet (noch innerhalb der Frist)
    expect(h.store.getState().projects.find((p) => p.id === P)!.graph?.extra?.folderId).toBeUndefined();
    expect(docOp(h)).toBeTruthy();
    expect(docOp(h)!.error).not.toBe("Projektordner fehlt");

    // Frist vorbei: kein ewiges Warten mehr – sichtbar „fehlt“, Auftrag bleibt (nichts verloren). Höchstens zweimal die
    // Frist: erst wartet der Ablauf (Buckets) auf den Ordner, dann projekt.json
    const dauer = await bisFehlt(h, () => docOp(h)?.error === "Projektordner fehlt", 30 * 60_000);
    expect(dauer).toBeLessThanOrEqual(2 * PROJECT_FOLDER_WAIT_MS + 60_000);
    const op = docOp(h)!;
    expect(op.error).toBe("Projektordner fehlt");
    expect(op.stillTrying).toBe(true);
    expect(op.nextAt - Date.now()).toBeGreaterThanOrEqual(PROJECT_FOLDER_RETRY_MS - 1_000);
    const hw = hinweis()!;
    expect(hw).toMatchObject({ bereich: "dateien", wer: "du", refs: [P] });
    expect(hw.was).toMatch(/^Projektordner fehlt: /);
    expect(hw.was).toContain(NAME);
    expect(hw.protokoll).not.toContain("Hang");
    expect(hw.erneut).toBeTypeOf("function");
    expect(hw.aktionen?.map((a) => a.id ?? a.label)).toEqual(["ablagen"]);
    expect(hw.aktionen?.[0]?.arg).toBe(projectRootId(P));
    // genau ein Hinweis für das Projekt, nicht zusätzlich „nicht gespeichert“
    expect(getHinweise().filter((x) => x.refs?.includes(P))).toHaveLength(1);
    // Protokoll erkennt den Fall, ohne Namen
    const zeilen = log.filter((l) => l.includes("Projektordner") && l.includes("fehlt"));
    expect(zeilen.length).toBeGreaterThan(0);
    expect(zeilen.join("\n")).not.toContain(NAME);
    expect(zeilen.join("\n")).not.toContain("Hang");

    // „Erneut versuchen“ (Ort ist wieder erreichbar): Ordner angelegt, projekt.json geschrieben, Hinweis weg
    h.mock.clearRequests();
    await hw.erneut!();
    await flush(h);
    expect(h.store.getState().projects.find((p) => p.id === P)!.graph?.extra?.folderId).toBeTruthy();
    expect(docOp(h)).toBeUndefined();
    expect(projektJson(h).length).toBeGreaterThan(0);
    expect(hinweis()).toBeUndefined();
  });

  it("bestehendes Projekt, Ordner unbekannt: Projektdaten und Datei in der Projektablage warten nicht ewig", async () => {
    // Projektablagen online geführt: neue Ordner gehen per Graph hinein (graph/ops.ts „nur online geführte Wurzeln“)
    const h = await harness({ onlineRoots: (st) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id)) });
    const s0 = h.store.getState();
    const p = s0.projects.find((x) => !x.archived && !x.folderOnly && !x.baseId && x.graph?.extra?.folderId && s0.fileRoots.some((r) => r.id === projectRootId(x.id) && r.storage && r.storage.kind !== "network"))!;
    const rootId = projectRootId(p.id);
    // wie nach einem 404 auf den Projektordner: Ordner und Ablage auf diesem Gerät nicht verbunden
    h.store.applyExternal((d) => {
      const q = d.projects.find((x) => x.id === p.id)!;
      delete q.graph!.extra!.folderId;
      delete q.graph!.extra!.driveId;
      delete d.fileRoots.find((r) => r.id === rootId)!.graph;
    });
    // Nummer steht nur in projekt.json (kein Umbenennen des Ordners)
    await h.change((d) => void (d.projects.find((x) => x.id === p.id)!.number = "26-999"));
    let folder = "";
    await h.change((d) => void (folder = createFolder(d, rootId, null, "Neu 353").id));
    await flush(h);
    const wartend = () => h.sync.queue.ops.filter((o) => (o.kind === "project.doc" && o.ref === p.id) || (o.kind === "file.create" && o.ref === folder)).sort((a, b) => a.kind.localeCompare(b.kind));
    expect(wartend().length).toBe(2);
    expect(wartend().every((o) => o.error !== "Projektordner fehlt")).toBe(true);

    const dauer = await bisFehlt(h, () => wartend().length === 2 && wartend().every((o) => o.error === "Projektordner fehlt"), 30 * 60_000);
    expect(dauer).toBeLessThanOrEqual(PROJECT_FOLDER_WAIT_MS + 60_000);
    const hw = getHinweise().find((x) => x.key === `projektordner:${p.id}`)!;
    expect(hw).toBeTruthy();
    expect(hw.anzahl).toBe(2);

    // nach weiteren Runden: bleibt bei „fehlt“, kein Wechsel zurück auf „wird noch angelegt“, kein Verwerfen
    vor(PROJECT_FOLDER_RETRY_MS);
    await flush(h);
    expect(wartend().map((o) => o.error)).toEqual(["Projektordner fehlt", "Projektordner fehlt"]);

    // Erneut versuchen: Ordner gibt es in SharePoint (übernommen), beide gehen durch
    await hw.erneut!();
    await flush(h);
    expect(wartend()).toEqual([]);
    expect(getHinweise().find((x) => x.key === `projektordner:${p.id}`)).toBeUndefined();
  });
});
