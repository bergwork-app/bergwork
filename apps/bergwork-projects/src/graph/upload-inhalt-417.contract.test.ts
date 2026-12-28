// #417: Auch zwei verschiedene Anhänge können denselben Namen und dieselbe Größe haben.
import { afterEach, describe, expect, it } from "vitest";
import { createFile } from "../domain/files";
import { __resetResumed, markResumed } from "../domain/resume";
import { b64, driveChild, putFile } from "./mock/store";
import { harness } from "./testing";

afterEach(__resetResumed);
const NAME = "Plan.txt";
const ZWEI = "Plan (2).txt";
const PUT = /\/Plan.*txt:\/content/;

async function start(weg: "Online" | "Schreibschutz", inhalt = "Alt", neu = "Neu") {
  const h = await harness(weg === "Online" ? { onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.projectId === "p-sonnenhain").map((r) => r.id)) } : { localSync: () => new Set<string>() });
  await h.pull();
  const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain" && r.graph)!;
  const parent = root.graph!.id;
  const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.has(parent))!;
  const alt = putFile(drive, parent, NAME, b64(inhalt), "text/plain");
  const online = (name: string) => driveChild(drive, parent, name);
  let id = "";
  const hochladen = (art: "Anhang" | "Wiederholung" | "Datei") => h.change((d) => {
    const f = createFile(d, { rootId: root.id, parentId: null, name: NAME, content: { type: "text", text: neu } });
    expect(f.name).toBe(NAME);
    id = f.id;
    if (weg === "Schreibschutz") Object.assign(f, { cloudFirst: true, onlineAbgelegt: true });
    if (art === "Anhang") f.sourceMailId = "mail-probe";
    if (art === "Wiederholung") markResumed([id]);
  });
  const lokal = () => h.store.getState().files.find((f) => f.id === id)!;
  const weiter = async () => {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  };
  return { h, alt, online, lokal, hochladen, weiter };
}

describe("Upload nach Namenskollision", () => {
  it.each(["Online", "Schreibschutz"] as const)("%s – Anhang gleich groß, anderer Inhalt bleibt daneben", async (weg) => {
    const { online, lokal, hochladen } = await start(weg);
    await hochladen("Anhang");
    expect(online(NAME)?.content).toBe(b64("Alt"));
    expect(online(ZWEI)?.content).toBe(b64("Neu"));
    expect(lokal()).toMatchObject({ name: ZWEI, graph: { id: online(ZWEI)!.id } });
  });

  it.each(["Online", "Schreibschutz"] as const)("%s – gleicher Anhang, vorhandene Datei übernommen", async (weg) => {
    const { alt, online, lokal, hochladen } = await start(weg, "Neu");
    await hochladen("Anhang");
    expect(lokal().graph?.id).toBe(alt.id);
    expect(online(ZWEI)).toBeUndefined();
  });

  it.each(["Online", "Schreibschutz"] as const)("%s – Antwort auf (2) verloren, keine fremde Datei übernommen und keine dritte angelegt", async (weg) => {
    const { h, online, lokal, hochladen, weiter } = await start(weg);
    h.mock.inject({ method: "PUT", path: /\/Plan.*2.*txt:\/content/, status: 0, after: true });
    await hochladen("Datei");
    expect(online(ZWEI)?.content).toBe(b64("Neu"));
    expect(h.sync.queue.ops.find((o) => o.kind === "file.upload")?.unknown).toBe(true);
    await weiter();
    expect(lokal().graph?.id).toBe(online(ZWEI)!.id);
    expect(online(NAME)?.content).toBe(b64("Alt"));
    expect(online("Plan (3).txt")).toBeUndefined();
  });

  it("wiederholter Automationslauf findet die eigenen Bytes auch unter (2)", async () => {
    const { h, online, lokal, hochladen, weiter } = await start("Online");
    h.mock.inject({ method: "PUT", path: /\/Plan.*2.*txt:\/content/, status: 0, after: true });
    await hochladen("Wiederholung");
    const op = h.sync.queue.ops.find((o) => o.kind === "file.upload")!;
    delete op.unknown; // Lauf neu gestartet, der Merker des ersten Auftrags fehlt
    await weiter();
    expect(lokal().graph?.id).toBe(online(ZWEI)!.id);
    expect(online("Plan (3).txt")).toBeUndefined();
  });

  it("Upload-Sitzung: selbst bei einem einzigen anderen Byte beide Anhänge behalten", async () => {
    const anfang = "a".repeat(4 * 1024 * 1024);
    const { h, online, hochladen } = await start("Schreibschutz", anfang + "1", anfang + "2");
    await hochladen("Anhang");
    expect(h.mock.allRequests().some((r) => r.path.includes("createUploadSession") && r.status === 409)).toBe(true);
    expect(online(NAME)?.content === b64(anfang + "1")).toBe(true);
    expect(online(ZWEI)?.content === b64(anfang + "2")).toBe(true);
  });

  it("kein Leserecht für die Bytes: vorsichtshalber separat ablegen", async () => {
    const { h, online, hochladen } = await start("Schreibschutz");
    h.mock.inject({ method: "GET", path: /\/content$/, status: 403 });
    await hochladen("Anhang");
    expect(online(ZWEI)?.content).toBe(b64("Neu"));
    expect(online(NAME)?.content).toBe(b64("Alt"));
  });

  it("Verbindung vor dem Upload weg, fremder Inhalt gleicher Größe bleibt", async () => {
    const { h, online, hochladen, weiter } = await start("Online");
    h.mock.inject({ method: "PUT", path: PUT, status: 0 });
    await hochladen("Datei");
    expect(online(ZWEI)).toBeUndefined();
    await weiter();
    expect(online(NAME)?.content).toBe(b64("Alt"));
    expect(online(ZWEI)?.content).toBe(b64("Neu"));
  });
});
