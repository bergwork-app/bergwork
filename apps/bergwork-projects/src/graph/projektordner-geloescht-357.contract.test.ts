// #357 (Windows-Abnahme 0.1.82): Jemand löscht den Ordner eines bestehenden Projekts in SharePoint. Bis 0.1.82 stufte die
// App das Projekt still als archiviert ein („[projekte] Gruppe geändert … active→archived“), und Schreibaufträge in den
// Ordner (projekt.json, Mail-Kopien, Dateien) endeten als „nicht in Microsoft 365 gespeichert – in Microsoft 365 nicht
// mehr da“ und wurden verworfen. Jetzt (Entscheidung Leitstand): Projekt bleibt aktiv mit „in Microsoft 365 gelöscht“,
// Aufträge warten, bis „Wiederherstellen“, „Neu anlegen“ oder „Archivieren“ gewählt ist. Prüft nur über den Abgleich,
// die Warteschlange und den Hinweis (wie die Oberfläche). Namen erfunden.

import { afterEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { createFolder, projectRootId } from "../domain/files";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { onAppLog } from "../platform/applog";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import type { MockGraph } from "./mock/server";
import { harness, type Harness } from "./testing";

/** Alles Fällige abarbeiten (wartende Aufträge sofort fällig machen) */
async function flush(h: Harness) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

/** Projektordner samt Inhalt aus der Bibliothek nehmen (wie der Papierkorb der Website); liefert das Zurücklegen */
function inPapierkorb(m: MockGraph, h: Harness, projectId: string) {
  const x = h.store.getState().projects.find((p) => p.id === projectId)!.graph!.extra!;
  const drive = m.tenant.drives.get(x.driveId!)!;
  const under = (id: string): boolean => id === x.folderId || (!!drive.items.get(id)?.parentId && under(drive.items.get(id)!.parentId!));
  const taken = [...drive.items.values()].filter((i) => under(i.id));
  for (const i of taken) drive.items.delete(i.id);
  return () => taken.forEach((i) => drive.items.set(i.id, i));
}

async function aufbau() {
  // Projektablagen online geführt: neue Ordner gehen per Graph hinein (graph/ops.ts „nur online geführte Wurzeln“)
  const h = await harness({ onlineRoots: (st) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id)) });
  const s0 = h.store.getState();
  const p = s0.projects.find((x) => !x.archived && !x.folderOnly && !x.baseId && x.graph?.extra?.folderId && s0.fileRoots.some((r) => r.id === projectRootId(x.id) && r.storage && r.storage.kind !== "network"))!;
  expect(p, "Projekt mit Ordner in Microsoft 365").toBeTruthy();
  return { h, p, rootId: projectRootId(p.id), folderId: p.graph!.extra!.folderId! };
}

const projekt = (h: Harness, id: string) => h.store.getState().projects.find((x) => x.id === id)!;
const hinweis = (id: string) => getHinweise().find((x) => x.key === `projektordner:${id}`);
const verworfen = () => getHinweise().filter((x) => /^auftrag:.*:gone/.test(x.key) || (x.warum ?? "").includes("nicht mehr da"));
const aktion = (id: string, label: string) => hinweis(id)?.aktionen?.find((a) => a.label === label);
/** Änderungen des Nutzers am Projekt: projekt.json (Nummer) und ein Ordner in der Projektablage */
async function aendern(h: Harness, pid: string, rootId: string): Promise<{ ordner: string }> {
  await h.change((d: State) => void (d.projects.find((x) => x.id === pid)!.number = "26-357"));
  let ordner = "";
  await h.change((d: State) => void (ordner = createFolder(d, rootId, null, "Neu 357").id));
  return { ordner };
}
const wartend = (h: Harness, pid: string, ordner: string) => h.sync.queue.ops.filter((o) => (o.kind === "project.doc" && o.ref === pid) || (o.kind === "file.create" && o.ref === ordner));

let log: string[] = [];
const off = onAppLog((_, text) => void log.push(text));
afterEach(() => {
  log = [];
  resetHinweise();
  resetAuftragHinweise();
});
void off;

describe("Projektordner in Microsoft 365 gelöscht (#357)", () => {
  it("nicht still archiviert, Aufträge warten statt verworfen; „Neu anlegen“ bringt sie in einen neuen Ordner", async () => {
    const { h, p, rootId, folderId } = await aufbau();
    inPapierkorb(h.mock, h, p.id);
    // Ordner weg, bevor geschrieben wird: Schreiben stößt auf 404
    const { ordner } = await aendern(h, p.id, rootId);
    await flush(h);
    await h.pull();
    await flush(h);

    // alt: archiviert, Aufträge weg („nicht mehr da“); neu: aktiv, „gelöscht“, beide warten
    const q = projekt(h, p.id);
    expect(q.archived, "nicht still archiviert").toBe(false);
    expect(q.vanishedAt, "Ordner verschwunden").toBeTruthy();
    expect(q.ordnerGeloeschtAt, "Ordner nachweislich gelöscht").toBeTruthy();
    expect(wartend(h, p.id, ordner).map((o) => o.kind).sort(), "Aufträge warten").toEqual(["file.create", "project.doc"]);
    expect(wartend(h, p.id, ordner).every((o) => o.error === "Projektordner in Microsoft 365 gelöscht")).toBe(true);
    expect(verworfen(), "nichts als „nicht mehr da“ verworfen").toEqual([]);
    expect(log.some((l) => /Gruppe geändert.*active→archived/.test(l))).toBe(false);

    // Hinweis: eine Sache je Projekt, drei Auswege, kein Erklärtext
    const hw = hinweis(p.id)!;
    expect(hw).toBeTruthy();
    expect(hw.warum).toBe("in Microsoft 365 gelöscht");
    expect(hw.was).toContain(p.name);
    expect(hw.aktionen?.map((a) => a.label ?? a.id)).toEqual(["Wiederherstellen", "Neu anlegen", "Archivieren", "ablagen"]);
    expect(hw.erneut).toBeUndefined();
    expect(hw.anzahl).toBe(2);
    expect(aktion(p.id, "Archivieren")?.frage).toBe("Archivieren und 2 wartende Änderungen verwerfen?");
    // Protokoll ohne Namen
    const zeilen = log.filter((l) => l.includes("gelöscht") && l.includes("Projektordner"));
    expect(zeilen.length).toBeGreaterThan(0);
    expect(zeilen.join("\n")).not.toContain(p.name);

    // nach weiteren Runden: bleibt so, nichts verworfen
    await flush(h);
    await h.pull();
    expect(wartend(h, p.id, ordner)).toHaveLength(2);
    expect(projekt(h, p.id).archived).toBe(false);

    // „Neu anlegen“: neuer Ordner, beide Aufträge gehen hinein, Hinweis weg
    h.mock.clearRequests();
    await aktion(p.id, "Neu anlegen")!.run!();
    await flush(h);
    const neu = projekt(h, p.id);
    expect(neu.graph?.extra?.folderId, "neuer Ordner").toBeTruthy();
    expect(neu.graph?.extra?.folderId).not.toBe(folderId);
    expect(neu.vanishedAt).toBeUndefined();
    expect(neu.archived).toBe(false);
    expect(wartend(h, p.id, ordner)).toEqual([]);
    expect(h.mock.requests.some((r) => r.method === "PUT" && r.path.includes(`/items/${neu.graph!.extra!.folderId}:/.bergwork/projekt.json`)), "projekt.json im neuen Ordner").toBe(true);
    expect(hinweis(p.id)).toBeUndefined();
    expect(verworfen()).toEqual([]);
    // nächster Abgleich: der neue Ordner gehört zum Projekt, kein zweites Projekt, nicht wieder „gelöscht“
    await h.pull();
    expect(projekt(h, p.id).vanishedAt).toBeUndefined();
    expect(h.store.getState().projects.filter((x) => x.graph?.extra?.folderId === neu.graph!.extra!.folderId)).toHaveLength(1);
  });

  it("erst gelesen, dann geschrieben: Hinweis schon ohne Auftrag; aus dem Papierkorb geholt → Aufträge laufen in den alten Ordner", async () => {
    const { h, p, rootId, folderId } = await aufbau();
    const zurueck = inPapierkorb(h.mock, h, p.id);
    await h.pull();
    expect(projekt(h, p.id).archived).toBe(false);
    expect(hinweis(p.id)?.warum).toBe("in Microsoft 365 gelöscht");
    // Link in den Papierkorb der Website
    const wieder = aktion(p.id, "Wiederherstellen");
    expect(wieder?.run).toBeTypeOf("function");
    const { ordner } = await aendern(h, p.id, rootId);
    await flush(h);
    expect(wartend(h, p.id, ordner)).toHaveLength(2);
    expect(hinweis(p.id)?.anzahl).toBe(2);

    zurueck();
    await h.pull();
    await flush(h);
    expect(projekt(h, p.id).vanishedAt).toBeUndefined();
    expect(projekt(h, p.id).graph?.extra?.folderId).toBe(folderId);
    expect(wartend(h, p.id, ordner), "in den wiederhergestellten Ordner geschrieben").toEqual([]);
    expect(hinweis(p.id)).toBeUndefined();
    expect(verworfen()).toEqual([]);
  });

  it("„Archivieren“: bewusst archiviert, wartende Aufträge verworfen, nichts mehr an den gelöschten Ordner", async () => {
    const { h, p, rootId } = await aufbau();
    inPapierkorb(h.mock, h, p.id);
    await h.pull();
    const { ordner } = await aendern(h, p.id, rootId);
    await flush(h);
    expect(wartend(h, p.id, ordner)).toHaveLength(2);
    await aktion(p.id, "Archivieren")!.run!();
    expect(projekt(h, p.id).archived).toBe(true);
    expect(wartend(h, p.id, ordner)).toEqual([]);
    expect(hinweis(p.id)).toBeUndefined();
    h.mock.clearRequests();
    await flush(h);
    await h.pull();
    expect(h.mock.requests.filter((r) => r.method !== "GET" && r.path.includes(p.graph!.extra!.folderId!))).toEqual([]);
    expect(projekt(h, p.id).archived).toBe(true);
  });

  it("Datei in der Projektablage gelöscht (Ordner da): 404 bleibt beim Auftrag, kein „Projektordner gelöscht“", async () => {
    const { h, p } = await aufbau();
    const s = h.store.getState();
    const f = s.files.find((x) => x.rootId === projectRootId(p.id) && x.kind === "file" && x.graph?.id);
    if (!f) return;
    const drive = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    drive.items.delete(f.graph!.id);
    await h.change((d: State) => void (d.files.find((x) => x.id === f.id)!.name = "umbenannt-357.pdf"));
    await flush(h);
    expect(projekt(h, p.id).vanishedAt).toBeUndefined();
    expect(hinweis(p.id)).toBeUndefined();
  });
});
