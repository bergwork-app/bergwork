// Vertragstest „neue Fassung einer Datei schneller sehen“ (#198, Rückmeldung 25.11.2026: die neue Fassung einer PDF kam
// beim anderen Gerät erst sehr spät an;
// interne Notiz file-newer-in-cloud-198). Ein Kollege speichert eine Datei im Projektordner: der Ablage-Puls
// (Delta der Hauptablage, ohne Pfad wie Graph) hält Änderungszeit, Größe und wer fest – „Öffnen“ bietet dann die
// Online-Fassung an (platform/filesync.test.ts). Nichts davon schreibt in den Ordner.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { clearCloudVersions, cloudVersionOf } from "../domain/cloud-version";
import type { FileNode, State } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { b64, putFile, type MockDrive, type MockDriveItem } from "./mock/store";

type H = Awaited<ReturnType<typeof harness>>;
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

afterAll(() => dumpRequests());
afterEach(() => clearCloudVersions());

function folder(h: H, rx: RegExp): { drive: MockDrive; item: MockDriveItem } {
  for (const d of h.mock.tenant.drives.values())
    for (const it of d.items.values()) {
      const parts: string[] = [];
      for (let cur: MockDriveItem | undefined = it; cur; cur = cur.parentId ? d.items.get(cur.parentId) : undefined) parts.unshift(cur.name);
      if (it.folder && rx.test(parts.join("/"))) return { drive: d, item: it };
    }
  throw new Error(`nicht gefunden: ${rx}`);
}
const uidOf = (h: H, address: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const rootOf = (h: H) => h.store.getState().fileRoots.find((r) => r.kind === "project" && r.projectId === P)!;
/** Dateiknoten, wie ihn das Einlesen der Platte anlegt (Pfad relativ zur Projektablage) */
function nodes(h: H, rel: string): { s: State; node: FileNode } {
  const s = h.store.getState();
  const segs = rel.split("/");
  const list: FileNode[] = [];
  let parentId: string | null = null;
  segs.forEach((name, i) => {
    const n: FileNode = { id: `n-${i}`, rootId: rootOf(h).id, parentId, name, kind: i === segs.length - 1 ? "file" : "folder", createdAt: "", modifiedAt: "", modifiedBy: "" };
    list.push(n);
    parentId = n.id;
  });
  return { s: { ...s, files: list }, node: list.at(-1)! };
}

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  await martin.sync.pulseNow!();
  return { florian, martin };
}

describe("Ablage-Puls: geänderte Dateien in Projektordnern (#198)", () => {
  it("Kollege speichert eine PDF: Änderungszeit, Größe und wer stehen nach einem Puls fest – ohne vollen Abgleich, ohne zu schreiben", async () => {
    const { martin } = await team();
    const { drive, item: project } = folder(martin, /Teilung Uferbogen 12$/);
    const saved = "2026-11-25T16:58:00.000Z";
    const pdf = putFile(drive, project.id, "Lageplan.pdf", b64("%PDF-1.7 neu"), "application/pdf", uidOf(martin, FLORIAN));
    pdf.fileModified = saved;
    const lastSync = martin.store.getState().graph?.lastSync;
    martin.mock.clearRequests();
    await martin.sync.pulseNow!();
    const { s, node } = nodes(martin, "Lageplan.pdf");
    const v = cloudVersionOf(s, node)!;
    expect(v, "festgehalten").toBeTruthy();
    expect(v.modifiedAt, "Änderungszeit der Datei (fileSystemInfo), nicht die des Hochladens").toBe(saved);
    expect(v.size).toBe(12);
    expect(v.by).toBeTruthy();
    expect(v.webUrl).toContain("Lageplan.pdf");
    expect(martin.store.getState().graph?.lastSync, "kein voller Abgleich").toBe(lastSync);
    expect(martin.mock.requests.filter((r) => r.method !== "GET" && r.path !== "/$batch"), "nichts geschrieben").toEqual([]);
    expect(martin.mock.violations ?? []).toEqual([]);
  });

  it("Unterordner: Pfad über die Ordner-ID, einmal gelesen und gemerkt", async () => {
    const { martin } = await team();
    const { drive, item: project } = folder(martin, /Teilung Uferbogen 12$/);
    const sub: MockDriveItem = { id: "it-plaene", name: "Pläne", parentId: project.id, folder: true, version: 1, createdDateTime: "2026-11-25T10:00:00Z", lastModifiedDateTime: "2026-11-25T10:00:00Z" };
    drive.items.set(sub.id, sub);
    await martin.sync.pulseNow!();
    putFile(drive, sub.id, "Höhenplan.pdf", b64("%PDF a"), "application/pdf", uidOf(martin, FLORIAN));
    martin.mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(cloudVersionOf(...(Object.values(nodes(martin, "Pläne/Höhenplan.pdf")) as [State, FileNode]))).toBeTruthy();
    const itemReads = () => martin.mock.requests.filter((r) => /^\/drives\/[^/]+\/items\/[^/?]+\?/.test(r.path)).length;
    const reads = itemReads();
    putFile(drive, sub.id, "Querprofil.pdf", b64("%PDF b"), "application/pdf", uidOf(martin, FLORIAN));
    await martin.sync.pulseNow!();
    expect(cloudVersionOf(...(Object.values(nodes(martin, "Pläne/Querprofil.pdf")) as [State, FileNode]))).toBeTruthy();
    expect(itemReads(), "Ordnerpfad gemerkt").toBe(reads);
  });

  it("Bergwork-Dateien (.bergwork) und Dateien außerhalb der Projektordner zählen nicht", async () => {
    const { martin } = await team();
    const { drive, item: project } = folder(martin, /Teilung Uferbogen 12$/);
    const { item: bw } = folder(martin, /Teilung Uferbogen 12\/\.bergwork$/);
    putFile(drive, bw.id, "notiz.json", b64("{}"), "application/json", uidOf(martin, FLORIAN));
    putFile(drive, project.parentId!, "Liste.xlsx", b64("x"), "application/octet-stream", uidOf(martin, FLORIAN));
    await martin.sync.pulseNow!();
    expect(cloudVersionOf(...(Object.values(nodes(martin, ".bergwork/notiz.json")) as [State, FileNode]))).toBeUndefined();
    // dieselbe Bibliothek, aber neben den Projektordnern (Hauptablage selbst)
    const s = martin.store.getState();
    const storage = rootOf(martin).storage!;
    const main = { id: "root:neben", kind: "company" as const, label: "", storage: { ...storage, path: storage.path.split("/").slice(0, -1).join("/") } };
    const outside: FileNode = { id: "x", rootId: main.id, parentId: null, name: "Liste.xlsx", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "" };
    expect(cloudVersionOf({ ...s, fileRoots: [...s.fileRoots, main] }, outside)).toBeUndefined();
    // Gegenprobe: im Projektordner gespeichert, zählt es
    putFile(drive, project.id, "Liste.xlsx", b64("y"), "application/octet-stream", uidOf(martin, FLORIAN));
    await martin.sync.pulseNow!();
    expect(cloudVersionOf(...(Object.values(nodes(martin, "Liste.xlsx")) as [State, FileNode]))).toBeTruthy();
  });
});
