// Schreibschutz der Ablagen (#334): Ist die Ablage lokal nicht sicher (Ordner fehlt, Sync-Eintrag gehört nicht zur
// Bibliothek), markiert der Dateiabgleich Neues als `onlineAbgelegt` + `cloudFirst` (platform/filesync.ts
// `onlineAblegen`). Dieser Vertrag prüft die andere Seite: der Abgleich legt Ordner und Dateien über den Pfad im Ordner
// der Ablage an – im richtigen Projektordner, auch leere Ordner, auch wenn der Elternordner nur lokal bekannt war und
// keine Graph-ID hat. Namen erfunden.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { createFile, createFolder, projectRootId } from "../domain/files";
import { onAppLog } from "../platform/applog";
import { angelegt, resetAblageGeraet } from "../platform/ablage-geraet";
import type { ID, State } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";

const NUTZER = seed().people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";
const ROOT = projectRootId(P);

afterAll(() => dumpRequests());

/** Desktop: der OneDrive-Client synchronisiert die Projektablagen (lokal zuerst) */
const desktop = { localSync: (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id)) };

describe("lokal nicht sicher: Ablage online im richtigen Ordner (#334)", () => {
  it("Ordner (auch leer) und Datei über den Pfad im Projektordner, Elternordner nur lokal bekannt", async () => {
    resetAblageGeraet();
    const lines: string[] = [];
    const untap = onAppLog((_l, text) => void (text.startsWith("[ablage]") && lines.push(text)));
    const h = await harness({ mock: createMockGraph({}), user: NUTZER, ...desktop });
    await h.pull();
    const folderId = h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
    let ids: { mail: ID; leer: ID; datei: ID; oben: ID } | undefined;
    // wie „Mailanhänge ablegen“, nachdem der Dateiabgleich die Ablage als lokal nicht sicher erkannt hat
    await h.change((d) => {
      const oben = createFolder(d, ROOT, null, "Korrespondenz");
      const mail = createFolder(d, ROOT, oben.id, "2026-12-17 Angebot");
      const leer = createFolder(d, ROOT, oben.id, "Leer");
      const datei = createFile(d, { rootId: ROOT, parentId: mail.id, name: "Notiz.txt", content: { type: "text", text: "Grenzstein" } });
      for (const f of [oben, mail, leer, datei]) Object.assign(f, { cloudFirst: true, onlineAbgelegt: true });
      ids = { mail: mail.id, leer: leer.id, datei: datei.id, oben: oben.id };
    });
    for (let i = 0; i < 10 && h.sync.queue.size; i += 1) await h.sync.flush();
    untap();
    // im Projektordner der Bibliothek, Pfad wie lokal
    const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
    const pathOf = (itemId: string) => {
      const parts: string[] = [];
      for (let cur = drive.items.get(itemId); cur && cur.id !== folderId; cur = cur.parentId ? drive.items.get(cur.parentId) : undefined) parts.unshift(cur.name);
      return parts.join("/");
    };
    const s = h.store.getState();
    const node = (id: ID) => s.files.find((f) => f.id === id)!;
    for (const id of Object.values(ids!)) expect(node(id).graph?.id, node(id).name).toBeTruthy();
    expect(pathOf(node(ids!.datei).graph!.id)).toBe("Korrespondenz/2026-12-17 Angebot/Notiz.txt");
    expect(pathOf(node(ids!.leer).graph!.id)).toBe("Korrespondenz/Leer");
    expect(pathOf(node(ids!.oben).graph!.id)).toBe("Korrespondenz");
    // je Ordner genau einer (Pfad-Upload und Anlegen über den Pfad treffen denselben)
    expect([...drive.items.values()].filter((x) => x.name === "Korrespondenz" && x.parentId === folderId && !(x as { deleted?: boolean }).deleted)).toHaveLength(1);
    expect(h.mock.violations ?? []).toEqual([]);
    expect(lines.some((l) => /^\[ablage\] Ordner online angelegt \(lokal nicht sicher\) #[0-9a-f]{6}, Pfad 2 Teile$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.some((l) => /^\[ablage\] hochgeladen \(graph, lokal nicht sicher\) #[0-9a-f]{6}/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.join("\n")).not.toMatch(/Korrespondenz|Angebot|Notiz|Leer/);
    // „Bergwork hat hier angelegt“ (online, Graph-IDs)
    const online = angelegt(ROOT).filter((x) => x.wo === "online").map((x) => x.ziel);
    expect(online).toEqual(expect.arrayContaining([node(ids!.datei).graph!.id, node(ids!.leer).graph!.id]));
  }, 60_000);

  it("Ort und oberste Ebenen online lesen (gezählt, eine Anfrage je Ablage)", async () => {
    const h = await harness({ mock: createMockGraph({}), user: NUTZER, ...desktop });
    await h.pull();
    const before = h.mock.allRequests().length;
    const kopf = await h.sync.ablageKopf!(ROOT);
    expect(kopf && !("gedrosselt" in kopf) && kopf.ordner + kopf.dateien).toBeGreaterThan(0);
    expect(h.mock.allRequests().length - before).toBe(1);
    const ort = await h.sync.ablageOrt!(ROOT);
    expect(ort && !("gedrosselt" in ort) && ort.webUrl).toBeTruthy();
    expect(h.mock.violations ?? []).toEqual([]);
  }, 60_000);
});
