import { afterAll, afterEach, describe, expect, it } from "vitest";
import { renameProject } from "../domain/naming";
import { seed } from "../domain/seed";
import { instantiate } from "../domain/templates";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import { b64, drivePath, itemETag, putFile, unb64 } from "./mock/store";
import { dumpRequests, harness, type Harness } from "./testing";

const id = "p-talweg";
const neu = "Talweg West";
const fremd = "Talweg Ost";
const projekt = (h: Harness) => h.store.getState().projects.find((p) => p.id === id)!;
const leeren = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i++) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
  expect(h.sync.queue.ops.map((o) => [o.kind, o.error])).toEqual([]);
};

async function start(name = "Talweg") {
  const netz = { aus: false };
  const a = await harness({
    wrapFetch: (f) => async (input, init) => {
      if (netz.aus) throw new TypeError("Failed to fetch");
      return f(input, init);
    },
  });
  await a.change((s) => void instantiate(s, { id, templateId: null, name, number: "437", ownerId: s.me }));
  await leeren(a);
  const x = projekt(a).graph!.extra!;
  const drive = a.mock.tenant.drives.get(x.driveId!)!;
  const ordner = drive.items.get(x.folderId!)!;
  const datei = drivePath(drive, ordner.id, ".bergwork/projekt.json")!;
  const lesen = () => JSON.parse(unb64(datei.content!));
  const plan = a.mock.tenant.plans.get(x.planId!);
  return { a, netz, ordner, lesen, plan, datei, drive };
}

afterEach(() => {
  resetHinweise();
  resetAuftragHinweise();
});
afterAll(() => dumpRequests());

describe("Parallele Projektänderungen (#437)", () => {
  it("alte Bezeichnung mit einem Zeichen, das der Ordner nicht haben darf, lässt sich umbenennen", async () => {
    const { a, ordner } = await start("Talweg: Nord");
    expect(ordner.name).not.toBe("Talweg: Nord");
    await a.change((s) => expect(renameProject(s, id, neu)).toBeNull());
    await leeren(a);
    expect(ordner.name).toBe(neu);
    expect(projekt(a).graph?.conflict).toBeUndefined();
  });

  for (const offline of [false, true]) {
    const weg = offline ? "nach Offline" : "online";
    it(`${weg} – zwei Geräte ändern Name und Nummer`, async () => {
      const { a, netz, ordner, lesen, plan } = await start();
      const b = await harness({ mock: a.mock, user: seed().people.find((u) => u.id === "u-tobias")!.email });
      expect(projekt(b).name).toBe("Talweg");
      netz.aus = offline;
      const meins = () => a.store.mutate("Ändern", (s) => {
        expect(renameProject(s, id, neu)).toBeNull();
        s.projects.find((p) => p.id === id)!.number = "438";
      });
      if (offline) {
        meins();
        await a.sync.flush();
        expect(a.sync.queue.size).toBeGreaterThan(0);
      }
      await b.change((s) => {
        expect(renameProject(s, id, fremd)).toBeNull();
        s.projects.find((p) => p.id === id)!.number = "439";
      });
      await leeren(b);
      expect(lesen()).toMatchObject({ name: fremd, number: "439" });
      expect(ordner.name).toBe(fremd);
      if (!offline) meins();
      netz.aus = false;
      await leeren(a);
      await a.pull();
      expect(a.store.getState().sync.some((e) => e.text.includes(neu))).toBe(true);
      expect.soft(lesen()).toMatchObject({ name: fremd, number: "439" });
      expect.soft(ordner.name).toBe(fremd);
      expect.soft(plan?.title).toBe(fremd);
      expect.soft(projekt(a)).toMatchObject({ name: fremd, number: "439" });
      expect(Object.values(projekt(a).conflicts?.name ?? {}).map((c) => c.value)).toContain(neu);
      expect(Object.values(projekt(a).conflicts?.number ?? {}).map((c) => c.value)).toContain("438");
    });

    it(`${weg} – nur die Projektdatei geändert wie im Klickdurchlauf`, async () => {
      const { a, netz, lesen, datei, drive } = await start();
      netz.aus = offline;
      a.store.mutate("Ändern", (s) => void expect(renameProject(s, id, neu)).toBeNull());
      if (offline) await a.sync.flush();
      putFile(drive, datei.parentId!, datei.name, b64(JSON.stringify({ ...lesen(), name: fremd })), "application/json");
      netz.aus = false;
      await leeren(a);
      await a.pull();
      expect(lesen().name).toBe(fremd);
      expect(Object.values(projekt(a).conflicts?.name ?? {}).map((c) => c.value)).toContain(neu);
    });
  }

  it("die Projektdatei überholt die noch ausstehende Umbenennung nach Offline nicht", async () => {
    const { a, netz, lesen, ordner } = await start();
    netz.aus = true;
    await a.change((s) => void expect(renameProject(s, id, neu)).toBeNull());
    netz.aus = false;
    a.sync.queue.ops.find((o) => o.kind === "project.rename")!.nextAt = Number.MAX_SAFE_INTEGER;
    await a.sync.flush();
    expect(lesen().name).toBe("Talweg");
    await leeren(a);
    expect(ordner.name).toBe(neu);
    expect(lesen().name).toBe(neu);
    expect(projekt(a).conflicts?.name).toBeUndefined();
  });

  it("derselbe Zielname und ein anderer Ordnerstand sind kein Namenskonflikt", async () => {
    const { a, ordner, lesen } = await start();
    ordner.version++;
    await a.change((s) => void expect(renameProject(s, id, neu)).toBeNull());
    await leeren(a);
    expect(ordner.name).toBe(neu);
    expect(lesen().name).toBe(neu);
    a.mock.clearRequests();
    ordner.name = fremd;
    ordner.version++;
    await a.change((s) => void expect(renameProject(s, id, fremd)).toBeNull());
    await leeren(a);
    expect(lesen().name).toBe(fremd);
    expect(a.mock.requests.filter((r) => r.method === "PATCH" && r.path.endsWith(`/items/${ordner.id}`))).toHaveLength(0);
    expect(a.store.getState().sync.some((e) => e.text.includes(fremd))).toBe(false);
  });

  it.each(["vorher", "beim PATCH"])("Explorer ändert nur den Ordner %s", async (wann) => {
    const { a, ordner, lesen } = await start();
    const path = new RegExp(`/items/${ordner.id}$`);
    const vorher = itemETag(ordner);
    const ändern = () => {
      ordner.name = fremd;
      ordner.version++;
      return false;
    };
    if (wann === "vorher") ändern();
    else a.mock.inject({ method: "PATCH", path, status: 500, when: ändern });
    await a.change((s) => void expect(renameProject(s, id, neu)).toBeNull());
    await leeren(a);
    const patches = a.mock.allRequests().filter((r) => r.method === "PATCH" && path.test(r.path));
    expect(patches).toHaveLength(wann === "vorher" ? 0 : 1);
    if (wann === "beim PATCH") {
      expect(patches[0]!.headers["if-match"]).toBe(vorher);
      expect(patches[0]!.status).toBe(412);
    }
    expect.soft(ordner.name).toBe(fremd);
    expect.soft(lesen().name).toBe(fremd);
    expect(getHinweise().some((h) => h.key.includes(":clash") && h.refs?.includes(id))).toBe(true);
    expect(a.store.getState().sync.some((e) => e.text.includes(neu))).toBe(true);
    await a.pull();
    expect(projekt(a).name).toBe(fremd);
  });
});
