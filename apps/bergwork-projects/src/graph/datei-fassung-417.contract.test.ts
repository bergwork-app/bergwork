// #417: Änderungen an Name oder Ort und am Inhalt haben unterschiedliche Ausgangsfassungen.
import { describe, expect, it } from "vitest";
import { createFile, renameNode, saveText } from "../domain/files";
import { b64, itemETag, putFile } from "./mock/store";
import { harness } from "./testing";

async function start(dateiname = "Probe.txt") {
  const h = await harness({ onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.projectId === "p-sonnenhain").map((r) => r.id)) });
  await h.pull();
  const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain" && r.graph)!;
  let id = "";
  await h.change((d) => {
    id = createFile(d, { rootId: root.id, parentId: null, name: dateiname, content: { type: "text", text: "vorher" } }).id;
  });
  const lokal = () => h.store.getState().files.find((f) => f.id === id)!;
  const graph = lokal().graph!;
  const drive = h.mock.tenant.drives.get(graph.extra!.driveId!)!;
  const file = drive.items.get(graph.id)!;
  const fremd = () => putFile(drive, file.parentId!, file.name, b64("fremd"), "text/plain");
  const weiter = async () => {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  };
  const path = new RegExp(`/items/${graph.id}/content$`);
  h.mock.clearRequests();
  const puts = () => h.mock.allRequests().filter((r) => r.method === "PUT" && path.test(r.path));
  return { h, id, lokal, file, fremd, weiter, path, puts };
}

describe("Fassung beim Speichern", () => {
  it.each(["fremd", "ohne cTag", "alter Auftrag", "nur Name", "Antwort weg"])("offline umbenannt und zweimal bearbeitet, %s", async (fall) => {
    const { h, id, lokal, file, fremd, weiter, path, puts } = await start();
    if (fall === "ohne cTag") h.store.applyExternal((d) => { delete d.files.find((f) => f.id === id)!.graph!.extra!.cTag; });
    h.mock.inject({ method: "PATCH", path: new RegExp(`/items/${file.id}$`), status: 0, times: 3 });
    await h.change((d) => { renameNode(d, id, "Stand.txt"); });
    h.mock.inject({ method: "PUT", path, status: 0, times: 2 });
    await h.change((d) => saveText(d, id, "Entwurf"));
    await h.change((d) => saveText(d, id, "eigen"));
    h.mock.clearInjections();
    const op = h.sync.queue.ops.find((o) => o.kind === "file.upload")!;
    if (fall === "alter Auftrag") delete op.base;
    const geaendert = fall !== "nur Name" && fall !== "Antwort weg";
    if (geaendert) fremd();
    if (fall === "Antwort weg") h.mock.inject({ method: "PUT", path, status: 0, after: true });
    await weiter();
    await weiter();
    expect(file.name).toBe("Stand.txt");
    expect(file.content).toBe(b64(geaendert ? "fremd" : "eigen"));
    expect(!!lokal().graph?.conflict).toBe(geaendert);
    expect(puts().filter((r) => r.status < 300 && r.status > 0).length).toBe(fall === "nur Name" ? 1 : 0);
    expect(h.sync.queue.size).toBe(0);
  });

  it("bereits umbenannt, die lokale Datei beruht weiter auf dem alten Inhalt", async () => {
    const { h, id, file, fremd, lokal, puts } = await start();
    fremd();
    await h.change((d) => { renameNode(d, id, "Stand.txt"); });
    await h.change((d) => saveText(d, id, "eigen"));
    expect(file.content).toBe(b64("fremd"));
    expect(file.name).toBe("Stand.txt");
    expect(lokal().graph?.conflict).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  it("auch nach dem Lesen des cTag schützt der eTag den Upload", async () => {
    const { h, id, file, fremd, path, puts, lokal } = await start();
    await h.pull();
    const vorher = itemETag(file);
    h.mock.inject({ method: "PUT", path, status: 500, when: () => { fremd(); return false; } });
    await h.change((d) => saveText(d, id, "eigen"));
    expect(puts()[0]?.headers["if-match"]).toBe(vorher);
    expect(puts()[0]?.status).toBe(412);
    expect(file.content).toBe(b64("fremd"));
    expect(lokal().graph?.conflict).toBeTruthy();
  });
});

// #419 (Rückmeldung 26.12.): mehrmals speichern hält nie an, auch nicht ohne gemerkten cTag oder wenn SharePoint die Datei
// nach dem Hochladen selbst verändert
describe("eigene Fassung beim Speichern (#419)", () => {
  it("zweimal gespeichert, während der erste Upload noch läuft: kein Konflikt mit mir selbst", async () => {
    const { h, id, lokal, file, path, puts } = await start();
    let einmal = false;
    h.mock.inject({ method: "PUT", path, status: 500, when: () => {
      if (!einmal) {
        einmal = true;
        h.store.mutate("Speichern", (d) => saveText(d, id, "zwei"));
      }
      return false;
    } });
    await h.change((d) => saveText(d, id, "eins"));
    for (let i = 0; i < 6 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(file.content).toBe(b64("zwei"));
    expect(lokal().graph?.conflict ?? null).toBeNull();
    expect(puts().filter((r) => r.status >= 200 && r.status < 300)).toHaveLength(2);
    expect(h.sync.queue.size).toBe(0);
  });

  it("Bestand ohne gemerkten cTag (0.1.103): umbenennen und speichern in einem Zug", async () => {
    const { h, id, lokal, file } = await start();
    h.store.applyExternal((d) => { delete d.files.find((f) => f.id === id)!.graph!.extra!.cTag; });
    await h.change((d) => {
      renameNode(d, id, "Stand.txt");
      saveText(d, id, "eigen");
    });
    for (let i = 0; i < 6 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(file.name).toBe("Stand.txt");
    expect(file.content).toBe(b64("eigen"));
    expect(lokal().graph?.conflict ?? null).toBeNull();
    expect(h.sync.queue.size).toBe(0);
  });

  for (const [fall, name, minuten, haelt] of [
    ["Office-Datei, SharePoint ändert sie gleich nach meinem Upload selbst: das nächste Speichern geht durch", "Bericht.docx", 0, false],
    ["Office-Datei, ich selbst ändere sie 10 Minuten später (Word, gleiches Konto): hält an", "Bericht.docx", 10, true],
    ["keine Office-Datei, gleich nach meinem Upload geändert (gleiches Konto): hält an", "Probe.txt", 0, true],
  ] as const) it(fall, async () => {
    const { h, id, lokal, file } = await start(name);
    await h.change((d) => saveText(d, id, "eins"));
    expect(file.content).toBe(b64("eins"));
    // neuer Inhalt und neue Fassung, Bearbeiter bleibt der Hochladende
    const ich = h.store.getState().people.find((p) => p.id === h.store.getState().me)!.graph!.id;
    const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.get(file.id) === file)!;
    const hoch = file.lastModifiedDateTime;
    putFile(drive, file.parentId!, file.name, b64("eins nachbearbeitet"), "text/plain", ich);
    file.lastModifiedDateTime = new Date(Date.parse(hoch!) + minuten * 60_000 + 1_000).toISOString();
    await h.change((d) => saveText(d, id, "zwei"));
    expect(file.content).toBe(b64(haelt ? "eins nachbearbeitet" : "zwei"));
    expect(!!lokal().graph?.conflict).toBe(haelt);
  });

  it("Gegenprobe: ein Kollege ändert nach meinem Upload, mein nächstes Speichern hält an", async () => {
    const { h, id, lokal, file, fremd } = await start();
    await h.change((d) => saveText(d, id, "eins"));
    fremd();
    await h.change((d) => saveText(d, id, "zwei"));
    expect(file.content).toBe(b64("fremd"));
    expect(lokal().graph?.conflict).toBeTruthy();
  });
});

describe("gleichzeitiges Umbenennen (#434)", () => {
  it.each(["offline", "vor PATCH"])("behält den Namen des Kollegen bei Änderung %s", async (fall) => {
    const { h, id, file, lokal, weiter } = await start();
    const path = new RegExp(`/items/${file.id}$`);
    const vorher = itemETag(file);
    const fremd = () => {
      file.name = "Kollege.txt";
      file.version++;
      return false;
    };
    if (fall === "offline") h.mock.inject({ method: "PATCH", path, status: 0 });
    else h.mock.inject({ method: "PATCH", path, status: 500, when: fremd });
    await h.change((d) => { renameNode(d, id, "Mein Name.txt"); });
    if (fall === "offline") {
      h.mock.clearInjections();
      fremd();
      await weiter();
    }
    expect(file.name).toBe("Kollege.txt");
    expect(lokal().graph?.conflict).toBeTruthy();
    expect(h.sync.queue.size).toBe(0);
    if (fall === "vor PATCH") expect(h.mock.allRequests().find((r) => r.method === "PATCH" && path.test(r.path))?.headers["if-match"]).toBe(vorher);
  });
});
