// Vertragstest „geteilte Dateien von Hand geändert“ (Rückmeldung 24.11.2026: die Projektdateien sollen vollständig über
// die Oberfläche änderbar sein und Handänderungen vertragen; interne Notiz dateien-von-hand). Jemand ändert eine Bergwork-Datei im Explorer, im
// Texteditor oder in SharePoint: gültige Änderungen gelten je Eintrag, Unbekanntes bleibt, eine kaputte oder leere Datei
// wird nie überschrieben (Hinweis mit „Letzte gültige Fassung wiederherstellen“), falsche Typen bringen die App nicht
// zum Absturz.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { projectDetail } from "../domain/api-views";
import { getHinweise, resetHinweise, type Hinweis } from "../platform/hinweise";
import { dumpRequests, harness } from "./testing";
import { b64, putFile, type MockDrive, type MockDriveItem } from "./mock/store";

type H = Awaited<ReturnType<typeof harness>>;
const people = seed().people;
const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";
const PROJECT = /Teilung Uferbogen 12\/\.bergwork\/projekt\.json$/;
const SETUP = /^root\/\.bergwork\/einrichtung\.json$/;
const PERSONAL = /Apps\/Bergwork Projects\/einstellungen\.json$/;
const TIME = /Apps\/Bergwork Projects\/zeiten\.json$/;
const TEAM = /Teilung Uferbogen 12\/\.bergwork\/projekt-team\.json$/;

afterAll(() => dumpRequests());
beforeEach(() => resetHinweise());

const utf8 = (s: string) => new TextEncoder().encode(s);
const utf16le = (s: string) => {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < s.length; i += 1) {
    out[2 + i * 2] = s.charCodeAt(i) & 0xff;
    out[3 + i * 2] = s.charCodeAt(i) >> 8;
  }
  return out;
};
const raw = (item: MockDriveItem) => Uint8Array.from(atob(item.content ?? ""), (c) => c.charCodeAt(0));
const text = (item: MockDriveItem) => new TextDecoder().decode(raw(item));
const json = (item: MockDriveItem) => JSON.parse(text(item).replace(/^﻿/, "")) as Record<string, any>;

function find(h: H, rx: RegExp): { drive: MockDrive; item: MockDriveItem } {
  for (const d of h.mock.tenant.drives.values())
    for (const it of d.items.values()) {
      const parts: string[] = [];
      let cur: MockDriveItem | undefined = it;
      while (cur) {
        parts.unshift(cur.name);
        cur = cur.parentId ? d.items.get(cur.parentId) : undefined;
      }
      if (rx.test(parts.join("/"))) return { drive: d, item: it };
    }
  throw new Error(`nicht gefunden: ${rx}`);
}
/** von Hand speichern (wie der Editor bzw. der OneDrive-Client: neue Fassung im Versionsverlauf) */
function save(h: H, rx: RegExp, bytes: Uint8Array) {
  const { item } = find(h, rx);
  item.history = [...(item.history ?? []), { version: item.version, content: item.content, lastModifiedDateTime: item.lastModifiedDateTime, lastModifiedBy: item.lastModifiedBy }];
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  item.content = btoa(bin);
  item.version += 1;
  item.lastModifiedDateTime = new Date(Date.now() + item.version).toISOString();
}
const edit = (h: H, rx: RegExp, fn: (d: Record<string, any>) => void) => {
  const d = json(find(h, rx).item);
  fn(d);
  save(h, rx, utf8(JSON.stringify(d, null, 2)));
};
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const project = (h: H) => h.store.getState().projects.find((p) => p.id === P)!;
const fileHint = (): Hinweis | undefined => getHinweise().find((x) => x.key.startsWith("datei:"));
/** alle Ansichten eines Projekts lassen sich bauen (die Oberfläche stürzt nicht ab) */
const viewsOk = (h: H) => {
  const s = h.store.getState();
  for (const p of s.projects) projectDetail(s, p);
};
let n = 0;
const changeBudget = (h: H) => h.change((d) => void (d.projects.find((p) => p.id === P)!.budget = { amount: 1000 + ++n }));

describe("projekt.json von Hand geändert", () => {
  it("gültige Änderung gilt und bleibt beim nächsten Speichern; unbekanntes Feld bleibt; ohne `format` gilt Format 1", async () => {
    const h = await harness({ user: TOBIAS });
    edit(h, PROJECT, (d) => {
      d.costCenter = "KST-HAND";
      d.vonHand = { notiz: "bleibt" };
      delete d.format;
    });
    await h.pull();
    expect(project(h).costCenter).toBe("KST-HAND");
    await changeBudget(h);
    await flushAll(h);
    const after = json(find(h, PROJECT).item);
    expect(after).toMatchObject({ costCenter: "KST-HAND", vonHand: { notiz: "bleibt" }, budget: { amount: 1000 + n } });
    expect(fileHint()).toBeUndefined();
  });

  it("Feld gelöscht bzw. falscher Typ: der bekannte Wert bleibt, Rest gilt, Hinweis nennt das Feld, kein Absturz", async () => {
    const h = await harness({ user: TOBIAS });
    const vars = project(h).variables.length;
    const members = [...project(h).memberIds];
    edit(h, PROJECT, (d) => {
      delete d.variables;
      d.memberIds = "alle";
      d.costCenter = "KST-2";
      d.roles = [...d.roles, "kaputt"];
    });
    await h.pull();
    expect(project(h).variables).toHaveLength(vars);
    expect(project(h).memberIds).toEqual(members);
    expect(project(h).costCenter).toBe("KST-2");
    expect(project(h).roles.every((r) => typeof r === "object")).toBe(true);
    expect(() => viewsOk(h)).not.toThrow();
    const hint = fileHint()!;
    expect(hint.schwere).toBe("warnung");
    expect(hint.warum).toMatch(/memberIds/);
    expect(hint.warum).toMatch(/variables/);
    // Speichern überschreibt die Handänderung nicht still
    await changeBudget(h);
    await flushAll(h);
    expect(json(find(h, PROJECT).item).memberIds).toBe("alle");
  });

  it("Variablenwert als Zahl: gilt als Text", async () => {
    const h = await harness({ user: TOBIAS });
    edit(h, PROJECT, (d) => void (d.variables[0].value = 42));
    await h.pull();
    expect(project(h).variables[0]!.value).toBe("42");
  });

  for (const [kind, bytes] of [
    ["kaputtes JSON (Komma fehlt)", (t: string) => utf8(JSON.stringify(JSON.parse(t), null, 2).replace(/,\n/, "\n"))],
    ["leere Datei", () => new Uint8Array()],
    ["kein Objekt", () => utf8("[1, 2]")],
  ] as const)
    it(`${kind}: nie überschrieben, nie geleert, bekannter Stand bleibt, Hinweis mit Wiederherstellen; eigene Änderung wartet`, async () => {
      const h = await harness({ user: TOBIAS });
      const before = JSON.stringify(project(h).variables);
      save(h, PROJECT, bytes(text(find(h, PROJECT).item)));
      const broken = find(h, PROJECT).item.content;
      await h.pull();
      expect(JSON.stringify(project(h).variables)).toBe(before);
      expect(() => viewsOk(h)).not.toThrow();
      const hint = fileHint()!;
      expect(hint.schwere).toBe("fehler");
      expect(hint.was).toMatch(/Uferbogen/);
      expect(hint.ziel?.webUrl).toBeTruthy();
      expect(hint.aktionen?.map((a) => a.label)).toContain("Letzte gültige Fassung wiederherstellen");
      await changeBudget(h);
      await flushAll(h);
      expect(find(h, PROJECT).item.content).toBe(broken);
      expect(h.sync.queue.size).toBeGreaterThan(0);
      // Wiederherstellen: jüngste gültige Fassung aus dem Versionsverlauf, dann geht die wartende Änderung durch
      const { item, drive } = find(h, PROJECT);
      const r = await h.sync.restoreDoc({ file: "projekt.json", label: "x", driveId: drive.id, itemId: item.id });
      expect(r).toBeTruthy();
      await flushAll(h);
      const after = json(find(h, PROJECT).item);
      expect(JSON.stringify(after.variables)).toBe(before);
      expect(after.budget).toEqual({ amount: 1000 + n });
      expect(fileHint()).toBeUndefined();
    });

  it("kaputt, Mensch repariert im Editor: App liest sofort neu, Hinweis weg, wartende Änderung geschrieben", async () => {
    const h = await harness({ user: TOBIAS });
    const good = text(find(h, PROJECT).item);
    save(h, PROJECT, utf8(good.slice(0, 50)));
    await h.pull();
    await changeBudget(h);
    await flushAll(h);
    expect(fileHint()).toBeTruthy();
    save(h, PROJECT, utf8(JSON.stringify({ ...JSON.parse(good), costCenter: "REPARIERT" }, null, 2)));
    await h.sync.recheckDocs();
    await flushAll(h);
    // die eigene Änderung war unterwegs (lokal gewinnt bis zum Schreiben); danach gilt die zusammengeführte Datei
    await h.pull();
    expect(fileHint()).toBeUndefined();
    expect(project(h).costCenter).toBe("REPARIERT");
    expect(json(find(h, PROJECT).item)).toMatchObject({ costCenter: "REPARIERT", budget: { amount: 1000 + n } });
  });

  it("Datei gelöscht: wird aus dem bekannten Stand neu angelegt, nichts fehlt", async () => {
    const h = await harness({ user: TOBIAS });
    const before = json(find(h, PROJECT).item);
    const f = find(h, PROJECT);
    f.drive.items.delete(f.item.id);
    await h.pull();
    await changeBudget(h);
    await flushAll(h);
    const after = json(find(h, PROJECT).item);
    expect(after.variables).toEqual(before.variables);
    expect(after.memberIds).toEqual(before.memberIds);
  });

  it("UTF-8 mit BOM und UTF-16 (Windows-Editor): gilt; danach wieder UTF-8 ohne Verlust", async () => {
    for (const enc of ["bom", "utf16"] as const) {
      const h = await harness({ user: TOBIAS });
      const d = json(find(h, PROJECT).item);
      d.costCenter = `KST-${enc}-Grüße`;
      const t = JSON.stringify(d, null, 2);
      save(h, PROJECT, enc === "bom" ? new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(t)]) : utf16le(t));
      await h.pull();
      expect(project(h).costCenter).toBe(`KST-${enc}-Grüße`);
      expect(fileHint()).toBeUndefined();
      await changeBudget(h);
      await flushAll(h);
      const after = json(find(h, PROJECT).item);
      expect(after.costCenter).toBe(`KST-${enc}-Grüße`);
      expect(after.variables).toEqual(d.variables);
    }
  });

  it("gleichzeitig: App ändert, Mensch ändert vor dem Übertragen (412) – beides bleibt", async () => {
    const h = await harness({ user: TOBIAS });
    await changeBudget(h);
    edit(h, PROJECT, (d) => void (d.costCenter = "KST-MENSCH"));
    await flushAll(h);
    await h.pull();
    expect(json(find(h, PROJECT).item)).toMatchObject({ costCenter: "KST-MENSCH", budget: { amount: 1000 + n } });
    expect(project(h).costCenter).toBe("KST-MENSCH");
  });
});

describe("einrichtung.json von Hand geändert", () => {
  it("gültig gilt; Vorlagen mit falschem Typ: bekannte bleiben; kaputt: nie überschrieben", async () => {
    const h = await harness({ user: TOBIAS });
    edit(h, SETUP, (d) => void (d.setup.numberScheme = "HAND-{nnn}"));
    await h.pull();
    expect(h.store.getState().setup?.numberScheme).toBe("HAND-{nnn}");
    const templates = h.store.getState().templates.length;
    edit(h, SETUP, (d) => {
      d.templates = "keine";
      d.setup.projectDepth = "tief";
    });
    await h.pull();
    expect(h.store.getState().templates).toHaveLength(templates);
    expect(typeof h.store.getState().setup?.projectDepth).not.toBe("string");
    expect(fileHint()?.warum).toMatch(/templates/);
    save(h, SETUP, utf8("{ \"format\": 1, \"setup\": "));
    const broken = find(h, SETUP).item.content;
    await h.pull();
    expect(h.store.getState().templates).toHaveLength(templates);
    await h.change((d) => void (d.setup!.currency = "CHF"));
    await flushAll(h);
    expect(find(h, SETUP).item.content).toBe(broken);
    expect(fileHint()?.schwere).toBe("fehler");
  });
});

describe("einstellungen.json und zeiten.json von Hand geändert", () => {
  const personal = (h: H) => h.store.getState().personalSetup?.[h.store.getState().me];
  async function withFiles() {
    const h = await harness();
    await h.change((d) => {
      (d.personalSetup ??= {})[d.me] = { ...(d.personalSetup[d.me] as object), weekHours: 38, workDays: [1, 2, 3, 4, 5] } as never;
      d.work.push({ id: "w-hand", userId: d.me, start: "2026-11-02T07:00:00.000Z", end: "2026-11-02T11:00:00.000Z", closedBy: "out" });
    });
    await flushAll(h);
    return h;
  }

  it("einstellungen.json: gültig gilt, falscher Typ behält den bekannten Wert, kaputt wird nie überschrieben", async () => {
    const h = await withFiles();
    edit(h, PERSONAL, (d) => {
      d["setup.weekHours"] = 21;
      d["setup.workDays"] = "Mo-Fr";
    });
    await h.pull();
    expect(personal(h)?.weekHours).toBe(21);
    expect(personal(h)?.workDays).toEqual([1, 2, 3, 4, 5]);
    expect(fileHint()?.warum).toMatch(/setup\.workDays/);
    save(h, PERSONAL, utf8("{\"format\": 2,"));
    const broken = find(h, PERSONAL).item.content;
    await h.pull();
    await h.change((d) => void (d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, weekHours: 30 }));
    await flushAll(h);
    expect(find(h, PERSONAL).item.content).toBe(broken);
    expect(personal(h)?.weekHours).toBe(30);
  });

  it("zeiten.json: korrigierter abgeschlossener Abschnitt gilt und bleibt; falscher Typ: kein Absturz; kaputt: nie überschrieben", async () => {
    const h = await withFiles();
    edit(h, TIME, (d) => void (d.work.find((w: { id: string }) => w.id === "w-hand").end = "2026-11-02T12:00:00.000Z"));
    await h.pull();
    expect(h.store.getState().work.find((w) => w.id === "w-hand")?.end).toBe("2026-11-02T12:00:00.000Z");
    await h.change((d) => void d.work.push({ id: "w-app", userId: d.me, start: "2026-11-03T07:00:00.000Z", end: "2026-11-03T08:00:00.000Z", closedBy: "out" }));
    await flushAll(h);
    expect(json(find(h, TIME).item).work.find((w: { id: string }) => w.id === "w-hand").end).toBe("2026-11-02T12:00:00.000Z");
    edit(h, TIME, (d) => void (d.work = "viel"));
    await h.pull();
    expect(Array.isArray(h.store.getState().work)).toBe(true);
    expect(h.store.getState().work.some((w) => w.id === "w-hand")).toBe(true);
    save(h, TIME, new Uint8Array());
    await h.pull();
    await h.change((d) => void d.work.push({ id: "w-app2", userId: d.me, start: "2026-11-04T07:00:00.000Z", end: "2026-11-04T08:00:00.000Z", closedBy: "out" }));
    await flushAll(h);
    expect(find(h, TIME).item.content).toBe("");
    expect(fileHint()?.warum).toBe("Datei ist leer");
  });
});

describe("projekt-team.json von Hand kaputt", () => {
  it("Widerspruch eintragen baut die Datei nicht neu auf (Kontaktkarten gingen verloren)", async () => {
    const h = await harness({ user: TOBIAS });
    const { drive, item } = find(h, PROJECT);
    const card = { name: "Bauherr Hand", emails: ["bauherr@example.com"], phones: [] };
    putFile(drive, item.parentId!, "projekt-team.json", b64(JSON.stringify({ format: 1, contacts: { "c-hand": card } })), "application/json");
    await h.pull();
    expect(project(h).contactCards?.["c-hand"]).toEqual(card);
    save(h, TEAM, utf8('{"format": 1, "contacts": {'));
    const broken = find(h, TEAM).item.content;
    await h.pull();
    expect(project(h).contactCards?.["c-hand"]).toEqual(card);
    await h.change((d) => void (d.projects.find((p) => p.id === P)!.conflicts = { ownerId: { [d.me]: { value: "u-x", by: d.me, at: "2026-11-24T08:00:00.000Z" } } } as never));
    await flushAll(h);
    expect(find(h, TEAM).item.content).toBe(broken);
    expect(fileHint()?.schwere).toBe("fehler");
    expect(h.sync.queue.size).toBeGreaterThan(0);
  });
});
