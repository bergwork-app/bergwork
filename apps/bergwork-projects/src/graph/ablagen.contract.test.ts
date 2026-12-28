// Vertragstest Wahrheitsquellen Schritte 3, 4 und 11 (Rückmeldung 23.11.2026, interne Notiz wahrheitsquellen-plan):
// zwei Personen am selben Mock-Mandanten, Florians Büro wie in mitarbeiter-liste.contract.test.ts (Einrichtung in
// `Extern/Projekte` einer SharePoint-Bibliothek, Florian verwaltet sie).
// - Schritt 4: weitere Projektordner und eigener Ort der Unternehmensablage stehen in `.bergwork/ablagen.json` und
//   gelten für alle; gleichzeitige Einträge gehen nicht verloren; unbekannte Felder bleiben; kaputte oder neuere Dateien
//   werden nie überschrieben; ein selbst verbundener Ort wird nur vorgeschlagen.
// - Schritt 3: „Einzusortieren“ steht als Pfad in einrichtung.json, alte Knoten-IDs werden umgeschrieben.
// - Schritt 11: die Hauptablage gilt, wo die Einrichtung gefunden wurde (Ordner verschoben), nie mitten im Ablagewechsel.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { linkFolder, linkedRoots, unlinkFolder } from "../domain/folder-projects";
import { ABLAGEN_MIN_APP, revertCompanyStorage, shareCompanyStorage, shareLinked, uncStorage } from "../domain/ablagen";
import { intakeFolderIds, isIntakeFolder, setIntakeFolder } from "../domain/intake";
import { setupToDoc } from "./docs";
import { chooseAnchor } from "../domain/einrichtung";
import { forgetDrives } from "./ablage";
import { dumpRequests, harness } from "./testing";
import { b64, drivePath, putFile, unb64, type MockDrive, type MockDriveItem } from "./mock/store";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-alex");
const MARTIN = mail("u-jana");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const reqs = (h: H, method: string, rx: RegExp, from = 0) => h.mock.allRequests().slice(from).filter((r) => r.method === method && rx.test(r.path));
const userId = (h: H, address: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const ABLAGEN = /\.bergwork\/ablagen\.json/;

afterAll(() => dumpRequests());

async function office() {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN });
  const mock = florian.mock;
  const t = mock.tenant;
  const url = mock.seed.state.setup!.projectsStorage.url;
  const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
  const extern = drivePath(drive, drive.rootId, "Extern", true)!;
  const projects = drivePath(drive, drive.rootId, "Extern/Projekte", true)!;
  drivePath(drive, projects.id, "26-001 Neubau Meier", true);
  const doc = setupToDoc({ ...seed() })! as unknown as { setup: Record<string, unknown> };
  const { origin: _o, steward: _s, history: _h, teamId: _t, teamSource: _ts, ...legacy } = doc.setup;
  void [_o, _s, _h, _t, _ts];
  doc.setup = { ...legacy, projectsStorage: { kind: "sharepoint", site: "Projekte", library: "Dokumente", url, path: "Extern/Projekte" } };
  const own = t.drives.get(t.userDrives.get(userId(florian, FLORIAN))!)!;
  putFile(own, drivePath(own, own.rootId, "Apps/Bergwork Projects", true)!.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
  for (let i = 0; i < 3; i += 1) {
    await florian.pull();
    await flushAll(florian);
  }
  return { mock, drive, extern, projects, florian };
}

async function withMartin(o: Awaited<ReturnType<typeof office>>) {
  forgetDrives();
  const martin = await harness({ mock: o.mock, user: MARTIN, syncedLibraries: [o.drive.webUrl] });
  return martin;
}

const ablagenFile = (drive: MockDrive, projects: MockDriveItem) => {
  const item = drivePath(drive, projects.id, ".bergwork/ablagen.json");
  return item ? (JSON.parse(unb64(item.content!)) as Record<string, any>) : null;
};
const projectId = (s: State) => s.projects.find((p) => p.name.includes("Neubau Meier"))!.id;

/** Weiteren Ordner verknüpfen wie in der App (UNC-Pfad → gilt fürs Team) */
async function link(h: H, unc: string, label: string) {
  await h.change((d) => {
    const id = linkFolder(d, projectId(d), { label, location: unc, storage: uncStorage(unc) });
    shareLinked(d, id);
  });
  await flushAll(h);
}
const linkedLocations = (h: H) => linkedRoots(h.store.getState(), projectId(h.store.getState())).map((r) => r.location);

describe("Weitere Projektordner fürs Team (ablagen.json, Karte #34)", () => {
  it("Florian verknüpft \\\\nas\\cad\\26-001: Datei mit format/minApp, Martin sieht den Ordner mit UNC-Pfad; Lösen gilt für beide", async () => {
    const o = await office();
    const martin = await withMartin(o);
    expect(linkedLocations(martin)).toEqual([]);
    await link(o.florian, "\\\\nas\\cad\\26-001", "CAD");
    const file = ablagenFile(o.drive, o.projects)!;
    expect(file).toMatchObject({ format: 1, minApp: ABLAGEN_MIN_APP });
    const pid = projectId(o.florian.store.getState());
    expect(file.projects[pid]["\\\\nas\\cad\\26-001"]).toMatchObject({ label: "CAD", storage: { kind: "network", url: "\\\\nas\\cad\\26-001" } });
    await martin.pull();
    expect(linkedLocations(martin)).toEqual(["\\\\nas\\cad\\26-001"]);
    // Martin löst die Verknüpfung: Grabstein, Florian verliert sie beim nächsten Abgleich (der Ordner selbst bleibt unberührt)
    const root = linkedRoots(martin.store.getState(), pid)[0]!;
    await martin.change((d) => unlinkFolder(d, root.id));
    await flushAll(martin);
    expect(ablagenFile(o.drive, o.projects)!.projects[pid]["\\\\nas\\cad\\26-001"].removed).toBeTruthy();
    await o.florian.pull();
    expect(linkedLocations(o.florian)).toEqual([]);
    expect(o.mock.violations ?? []).toEqual([]);
  });

  it("beide verknüpfen ohne Abgleich dazwischen: beide Einträge bleiben (gelesen vor dem Schreiben, je Eintrag)", async () => {
    const o = await office();
    const martin = await withMartin(o);
    await link(o.florian, "\\\\nas\\cad\\26-001", "CAD");
    await link(martin, "\\\\nas\\fotos\\26-001", "Fotos");
    const pid = projectId(o.florian.store.getState());
    expect(Object.keys(ablagenFile(o.drive, o.projects)!.projects[pid]).sort()).toEqual(["\\\\nas\\cad\\26-001", "\\\\nas\\fotos\\26-001"]);
    await o.florian.pull();
    expect(linkedLocations(o.florian).sort()).toEqual(["\\\\nas\\cad\\26-001", "\\\\nas\\fotos\\26-001"]);
  });

  it("unbekannte Felder einer neueren Fassung bleiben; kaputte Datei und höhere Bauart werden nie überschrieben", async () => {
    const o = await office();
    const bergwork = drivePath(o.drive, o.projects.id, ".bergwork")!;
    putFile(o.drive, bergwork.id, "ablagen.json", b64(JSON.stringify({ format: 1, minApp: "0.1.21", zukunft: { a: 1 }, projects: { x: { "\\\\a\\b": { at: "2026-11-01T00:00:00Z", storage: uncStorage("\\\\a\\b"), extra: 7 } } } })), "application/json");
    await o.florian.pull();
    await link(o.florian, "\\\\nas\\cad\\26-001", "CAD");
    const kept = ablagenFile(o.drive, o.projects)!;
    expect(kept.zukunft).toEqual({ a: 1 });
    expect(kept.projects.x["\\\\a\\b"].extra).toBe(7);

    putFile(o.drive, bergwork.id, "ablagen.json", b64("{ kaputt"), "application/json");
    const before = reqs(o.florian, "PUT", ABLAGEN).length;
    await link(o.florian, "\\\\nas\\plaene\\26-001", "Pläne");
    expect(reqs(o.florian, "PUT", ABLAGEN).length).toBe(before);
    expect(unb64(drivePath(o.drive, o.projects.id, ".bergwork/ablagen.json")!.content!)).toBe("{ kaputt");

    putFile(o.drive, bergwork.id, "ablagen.json", b64(JSON.stringify({ format: 2, company: { at: "2026-11-01T00:00:00Z", storage: uncStorage("\\\\neu\\x") } })), "application/json");
    await o.florian.pull();
    const company = o.florian.store.getState().fileRoots.find((r) => r.kind === "company")!;
    expect(company.storage?.url).not.toBe("\\\\neu\\x");
  });
});

describe("Unternehmensablage fürs Team (Karte #17)", () => {
  it("selbst verbundener Ort der verwaltenden Person: nur Vorschlag, nichts geschrieben; „Für alle“ schreibt, Martin übernimmt ihn", async () => {
    const o = await office();
    const martin = await withMartin(o);
    // Florian hat (0.1.20) auf seinem PC einen eigenen Firmenordner verbunden, Ort fürs Team bekannt
    await o.florian.change((d) => {
      const root = d.fileRoots.find((r) => r.kind === "company")!;
      delete root.storageFrom;
      delete root.storageFallback;
      root.storage = uncStorage("\\\\nas\\firma");
      root.location = "\\\\nas\\firma";
    });
    const before = reqs(o.florian, "PUT", ABLAGEN).length;
    await o.florian.pull();
    await flushAll(o.florian);
    expect(reqs(o.florian, "PUT", ABLAGEN).length).toBe(before);
    const notice = o.florian.store.getState().graph?.notices?.find((n) => n.kind === "companyStorage");
    expect(notice?.items).toEqual(["\\\\nas\\firma"]);
    await martin.pull();
    expect(martin.store.getState().fileRoots.find((r) => r.kind === "company")!.storageFrom).toBe("main");

    await o.florian.change((d) => shareCompanyStorage(d, true));
    await flushAll(o.florian);
    expect(ablagenFile(o.drive, o.projects)!.company).toMatchObject({ storage: { url: "\\\\nas\\firma" } });
    const sinceMartin = o.mock.allRequests().length;
    await martin.pull();
    await flushAll(martin);
    const company = martin.store.getState().fileRoots.find((r) => r.kind === "company")!;
    expect(company.storageFrom).toBeUndefined();
    expect(company).toMatchObject({ team: "shared", location: "\\\\nas\\firma", storage: { url: "\\\\nas\\firma" } });
    // Martin verwaltet nicht: sein Gerät schreibt die Unternehmensablage nie
    expect(reqs(martin, "PUT", ABLAGEN, sinceMartin)).toEqual([]);
  });

  it("Verwalter setzt sie für alle zurück (Menü der Ablage): Grabstein in der Datei, Martin sieht wieder die berechnete Ablage", async () => {
    const o = await office();
    const martin = await withMartin(o);
    await o.florian.change((d) => {
      const root = d.fileRoots.find((r) => r.kind === "company")!;
      delete root.storageFrom;
      delete root.storageFallback;
      root.storage = uncStorage("\\\\nas\\firma");
      shareCompanyStorage(d, true);
    });
    await flushAll(o.florian);
    await martin.pull();
    expect(martin.store.getState().fileRoots.find((r) => r.kind === "company")).toMatchObject({ team: "shared", storage: { url: "\\\\nas\\firma" } });

    await o.florian.change((d) => revertCompanyStorage(d));
    await flushAll(o.florian);
    const file = ablagenFile(o.drive, o.projects)!;
    expect(file.company.removed).toBeTruthy();
    expect(file.company.storage).toMatchObject({ url: "\\\\nas\\firma" });
    const florianRoot = o.florian.store.getState().fileRoots.find((r) => r.kind === "company")!;
    expect(florianRoot.storageFrom).toBe("main");

    const since = o.mock.allRequests().length;
    await martin.pull();
    await flushAll(martin);
    const company = martin.store.getState().fileRoots.find((r) => r.kind === "company")!;
    expect(company.storageFrom).toBe("main");
    expect(company.team).toBeUndefined();
    expect(company.storage?.url).not.toBe("\\\\nas\\firma");
    expect(reqs(martin, "PUT", ABLAGEN, since)).toEqual([]);
    // kein neuer Vorschlag bei Florian, nichts mehr geschrieben
    await o.florian.pull();
    await flushAll(o.florian);
    expect(!!o.florian.store.getState().graph?.notices?.some((n) => n.kind === "companyStorage")).toBe(false);
  });

  it("lokaler Ordner „nur hier“ auf einem Gerät setzt die Ablage nie für alle zurück", async () => {
    const o = await office();
    await o.florian.change((d) => {
      const root = d.fileRoots.find((r) => r.kind === "company")!;
      delete root.storageFrom;
      root.storage = uncStorage("\\\\nas\\firma");
      shareCompanyStorage(d, true);
    });
    await flushAll(o.florian);
    await o.florian.change((d) => {
      const root = d.fileRoots.find((r) => r.kind === "company")!;
      delete root.storage;
      root.localPaths = { pc: "C:\\Firma" };
      shareCompanyStorage(d, false);
    });
    await flushAll(o.florian);
    expect(ablagenFile(o.drive, o.projects)!.company.removed).toBeUndefined();
  });

  it("„Nur hier“: kein Vorschlag mehr, nichts geschrieben", async () => {
    const o = await office();
    await o.florian.change((d) => {
      const root = d.fileRoots.find((r) => r.kind === "company")!;
      delete root.storageFrom;
      root.storage = uncStorage("\\\\nas\\firma");
      shareCompanyStorage(d, false);
    });
    await o.florian.pull();
    await flushAll(o.florian);
    expect(!!o.florian.store.getState().graph?.notices?.some((n) => n.kind === "companyStorage")).toBe(false);
    expect(ablagenFile(o.drive, o.projects)?.company).toBeUndefined();
  });
});

describe("„Einzusortieren“ über den Pfad (Karte #21)", () => {
  it("Florian markiert Scan-Eingang: einrichtung.json hält den Pfad; Martin' Gerät mit eigenen Knoten-IDs erkennt den Ordner", async () => {
    const o = await office();
    const martin = await withMartin(o);
    const node = (s: State, id: string) => ({ id, rootId: s.fileRoots.find((r) => r.kind === "company")!.id, parentId: null, name: "Scan-Eingang", kind: "folder" as const, createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: s.me });
    o.florian.store.applyExternal((d) => void d.files.push(node(d, "f-florian-pc")));
    await o.florian.change((d) => setIntakeFolder(d, "f-florian-pc", true));
    await flushAll(o.florian);
    const setup = JSON.parse(unb64(drivePath(o.drive, o.projects.id, ".bergwork/einrichtung.json")!.content!)) as { setup: { intakeFolders?: string[] } };
    // dazu bleibt ein Eintrag der Beispieldaten (Knoten-ID, die Florians Gerät nicht auflöst)
    expect(setup.setup.intakeFolders).toContain("path:company:/Scan-Eingang");
    expect(setup.setup.intakeFolders!.filter((x) => x.startsWith("path:"))).toEqual(["path:company:/Scan-Eingang"]);
    await martin.pull();
    martin.store.applyExternal((d) => void d.files.push(node(d, "f-martin-laptop")));
    expect(isIntakeFolder(martin.store.getState(), "f-martin-laptop")).toBe(true);
  });

  it("alte Knoten-ID in einrichtung.json: das Gerät, das sie auflöst, schreibt sie in einen Pfad um; ohne Ordner bleibt sie", async () => {
    const o = await office();
    const company = (s: State) => s.fileRoots.find((r) => r.kind === "company")!.id;
    o.florian.store.applyExternal((d) => void d.files.push({ id: "f-alt", rootId: company(d), parentId: null, name: "Scans", kind: "folder", createdAt: "2026-11-01T08:00:00Z", modifiedAt: "2026-11-01T08:00:00Z", modifiedBy: d.me }));
    await o.florian.change((d) => void (d.setup!.intakeFolders = ["f-alt", "f-fremdes-geraet"]));
    await flushAll(o.florian);
    await o.florian.pull();
    await flushAll(o.florian);
    expect(intakeFolderIds(o.florian.store.getState(), "company")).toEqual(["path:company:/Scans", "f-fremdes-geraet"]);
    const setup = JSON.parse(unb64(drivePath(o.drive, o.projects.id, ".bergwork/einrichtung.json")!.content!)) as { setup: { intakeFolders?: string[] } };
    expect(setup.setup.intakeFolders).toEqual(["path:company:/Scans", "f-fremdes-geraet"]);
  });
});

describe("Hauptablage = Fundort der Einrichtung (Karte #8)", () => {
  it("Ordner im Explorer umbenannt: Martin' Gerät nimmt den neuen Pfad (gleiche ID), ohne dass jemand die Einrichtung neu schreibt", async () => {
    const o = await office();
    const martin = await withMartin(o);
    expect(martin.store.getState().setup!.projectsStorage.path).toBe("Extern/Projekte");
    const writes = reqs(o.florian, "PUT", /einrichtung\.json/).length;
    o.extern.name = "Archiv";
    await martin.pull();
    const st = martin.store.getState().setup!.projectsStorage;
    expect(st).toMatchObject({ path: "Archiv/Projekte", driveId: o.drive.id, itemId: o.projects.id });
    expect(reqs(o.florian, "PUT", /einrichtung\.json/).length).toBe(writes);
    expect(martin.store.getState().projects.some((p) => p.name.includes("Neubau Meier"))).toBe(true);
  });

  it("Ablagewechsel: der eigene neue Ort bleibt, der alte Fundort holt ihn nicht zurück", async () => {
    const o = await office();
    const other = drivePath(o.drive, o.drive.rootId, "Neu/Projekte", true)!;
    // wie in der App (features/onboarding/Ablage.tsx): bestätigter Ordner mit fester Drive-/Item-ID
    await o.florian.change((d) => chooseAnchor(d, { ...d.setup!.projectsStorage, path: "Neu/Projekte", driveId: o.drive.id, itemId: other.id }));
    await o.florian.pull();
    await flushAll(o.florian);
    await o.florian.pull();
    expect(o.florian.store.getState().setup!.projectsStorage).toMatchObject({ path: "Neu/Projekte", itemId: other.id });
  });
});
