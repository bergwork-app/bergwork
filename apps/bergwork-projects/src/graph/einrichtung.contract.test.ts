// Vertragstest neue Einrichtung (ABLAUF.md 20.11.2026) gegen den Mock-Graph:
// - Ablage-Baustein: Link → Ordner mit Brotkrumen/Unterordnern, Drive-/Item-ID; Explorer-Pfad über die Sync-Wurzel,
//   teilweise synchronisierte Bibliothek (eindeutig → gefunden, mehrdeutig → „Link einfügen“), Netzlaufwerk ehrlich.
// - Einrichtung liegt in `.bergwork/` der Hauptablage, Wegweiser in Bibliothekswurzel und Team-Ablage; eine Kollegin
//   findet sie darüber („eingerichtet von …“), schreibt sie aber nicht; die Chef-Rolle übernimmt.
// - Fremde Einrichtung am neuen Ort wird nie still überschrieben.
// - Firmenpostfach-Probe (ok / kein Vollzugriff / kein Postfach), eigene Besitzer-Rolle ohne Teamrollen-Freigabe.
// - Kontowechsel: nie still, „bleiben“ behält Stand und Warteschlange, „wechseln“ legt Ausstehendes beiseite.

import { pruefeKalender } from "./ms-pruefen";
import { afterAll, describe, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import { canTakeOver, chooseAnchor, handOver, setCoSteward, setTeam, takeOver } from "../domain/einrichtung";
import { canManageCompany, hasRight } from "../domain/onboarding";
import { companyExists, detectPath } from "../domain/firstrun";
import { oneDriveStorage } from "../domain/workspace";
import { updateSetup } from "../domain/onboarding-setup";
import type { State } from "../domain/types";
import { folderFromLink, folderFromLocalPath, forgetDrives, openChild, probeMailbox, setupAt, setupInLibrary, type FolderView } from "./ablage";
import { ALL_WORK } from "./capabilities";
import { dumpRequests, harness, testStore } from "./testing";
import { createMockGraph } from "./mock/server";
import { drivePath, putFile, b64 } from "./mock/store";
import { memoryKv, mockAuth } from "./auth";
import { AccountSwitchDeclined, startGraphSync } from "./sync";
import { emptyState } from "./map";
import type { GraphAccountInfo } from "./types";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const JANA = mail("u-jana");
const ALEX = mail("u-alex");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const puts = (h: H, rx: RegExp) => h.mock.allRequests().filter((r) => r.method === "PUT" && rx.test(r.path));
const bodyOf = <T,>(r: { body: unknown }) => (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as T;
const meOf = (s: State) => s.people.find((p) => p.id === s.me);

// Anfragen für die Teilmenge der Graph-API-Beschreibung mitschneiden (mock-graph/update-openapi-subset.sh)
afterAll(() => dumpRequests());

/** Bibliothek der Projekte im Mock („Projekte › Dokumente“) */
function projectsDrive(h: H) {
  const url = h.mock.seed.state.setup!.projectsStorage.url;
  return [...h.mock.tenant.drives.values()].find((d) => d.webUrl === url)!;
}

describe("Ablage-Baustein (drei Wege, Bestätigung, feste ID)", () => {
  it("Link: Ordner mit Brotkrumen und echten Unterordnern, eine Ebene tiefer, Drive-/Item-ID", async () => {
    forgetDrives();
    const h = await harness({ fresh: true, user: JANA });
    const drive = projectsDrive(h);
    drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
    drivePath(drive, drive.rootId, "Extern/Projekte/Sanierung Rathaus", true);
    const res = await folderFromLink(h.sync.transport, `${drive.webUrl}/Extern`);
    expect(res.ok).toBe(true);
    const view = (res as { view: FolderView }).view;
    expect(view.location.driveId).toBe(drive.id);
    expect(view.location.itemId).toBeTruthy();
    expect(view.location.path).toBe("Extern");
    expect(view.location.crumbs?.slice(-2)).toEqual(["Dokumente", "Extern"]);
    expect(view.children.map((c) => c.name)).toEqual(["Projekte"]);
    // eine Ebene tiefer: die echten Projektordner
    const deeper = await openChild(h.sync.transport, drive.id, view.children[0]!.id);
    expect(deeper.children.map((c) => c.name)).toEqual(["26-001 Neubau Meier", "Sanierung Rathaus"]);
    expect(deeper.location.path).toBe("Extern/Projekte");
    expect(deeper.parentId).toBe(view.location.itemId);
    // Browser-Adresse der SharePoint-Ansicht führt zum selben Ordner; fremde Adresse wird abgelehnt
    const viaView = await folderFromLink(h.sync.transport, `${new URL(drive.webUrl).origin}/sites/Projekte/Forms/AllItems.aspx?id=${encodeURIComponent(decodeURIComponent(new URL(drive.webUrl).pathname) + "/Extern")}`);
    expect(viaView.ok).toBe(true);
    expect((await folderFromLink(h.sync.transport, "https://teams.microsoft.com/l/channel/x")).ok).toBe(false);
  });

  it("Explorer: Pfad unter der Sync-Wurzel → geprüfter Ort; Teil-Sync eindeutig gefunden, mehrdeutig → Link; sonst Netzlaufwerk", async () => {
    forgetDrives();
    const h = await harness({ fresh: true, user: JANA });
    const t = h.sync.transport;
    const drive = projectsDrive(h);
    drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
    drivePath(drive, drive.rootId, "A/Alt", true);
    drivePath(drive, drive.rootId, "B/Alt", true);
    const own = oneDriveStorage(h.store.getState(), h.store.getState().me);
    const lib = [{ kind: "sharepoint" as const, label: "Projekte - Dokumente", path: "C:\\Users\\jana\\Kerbler\\Projekte - Dokumente", url: drive.webUrl }];
    const full = await folderFromLocalPath(t, "C:\\Users\\jana\\Kerbler\\Projekte - Dokumente\\Extern\\Projekte", lib, own);
    expect(full.ok && "view" in full && full.view.location.path).toBe("Extern/Projekte");
    // Nur „Extern“ synchronisiert, die Registry nennt trotzdem die Bibliothekswurzel: Pfad stimmt nicht → Suche, eindeutig
    const part = [{ ...lib[0]!, path: "C:\\Users\\jana\\Kerbler\\Projekte - Extern" }];
    const found = await folderFromLocalPath(t, "C:\\Users\\jana\\Kerbler\\Projekte - Extern\\Projekte", part, own);
    expect(found.ok && "view" in found && found.view.location.path).toBe("Extern/Projekte");
    // mehrdeutig: zwei Ordner „Alt“ → nicht raten
    const twice = await folderFromLocalPath(t, "C:\\Users\\jana\\Kerbler\\Projekte - Extern\\Alt", part, own);
    expect(twice.ok).toBe(false);
    expect(!twice.ok && twice.needLink).toBe(true);
    // außerhalb jedes Sync-Ordners: Netzlaufwerk
    const nas = await folderFromLocalPath(t, "\\\\nas\\projekte\\2026", lib, own);
    expect(nas.ok && "network" in nas && nas.network.kind).toBe("network");
  });
});

describe("Einrichtung in der Hauptablage, Beitreten, Übernahme", () => {
  it("Jana richtet ein → einrichtung.json + Wegweiser; Alex findet sie, darf nicht schreiben, übernimmt als Besitzer", async () => {
    forgetDrives();
    const jana = await harness({ fresh: true, user: JANA });
    const drive = projectsDrive(jana);
    drivePath(drive, drive.rootId, "Extern/Projekte", true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
    expect(await setupAt(jana.sync.transport, drive.id, view.location.itemId!)).toBeNull();
    const team = jana.store.getState().graph!.joinedTeams![0]!;
    await jana.change((d) => {
      chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
      setTeam(d, { id: team.id, name: team.name });
    });
    await flushAll(jana);
    const setup = puts(jana, /einrichtung\.json/);
    expect(setup.length).toBeGreaterThan(0);
    expect(setup.at(-1)!.path).toContain(`/drives/${drive.id}/items/${view.location.itemId}:/.bergwork/einrichtung.json`);
    const doc = bodyOf<{ setup: State["setup"] }>(setup.at(-1)!);
    expect(doc.setup!.origin!.email).toBe(JANA);
    expect(doc.setup!.steward!.via).toBe("setup");
    expect(doc.setup!.projectsStorage.driveId).toBe(drive.id);
    expect(doc.setup!.teamId).toBe(team.id);
    // Wegweiser: Bibliothekswurzel und Team-Ablage
    const signs = puts(jana, /wegweiser\.json/).map((r) => r.path);
    expect(signs.some((p) => p.startsWith(`/drives/${drive.id}/root:`))).toBe(true);
    expect(signs.some((p) => p.startsWith(`/groups/${team.id}/drive/root:`))).toBe(true);
    // der Ort meldet jetzt „eingerichtet von Jana“
    expect((await setupAt(jana.sync.transport, drive.id, view.location.itemId!))?.by).toBe(meOf(jana.store.getState())!.name);

    // Alex (Team-Besitzer) meldet sich an: findet die Einrichtung über den Wegweiser
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    const s = alex.store.getState();
    expect(companyExists(s)).toBe(true);
    expect(detectPath(s, false)).toBe("member");
    expect(s.setup!.origin!.email).toBe(JANA);
    expect(s.setup!.projectsStorage.itemId).toBe(view.location.itemId);
    expect(canManageCompany(meOf(s), s)).toBe(false);
    // ändert er trotzdem etwas, wird nichts geschrieben
    const before = puts(alex, /einrichtung\.json/).length;
    await alex.change((d) => updateSetup(d, { numberScheme: "" }));
    await flushAll(alex);
    expect(puts(alex, /einrichtung\.json/).length).toBe(before);
    // … aber er hat die Chef-Rolle: Einrichtung übernehmen
    expect(canTakeOver(alex.store.getState())).toBe(true);
    await alex.change((d) => void takeOver(d, new Date("2026-11-21T09:00:00Z")));
    await flushAll(alex);
    const after = bodyOf<{ setup: State["setup"] }>(puts(alex, /einrichtung\.json/).at(-1)!);
    expect(after.setup!.steward).toMatchObject({ email: ALEX, via: "takeover" });
    expect(after.setup!.history!.map((x) => x.action)).toEqual(["created", "takeover"]);
    expect(after.setup!.history!.at(-1)!.from!.email).toBe(JANA);
    // Jana sieht danach: sie darf nicht mehr ändern
    await jana.pull();
    expect(canManageCompany(meOf(jana.store.getState()), jana.store.getState())).toBe(false);
  });

  it("Team erst nach der Hauptablage gewählt: Wegweiser kommt trotzdem in die Team-Ablage, Kollegen finden sie", async () => {
    forgetDrives();
    const jana = await harness({ fresh: true, user: JANA });
    const drive = projectsDrive(jana);
    drivePath(drive, drive.rootId, "Büro/Projekte", true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Büro/Projekte`)) as { view: FolderView }).view;
    await jana.change((d) => chooseAnchor(d, view.location));
    await flushAll(jana);
    const team = jana.store.getState().graph!.joinedTeams![0]!;
    expect(puts(jana, /wegweiser\.json/).some((r) => r.path.startsWith(`/groups/${team.id}/`))).toBe(false);
    await jana.change((d) => setTeam(d, { id: team.id, name: team.name }));
    await flushAll(jana);
    expect(puts(jana, /wegweiser\.json/).some((r) => r.path.startsWith(`/groups/${team.id}/drive/root:`))).toBe(true);
    // unverändert: kein erneutes Schreiben der Wegweiser
    const signs = puts(jana, /wegweiser\.json/).length;
    await jana.change((d) => updateSetup(d, { numberScheme: "" }));
    await flushAll(jana);
    expect(puts(jana, /wegweiser\.json/).length).toBe(signs);
    // Lukas (Mitglied, nie angemeldet) findet die Einrichtung über das Team
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas") });
    expect(lukas.store.getState().setup?.origin?.email).toBe(JANA);
    expect(lukas.store.getState().setup?.projectsStorage.itemId).toBe(view.location.itemId);
  });

  it("liegt am gewählten Ort schon eine fremde Einrichtung, wird sie nicht überschrieben", async () => {
    forgetDrives();
    const h = await harness({ fresh: true, user: ALEX });
    const drive = projectsDrive(h);
    const folder = drivePath(drive, drive.rootId, "Fremd/.bergwork", true)!;
    const foreign = JSON.stringify({ format: 1, company: { name: "Andere GmbH" }, setup: { origin: { name: "Jonas", at: "2026-01-01T00:00:00Z" } }, templates: [] });
    putFile(drive, folder.id, "einrichtung.json", b64(foreign), "application/json");
    const view = ((await folderFromLink(h.sync.transport, `${drive.webUrl}/Fremd`)) as { view: FolderView }).view;
    expect(await setupAt(h.sync.transport, drive.id, view.location.itemId!)).toMatchObject({ company: "Andere GmbH", by: "Jonas" });
    await h.change((d) => chooseAnchor(d, view.location));
    await flushAll(h);
    const file = [...drive.items.values()].find((x) => x.name === "einrichtung.json" && x.parentId === folder.id)!;
    expect(atob(file.content!)).toBe(foreign);
    expect(h.store.getState().sync.some((e) => /schon eine andere berg:work-Einrichtung/.test(e.text))).toBe(true);
  });
});

describe("Übernahme-Randfälle (Prüfung 21.11.2026)", () => {
  /** Jana richtet unter `path` ein (Team aus dem Mock), liefert Harness und Ort */
  async function janaSetsUp(path: string) {
    forgetDrives();
    const jana = await harness({ fresh: true, user: JANA });
    const drive = projectsDrive(jana);
    drivePath(drive, drive.rootId, `${path}/26-001 Neubau Meier`, true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/${path}`)) as { view: FolderView }).view;
    const team = jana.store.getState().graph!.joinedTeams![0]!;
    await jana.change((d) => {
      chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
      setTeam(d, { id: team.id, name: team.name });
    });
    await flushAll(jana);
    return { jana, drive, view };
  }

  it("Nicht-Verwalter ändert Firmen-Einstellung: nicht still verworfen – Meldung, nächster Abgleich holt den gespeicherten Stand", async () => {
    const { jana } = await janaSetsUp("Büro/Projekte");
    const scheme = jana.store.getState().setup!.numberScheme;
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    const before = puts(alex, /einrichtung\.json/).length;
    await alex.change((d) => updateSetup(d, { numberScheme: "ZZ-###" }));
    await flushAll(alex);
    expect(puts(alex, /einrichtung\.json/).length).toBe(before);
    const s = alex.store.getState();
    expect(s.sync.some((e) => /Nicht gespeichert/.test(e.text))).toBe(true);
    // vorher blieb „ZZ-###“ auf diesem Gerät, solange niemand sonst die Datei änderte
    await alex.pull();
    expect(alex.store.getState().setup!.numberScheme).toBe(scheme);
    expect(alex.store.getState().graph!.docs!.setup!.extra?.stale).toBeUndefined();
  });

  it("Verwalter ohne Chef-Rolle darf Vorlagen ändern; Kollege mit Vorlagen-Recht speichert Vorlagen, aber nicht anderes", async () => {
    const { jana } = await janaSetsUp("Büro/Projekte");
    const js = jana.store.getState();
    expect(meOf(js)!.msRoles ?? []).not.toContain("team-owner");
    // vorher: Vorlagen-Recht nur Team-Besitzer → die einrichtende Person konnte keine Vorlage speichern
    expect(hasRight(js, "editTemplates")).toBe(true);
    const lukasId = js.people.find((p) => p.email.toLowerCase() === mail("u-lukas").toLowerCase())!.id;
    await jana.change((d) => {
      updateSetup(d, { editTemplates: "selected", editTemplatesIds: [lukasId] });
      d.templates.push({ id: "tpl-leer", name: "Leer", description: "", icon: "file", version: 1, createdAt: "2026-11-20T10:00:00Z", createdBy: d.me, active: true, folders: [], buckets: [], tasks: [], variables: [], roles: [], mailDrafts: [] });
    });
    await flushAll(jana);
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas") });
    const ls = lukas.store.getState();
    expect(ls.me).toBe(lukasId);
    expect(canManageCompany(meOf(ls), ls)).toBe(false);
    expect(hasRight(ls, "editTemplates")).toBe(true);
    const tpl = ls.templates[0]!;
    const before = puts(lukas, /einrichtung\.json/).length;
    await lukas.change((d) => void (d.templates.find((x) => x.id === tpl.id)!.name = "Vorlage von Lukas"));
    await flushAll(lukas);
    const written = puts(lukas, /einrichtung\.json/);
    expect(written.length).toBe(before + 1);
    expect(bodyOf<{ templates: { name: string }[] }>(written.at(-1)!).templates.some((x) => x.name === "Vorlage von Lukas")).toBe(true);
    // anderes darf er nicht
    await lukas.change((d) => updateSetup(d, { numberScheme: "ZZ-###" }));
    await flushAll(lukas);
    expect(puts(lukas, /einrichtung\.json/).length).toBe(before + 1);
    expect(lukas.store.getState().sync.some((e) => /Nicht gespeichert/.test(e.text))).toBe(true);
  });

  it("Hauptablage verlegt: alte Einrichtung leitet weiter, Kollegen folgen dem neuen Ort", async () => {
    const { jana, drive, view } = await janaSetsUp("Alt/Projekte");
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    expect(alex.store.getState().setup!.projectsStorage.itemId).toBe(view.location.itemId);
    drivePath(drive, drive.rootId, "Neu/Projekte/26-002 Brücke", true);
    const next = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Neu/Projekte`)) as { view: FolderView }).view;
    await jana.change((d) => chooseAnchor(d, next.location));
    await flushAll(jana);
    const old = puts(jana, /einrichtung\.json/).filter((r) => r.path.includes(`/items/${view.location.itemId}:`));
    expect(bodyOf<{ movedTo?: { anchor: string } }>(old.at(-1)!).movedTo?.anchor).toBe(`${drive.id}/${next.location.itemId}`);
    await alex.pull();
    expect(alex.store.getState().setup!.projectsStorage.itemId).toBe(next.location.itemId);
    // und bleibt dort (liest ab jetzt direkt den neuen Ort)
    await alex.pull();
    expect(alex.store.getState().setup!.projectsStorage.itemId).toBe(next.location.itemId);
  });
});

describe("Übernahme und gleichzeitige Änderungen (Rückmeldung 21.11.2026)", () => {
  async function janaSetsUp(path = "Büro/Projekte") {
    forgetDrives();
    const jana = await harness({ fresh: true, user: JANA });
    const drive = projectsDrive(jana);
    drivePath(drive, drive.rootId, `${path}/26-001 Neubau Meier`, true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/${path}`)) as { view: FolderView }).view;
    const team = jana.store.getState().graph!.joinedTeams![0]!;
    await jana.change((d) => {
      chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
      setTeam(d, { id: team.id, name: team.name });
    });
    await flushAll(jana);
    return { jana, drive, view };
  }
  const fileOf = (drive: ReturnType<typeof projectsDrive>, folderId: string, name = "einrichtung.json") => {
    const dir = [...drive.items.values()].find((x) => x.name === ".bergwork" && x.parentId === folderId);
    return dir && [...drive.items.values()].find((x) => x.name === name && x.parentId === dir.id);
  };
  const docIn = (drive: ReturnType<typeof projectsDrive>, folderId: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(fileOf(drive, folderId)!.content!), (c) => c.charCodeAt(0)))) as { setup: NonNullable<State["setup"]> } & { templates: unknown[] };
  const noticeOf = (s: State, kind: string) => s.graph?.notices?.find((n) => n.kind === kind);
  const makeOwner = (h: H, email: string) => {
    const t = h.mock.tenant.team!;
    const u = [...h.mock.tenant.users.values()].find((x) => (x.mail ?? "").toLowerCase() === email.toLowerCase())!;
    const m = t.members.find((x) => x.userId === u.id)!;
    m.roles = ["owner"];
  };

  it("Übernahme gewinnt gegen eine gleichzeitige Änderung des bisherigen Verwalters – ohne Konflikt, beide Änderungen bleiben", async () => {
    const { jana, drive, view } = await janaSetsUp();
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    // Jana ändert, Alex hat das noch nicht gelesen und übernimmt
    await jana.change((d) => updateSetup(d, { numberScheme: "JJ-###" }));
    await flushAll(jana);
    await alex.change((d) => void takeOver(d, new Date("2026-11-21T09:00:00Z")));
    await flushAll(alex);
    const doc = docIn(drive, view.location.itemId!);
    expect(doc.setup.steward).toMatchObject({ email: ALEX, via: "takeover" });
    expect(doc.setup.numberScheme).toBe("JJ-###");
    expect(doc.setup.history!.map((h) => h.action)).toEqual(["created", "takeover"]);
    expect(alex.store.getState().sync.some((e) => /Konflikt/.test(e.text))).toBe(false);
    expect(noticeOf(alex.store.getState(), "setup")).toBeUndefined();
    // der nächste Abgleich liest die zusammengeführte Fassung
    await alex.pull();
    expect(alex.store.getState().setup!.steward).toMatchObject({ email: ALEX, via: "takeover" });
    expect(alex.store.getState().setup!.numberScheme).toBe("JJ-###");
    expect(canTakeOver(alex.store.getState())).toBe(false);
  });

  it("noch nicht gesendete Änderung des alten Verwalters: Hinweis mit Inhalt statt Konflikt; danach „Alex hat übernommen“", async () => {
    const { jana, drive, view } = await janaSetsUp();
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    await alex.change((d) => void takeOver(d));
    await flushAll(alex);
    // Jana hat noch nicht abgeglichen (hält sich für die Verwalterin) und ändert
    await jana.change((d) => updateSetup(d, { numberScheme: "JJ-###" }));
    await flushAll(jana);
    const js = jana.store.getState();
    const n = noticeOf(js, "setup")!;
    expect(n).toMatchObject({ reason: "takenOver", items: ["Projektnummern"] });
    expect(n.by).toBe(meOf(alex.store.getState())!.name);
    expect(n.detail).toContain("JJ-###");
    expect(js.sync.some((e) => /Konflikt/.test(e.text))).toBe(false);
    expect(docIn(drive, view.location.itemId!).setup.numberScheme).not.toBe("JJ-###");
    await jana.pull();
    const after = jana.store.getState();
    expect(after.setup!.numberScheme).not.toBe("JJ-###");
    expect(noticeOf(after, "takeover")?.by).toBe(meOf(alex.store.getState())!.name);
    expect(canManageCompany(meOf(after), after)).toBe(false);
  });

  it("zwei Chefs übernehmen gleichzeitig: der erste gewinnt, der zweite bekommt einen klaren Hinweis", async () => {
    const { jana, drive, view } = await janaSetsUp();
    makeOwner(jana, mail("u-lukas"));
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas") });
    expect(canTakeOver(lukas.store.getState())).toBe(true);
    await alex.change((d) => void takeOver(d));
    await flushAll(alex);
    await lukas.change((d) => void takeOver(d));
    await flushAll(lukas);
    expect(docIn(drive, view.location.itemId!).setup.steward!.email).toBe(ALEX);
    expect(noticeOf(lukas.store.getState(), "setup")).toMatchObject({ reason: "takenOver", by: meOf(alex.store.getState())!.name });
    await lukas.pull();
    expect(lukas.store.getState().setup!.steward!.email).toBe(ALEX);
  });

  it("gleiche Einstellung gleichzeitig geändert: die frühere Fassung bleibt, Hinweis nennt das Nicht-Gespeicherte; Unabhängiges kommt dazu", async () => {
    const { jana, drive, view } = await janaSetsUp();
    makeOwner(jana, mail("u-lukas"));
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    await alex.change((d) => void takeOver(d));
    await flushAll(alex);
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas") });
    await alex.change((d) => updateSetup(d, { numberScheme: "AA-###" }));
    await flushAll(alex);
    await lukas.change((d) => updateSetup(d, { numberScheme: "LL-###", projectDepth: 1 }));
    await flushAll(lukas);
    const doc = docIn(drive, view.location.itemId!);
    expect(doc.setup.numberScheme).toBe("AA-###");
    expect(doc.setup.projectDepth).toBe(1);
    expect(doc.setup.steward!.email).toBe(ALEX);
    const n = noticeOf(lukas.store.getState(), "setup")!;
    expect(n).toMatchObject({ reason: "clash", items: ["Projektnummern"] });
    expect(n.detail).toContain("LL-###");
  });

  it("„übernehmen“ während eines Abrufs: der Abruf überschreibt die wartende Übernahme nicht", async () => {
    const { jana, drive, view } = await janaSetsUp();
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    await jana.change((d) => updateSetup(d, { numberScheme: "JJ-###" }));
    await flushAll(jana);
    // Übernahme liegt in der Warteschlange, der Abruf läuft (Senden pausiert: „offline“ gemeldet, Lesen geht)
    alex.store.mutate("Test", (d) => void takeOver(d));
    await new Promise((r) => setTimeout(r, 300));
    expect(alex.sync.queue.size).toBeGreaterThan(0);
    vi.stubGlobal("navigator", { onLine: false });
    try {
      await alex.pull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(alex.store.getState().setup!.steward!.email).toBe(ALEX);
    await flushAll(alex);
    const doc = docIn(drive, view.location.itemId!);
    expect(doc.setup.steward!.email).toBe(ALEX);
    expect(doc.setup.numberScheme).toBe("JJ-###");
  });

  it("Neu-Einrichten in derselben Bibliothek: vorhandene Einrichtung wird erkannt, der Wegweiser nicht überschrieben", async () => {
    const { jana, drive, view } = await janaSetsUp("Alt/Projekte");
    const other = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Alt`)) as { view: FolderView }).view;
    // Ablage-Baustein: „In dieser Bibliothek ist berg:work schon eingerichtet – beitreten“
    const near = await setupInLibrary(jana.sync.transport, drive.id, other.location.itemId!);
    expect(near).toMatchObject({ driveId: drive.id, itemId: view.location.itemId, header: { by: meOf(jana.store.getState())!.name } });
    expect(await setupInLibrary(jana.sync.transport, drive.id, view.location.itemId!)).toBeNull();
    // Schutz im Schreiben: jemand legt trotzdem eine zweite Einrichtung in einem anderen Ordner an
    forgetDrives();
    const alex = await harness({ mock: jana.mock, user: ALEX });
    await alex.change((d) => {
      d.setup = undefined;
      if (d.graph?.docs) delete d.graph.docs.setup;
      chooseAnchor(d, other.location, null, new Date("2026-11-21T12:00:00Z"));
    });
    await flushAll(alex);
    const sign = JSON.parse(atob(fileOf(drive, drive.rootId, "wegweiser.json")!.content!)) as { einrichtung: { itemId: string } };
    expect(sign.einrichtung.itemId).toBe(view.location.itemId);
    expect(alex.store.getState().sync.some((e) => /Wegweiser nicht überschrieben/.test(e.text))).toBe(true);
  });

  it("Ordner „.bergwork“ gelöscht: der Verwalter legt die Einrichtung still neu an; Hauptablage weg: Hinweis „neu wählen“", async () => {
    const { jana, drive, view } = await janaSetsUp();
    expect(fileOf(drive, view.location.itemId!, "LIESMICH.txt")).toBeTruthy();
    const dir = [...drive.items.values()].find((x) => x.name === ".bergwork" && x.parentId === view.location.itemId)!;
    for (const x of [...drive.items.values()]) if (x.parentId === dir.id) drive.items.delete(x.id);
    drive.items.delete(dir.id);
    await jana.pull();
    await flushAll(jana);
    expect(docIn(drive, view.location.itemId!).setup.origin!.email).toBe(JANA);
    expect(noticeOf(jana.store.getState(), "setupGone")).toBeUndefined();
    // ganze Hauptablage gelöscht
    for (const x of [...drive.items.values()]) if (itemUnder(drive, x.id, view.location.itemId!)) drive.items.delete(x.id);
    await jana.pull();
    expect(noticeOf(jana.store.getState(), "setupGone")).toBeTruthy();
  });
});

function itemUnder(drive: { items: Map<string, { parentId: string | null }> }, id: string, root: string): boolean {
  for (let cur: string | null = id; cur; cur = drive.items.get(cur)?.parentId ?? null) if (cur === root) return true;
  return false;
}

describe("Verwaltung nach Florians Antworten (21.11.2026)", () => {
  async function janaSetsUp(caps = ALL_WORK) {
    forgetDrives();
    const jana = await harness({ fresh: true, user: JANA, capabilities: caps });
    const drive = projectsDrive(jana);
    drivePath(drive, drive.rootId, "Büro/Projekte/26-001 Neubau Meier", true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Büro/Projekte`)) as { view: FolderView }).view;
    const team = jana.store.getState().graph!.joinedTeams![0]!;
    await jana.change((d) => {
      chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
      setTeam(d, { id: team.id, name: team.name });
    });
    await flushAll(jana);
    return { jana, drive, view };
  }
  const idOf = (s: State, email: string) => s.people.find((p) => p.email.toLowerCase() === email.toLowerCase())!.id;
  const setupIn = (drive: ReturnType<typeof projectsDrive>, folderId: string) => {
    const dir = [...drive.items.values()].find((x) => x.name === ".bergwork" && x.parentId === folderId)!;
    const file = [...drive.items.values()].find((x) => x.name === "einrichtung.json" && x.parentId === dir.id)!;
    return (JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content!), (c) => c.charCodeAt(0)))) as { setup: NonNullable<State["setup"]> }).setup;
  };

  it("Mitverwalter speichert Firmen-Einstellungen; Weitergeben macht eine andere Person zum Verwalter", async () => {
    const { jana, drive, view } = await janaSetsUp();
    const lukasMail = mail("u-lukas");
    await jana.change((d) => void setCoSteward(d, idOf(d, lukasMail), true));
    await flushAll(jana);
    expect(setupIn(drive, view.location.itemId!).coStewards!.map((x) => x.email)).toEqual([lukasMail]);
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: lukasMail });
    expect(canManageCompany(meOf(lukas.store.getState()), lukas.store.getState())).toBe(true);
    await lukas.change((d) => updateSetup(d, { numberScheme: "LL-###" }));
    await flushAll(lukas);
    expect(setupIn(drive, view.location.itemId!).numberScheme).toBe("LL-###");
    expect(lukas.store.getState().graph?.notices?.find((n) => n.kind === "setup")).toBeUndefined();
    // Jana gibt an Lukas weiter
    await jana.pull();
    await jana.change((d) => void handOver(d, idOf(d, lukasMail)));
    await flushAll(jana);
    const after = setupIn(drive, view.location.itemId!);
    expect(after.steward).toMatchObject({ email: lukasMail, via: "handover" });
    expect(after.coStewards ?? []).toEqual([]);
    expect(canManageCompany(meOf(jana.store.getState()), jana.store.getState())).toBe(false);
  });

  it("Konto des Verwalters gelöscht, keine Chef-Rolle lesbar: Kollege darf übernehmen", async () => {
    const caps = { ...ALL_WORK, teamMembers: false };
    const { jana, drive, view } = await janaSetsUp(caps);
    // Jana verlässt die Firma: Konto und Postfach gelöscht
    const tenant = jana.mock.tenant;
    const u = [...tenant.users.values()].find((x) => x.mail.toLowerCase() === JANA.toLowerCase())!;
    tenant.users.delete(u.id);
    tenant.mailboxes.delete(JANA.toLowerCase());
    forgetDrives();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas"), capabilities: caps });
    const s = lukas.store.getState();
    expect(s.graph!.stewardDeleted).toBeTruthy();
    expect(canTakeOver(s)).toBe(true);
    await lukas.change((d) => void takeOver(d));
    await flushAll(lukas);
    expect(setupIn(drive, view.location.itemId!).steward).toMatchObject({ email: mail("u-lukas"), via: "takeover" });
    // solange das Konto existiert, nicht
    forgetDrives();
    const other = await janaSetsUp(caps);
    forgetDrives();
    const lukas2 = await harness({ mock: other.jana.mock, user: mail("u-lukas"), capabilities: caps });
    expect(lukas2.store.getState().graph!.stewardDeleted).toBeUndefined();
    expect(canTakeOver(lukas2.store.getState())).toBe(false);
  });

  it("Verwalter-Konto da (auch ohne Zugriff aufs Postfach): Prüfung nicht bei jedem Abgleich, nach Stunden wieder", async () => {
    const caps = { ...ALL_WORK, teamMembers: false };
    const { jana } = await janaSetsUp(caps);
    const u = [...jana.mock.tenant.users.values()].find((x) => x.mail.toLowerCase() === JANA.toLowerCase())!;
    // Exchange: Postfach ohne Zugriff → 404 ErrorItemNotFound („Default folder … not found“), Konto gibt es
    jana.mock.inject({ method: "GET", path: /^\/users\/[^/]+\/mailFolders\/inbox/, status: 404, times: 100, body: { error: { code: "ErrorItemNotFound", message: "The specified object was not found in the store., Default folder Inbox not found." } } });
    forgetDrives();
    let clock = Date.now();
    const lukas = await harness({ mock: jana.mock, user: mail("u-lukas"), capabilities: caps, now: () => clock });
    const asked = () => jana.mock.requests.filter((r) => /^\/users\/[^/]+\/mailFolders\/inbox/.test(r.path) && (r.path.includes(u.id) || r.path.toLowerCase().includes(JANA.toLowerCase())));
    const probes = () => asked().length;
    const n = probes();
    expect(n).toBe(1);
    expect(asked()[0]!.status).toBe(404);
    for (let i = 0; i < 3; i += 1) {
      clock += 60_000;
      await lukas.sync.syncNow();
    }
    expect(probes()).toBe(n);
    clock += 7 * 60 * 60_000;
    await lukas.sync.syncNow();
    expect(probes()).toBe(n + 1);
    expect(lukas.store.getState().graph!.stewardDeleted).toBeUndefined();
  });
});

describe("Proben je Person", () => {
  it("Firmenpostfach: lesbar, kein Vollzugriff, kein Postfach", async () => {
    const h = await harness({ user: JANA });
    const info = h.store.getState().mailboxes.find((m) => m.kind === "shared")!.address;
    expect(await probeMailbox(h.sync.transport, info)).toBe("ok");
    h.mock.tenant.noAccess = new Set([info.toLowerCase()]);
    expect(await probeMailbox(h.sync.transport, info)).toBe("forbidden");
    expect(await probeMailbox(h.sync.transport, "verteiler@kerbler-vermessung.example")).toBe("notFound");
    // Kalender der Kollegin: eigene Probe statt Rolle
    expect((await pruefeKalender(h.sync.transport, ALEX, Date.now())).ok).toBe(true);
    const none = await pruefeKalender(h.sync.transport, "niemand@kerbler-vermessung.example", Date.now());
    expect(none.ok).toBe(false);
    expect(none.temp).toBeUndefined();
  });

  it("ohne Teamrollen-Freigabe: eigene Besitzer-Rolle über die eigenen Gruppen", async () => {
    const h = await harness({ user: ALEX, capabilities: { ...ALL_WORK, teamMembers: false } });
    const s = h.store.getState();
    expect(meOf(s)!.msRoles).toContain("team-owner");
    const jana = await harness({ mock: h.mock, user: JANA, capabilities: { ...ALL_WORK, teamMembers: false } });
    expect(meOf(jana.store.getState())!.msRoles ?? []).not.toContain("team-owner");
  });
});

describe("Kontowechsel nie still, Warteschlange nie verworfen", () => {
  const account = (email: string, tenantId: string): GraphAccountInfo => ({ name: email, email, tenantId, userId: `id-${email}`, scopes: [] });

  async function start(decide: "stay" | "switch", opts: { noPrevious?: boolean } = {}) {
    const mock = createMockGraph({});
    const store = testStore(emptyState());
    const base = memoryKv();
    const keys = new Set<string>();
    const kv = { get: base.get, set: async (k: string, v: unknown) => void (keys.add(k), await base.set(k, v)) };
    const auth = mockAuth("https://graph.microsoft.com");
    const real = globalThis.fetch;
    const withFetch = async <T,>(fn: () => Promise<T>) => {
      globalThis.fetch = mock.fetch;
      try {
        return await fn();
      } finally {
        globalThis.fetch = real;
      }
    };
    const decideSwitch = vi.fn(async () => decide);
    // Rust-Schicht: „bleiben“ stellt das vorige Konto wieder her, sofern sein Refresh-Token noch da ist
    const decide2 = async (keepNew: boolean) => (keepNew ? null : opts.noPrevious ? null : auth.account());
    const sync = startGraphSync(store, { auth: { ...auth, login: () => withFetch(() => auth.login()), token: (f) => withFetch(() => auth.token(f)), account: () => auth.account(), logout: async () => undefined, decideSwitch: decide2 }, kv, fetch: mock.fetch, manual: true, firstMailWindowDays: 0, decideSwitch });
    await sync.login();
    await sync.syncNow();
    store.mutate("Test", (d) => void (d.projects[0]!.name = "geändert von A"));
    await new Promise((r) => setTimeout(r, 300));
    return { store, sync, kv, keys, decideSwitch };
  }

  it("„Bei A bleiben“: neue Anmeldung verworfen, A bleibt angemeldet, Stand und Ausstehendes bleiben und gehen raus", async () => {
    const { store, sync, decideSwitch } = await start("stay");
    const a = store.getState().graph!.account!;
    const pending = sync.queue.size;
    expect(pending).toBeGreaterThan(0);
    // Refresh-Token je Konto (Prüfung 20.11.2026, Befund 4): „bleiben“ meldet nicht mehr beide ab
    const back = await sync.adopt(account("admin@x.example", a.tenantId));
    expect(back.email).toBe(a.email);
    expect(decideSwitch).toHaveBeenCalledWith({ from: a.email, to: "admin@x.example", pending });
    expect(sync.status().account!.email).toBe(a.email);
    expect(store.getState().projects.some((p) => p.name === "geändert von A")).toBe(true);
    expect(store.getState().graph!.account!.email).toBe(a.email);
    // und das Ausstehende von A geht weiter an A
    await sync.flush();
    expect(sync.queue.size).toBe(0);
  });

  it("„Bei A bleiben“ ohne Anmeldung von A: Hinweis, nichts verworfen", async () => {
    const { store, sync } = await start("stay", { noPrevious: true });
    const a = store.getState().graph!.account!;
    const pending = sync.queue.size;
    await expect(sync.adopt(account("admin@x.example", a.tenantId))).rejects.toBeInstanceOf(AccountSwitchDeclined);
    expect(sync.queue.size).toBe(pending);
    expect(store.getState().projects.some((p) => p.name === "geändert von A")).toBe(true);
  });

  it("„Mit B neu beginnen“: Ausstehendes von A wird beiseitegelegt, nicht verworfen", async () => {
    const { store, sync, kv, keys } = await start("switch");
    const a = store.getState().graph!.account!;
    const pending = sync.queue.size;
    await sync.adopt(account("admin@x.example", a.tenantId)).catch(() => undefined);
    expect(sync.queue.size).toBe(0);
    // je Konto (Mandant + Objekt-ID) mit Verzeichnis, damit es A später wieder angeboten wird
    const parked = [...keys].find((k) => k.startsWith(`queue:parked:${a.tenantId.toLowerCase()}:${a.userId!.toLowerCase()}:`));
    expect(parked).toBeTruthy();
    expect(((await kv.get(parked!)) as unknown[]).length).toBe(pending);
    expect((await kv.get<{ key: string; count: number }[]>("queue:parked"))!.find((p) => p.key === parked)!.count).toBe(pending);
  });
});
