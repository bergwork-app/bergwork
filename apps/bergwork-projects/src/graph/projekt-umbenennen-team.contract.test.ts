// Vertragstest Projekt umbenennen im Team (#281, Rückmeldung 30.11.2026: Umbenennen eines Projekts lässt den alten
// Ordner stehen). Zwei Personen am selben Mock: A (Konto Alex) benennt um, B (Konto Tobias)
// übernimmt den Namen beim Abgleich. Danach gibt es in Microsoft 365 genau einen Projektordner – derselbe, mit
// neuem Namen und allen Dateien. Das zweite Gerät benennt weder den Ordner noch den gemeinsamen Plan noch einmal um
// (Rückmeldung 26.11.: auf dem zweiten Gerät lief nach dem Übernehmen ebenfalls `project.rename`). Die Platte (OneDrive auf
// beiden PCs) prüft platform/projektordner-umbenennen.test.ts.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { instantiate } from "../domain/templates";
import { renameProject } from "../domain/naming";
import { onAppLog, kurz } from "../platform/applog";
import { b64, putFile } from "./mock/store";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const PERSON_A = mail("u-alex");
const PERSON_B = mail("u-tobias");
const P = "p-umbenannt-team";
const LINKS = { outlook: "owner" as const, sharedMailbox: false, channel: false, notes: "none" as const };

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));
afterAll(() => dumpRequests());

describe("Projekt umbenennen im Team (#281)", () => {
  it("A benennt um, B übernimmt: ein Ordner mit neuem Namen und allen Dateien, kein zweites Umbenennen", async () => {
    const a = await harness({ user: PERSON_A });
    await a.pull();
    await a.change((d) => void instantiate(d, { id: P, templateId: null, name: "Uferstraße", number: "26-090", ownerId: d.me, links: LINKS }));
    await flushAll(a);
    expect(a.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const extra = a.store.getState().projects.find((p) => p.id === P)!.graph!.extra!;
    const drive = a.mock.tenant.drives.get(extra.driveId!)!;
    const folderId = extra.folderId!;
    const parentId = drive.items.get(folderId)!.parentId;
    putFile(drive, folderId, "Lageplan.pdf", b64("%PDF-1"), "application/pdf");
    putFile(drive, folderId, "Angebot.xlsx", b64("xlsx"), "application/vnd.ms-excel");

    const b = await harness({ mock: a.mock, user: PERSON_B });
    await b.pull();
    await flushAll(b);
    expect(b.store.getState().projects.find((p) => p.id === P)?.name).toBe("Uferstraße");

    // A benennt in der App um
    await a.change((d) => expect(renameProject(d, P, "Uferstraße Nord")).toBeNull());
    await flushAll(a);
    expect(a.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect(log).toContainEqual(`info [schreiben] Projektordner ${kurz(P)}: umbenannt; Plan umbenannt`);

    // B übernimmt den Namen beim Abgleich
    a.mock.clearRequests();
    await b.pull();
    await flushAll(b);
    expect(b.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const fp = b.store.getState().projects.find((p) => p.id === P)!;
    expect(fp.name).toBe("Uferstraße Nord");
    expect(b.store.getState().fileRoots.find((r) => r.id === `root:${P}`)!.storage!.path.split("/").pop()).toBe("Uferstraße Nord");
    const patches = a.mock.requests.filter((r) => r.method === "PATCH");
    expect(patches.filter((r) => /\/drives\/.+\/items\/[^/:]+$/.test(r.path)), "Ordner nicht noch einmal umbenannt").toEqual([]);
    expect(patches.filter((r) => /\/planner\/plans\//.test(r.path)), "gemeinsamer Plan heißt schon so").toEqual([]);
    expect(log).toContainEqual(`info [schreiben] Projektordner ${kurz(P)}: übernommen, nicht angefasst; Plan hieß schon so`);

    // genau ein Projektordner in der Hauptablage, derselbe wie vorher, mit allen Dateien
    const siblings = [...drive.items.values()].filter((i) => i.parentId === parentId && i.folder && i.name.startsWith("Uferstraße"));
    expect(siblings.map((i) => [i.id, i.name])).toEqual([[folderId, "Uferstraße Nord"]]);
    const inside = [...drive.items.values()].filter((i) => i.parentId === folderId).map((i) => i.name);
    expect(inside).toEqual(expect.arrayContaining(["Lageplan.pdf", "Angebot.xlsx"]));
    const plan = [...a.mock.tenant.plans.values()].find((x) => x.id === extra.planId)!;
    expect(plan.title).toBe("Uferstraße Nord");

    // beide lesen noch einmal: nichts kommt zurück, nichts wird noch einmal geschrieben
    a.mock.clearRequests();
    for (const h of [a, b]) {
      await h.pull();
      await flushAll(h);
      expect(h.store.getState().projects.find((p) => p.id === P)!.name).toBe("Uferstraße Nord");
    }
    expect(a.mock.requests.filter((r) => r.method === "PATCH" && /\/drives\/|\/planner\/plans\//.test(r.path))).toEqual([]);
    expect([...drive.items.values()].filter((i) => i.parentId === parentId && i.folder && i.name.startsWith("Uferstraße")).length).toBe(1);
  });

  it("Protokoll ohne Namen", () => {
    for (const l of log.filter((x) => x.includes("Projektordner"))) for (const n of ["Uferstraße", "Lageplan", "Angebot"]) expect(l, l).not.toContain(n);
  });
});
