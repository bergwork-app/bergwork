// Voraussetzungen 0.1.21 (Liste aus interne Notiz voraussetzungen; Rückmeldung: Korrekturen so schnell wie
// möglich ausliefern). Zwei Personen am selben Mock-Mandanten wie Florians Büro (Bibliothek ohne Team):
// - Anfrage ohne Schreibrecht auf personen.json: die Teams-Nachricht allein reicht, Florian sieht „Aufnehmen“
// - „Ohne Team“ gewählt: ein früher gelesenes Team nimmt keine Pläne mehr auf, der Plan wartet sichtbar
// - Hauptablage nicht lesbar (403): „Zugriff anfragen“; wieder lesbar → weg
// - Kalender nicht freigegeben: Bitte per Teams, der Kollege sieht „möchte deinen Kalender sehen“
// - gesperrte Pläne: der Besitzer sieht, woran der Kollege nicht kommt
// - alte zweite Einrichtung: archivieren (umbenennen), Wegweiser umstellen, nichts gelöscht

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { chooseAnchor, setTeam } from "../domain/einrichtung";
import { instantiate } from "../domain/templates";
import { activePrereqs, prerequisites } from "../domain/voraussetzungen";
import { anfrageArt } from "../domain/anfragen-chat";
import { folderFromLink, forgetDrives, type FolderView } from "./ablage";
import { dumpRequests, harness } from "./testing";
import { b64, drivePath, putFile, unb64 } from "./mock/store";
import { requestTeam, type PersonenHost } from "./personen-sync";
import { chatTo } from "./personen";
import { archiveRivalSetup } from "./setup-aufraeumen";
import { t } from "../i18n";
import "../i18n/voraussetzungen";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const JANA = mail("u-jana");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const userId = (h: H, address: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const host = (h: H): PersonenHost => ({ t: h.sync.transport, getState: h.store.getState, apply: (fn) => h.store.applyExternal(fn), now: Date.now });
const kinds = (h: H) => prerequisites(h.store.getState()).map((p) => p.kind);
const LINKS = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;

afterAll(() => dumpRequests());

async function office(team = true) {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN, device: () => ({ id: "g-florian", version: "0.1.21" }) });
  const tenant = florian.mock.tenant;
  const url = florian.mock.seed.state.setup!.projectsStorage.url;
  const drive = [...tenant.drives.values()].find((d) => d.webUrl === url)!;
  drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
  forgetDrives();
  const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
  const joined = florian.store.getState().graph!.joinedTeams!.find((x) => x.id === tenant.team!.id)!;
  await florian.change((d) => {
    chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
    setTeam(d, team ? { id: joined.id, name: joined.name } : null);
  });
  for (let i = 0; i < 3; i += 1) {
    await florian.pull();
    await flushAll(florian);
  }
  return { florian, drive, tenant, joined };
}

describe("0.1.21: Voraussetzungen ohne geteilte Datei, ohne Team, ohne Zugriff", () => {
  it("Anfrage ohne Schreibrecht auf personen.json: die Teams-Nachricht allein reicht, Florian sieht „Aufnehmen“ mit der Anfrage", async () => {
    const { florian, drive, tenant } = await office();
    const alex = userId(florian, MARTIN);
    tenant.team!.members = tenant.team!.members.filter((m) => m.userId !== alex);
    await florian.pull();
    forgetDrives();
    // Martin kann personen.json nicht schreiben (Hauptablage nur lesbar)
    florian.mock.inject({ method: "PUT", path: /personen\.json/, status: 403, times: 50 });
    const martin = await harness({ mock: florian.mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    const res = await requestTeam(host(martin), (name) => t("vor.requestMessage", { name, team: tenant.team!.displayName as string }), true);
    expect(res.notified).toBeGreaterThan(0);
    const file = drivePath(drive, martin.store.getState().setup!.projectsStorage.itemId!, ".bergwork/personen.json");
    expect(file ? JSON.parse(unb64(file.content!)).people?.[alex]?.request : undefined, "nicht in der Datei").toBeUndefined();
    await florian.pull();
    const row = activePrereqs(florian.store.getState()).find((p) => p.kind === "memberMissing" && p.aad === alex)!;
    expect(row, "Florian sieht es trotzdem").toBeTruthy();
    expect(row.requested, "als Anfrage (aus der Nachricht)").toBeTruthy();
  });

  it("„Ohne Team“ nach einem Team: früheres Team nimmt keinen Plan mehr auf, der Plan wartet sichtbar; nach der Wahl genau einer", async () => {
    const { florian, tenant, joined } = await office(true);
    await florian.change((d) => setTeam(d, null));
    expect(florian.store.getState().graph?.docs?.team, "gelesenes Team vergessen").toBeUndefined();
    await florian.pull();
    const before = [...tenant.plans.values()].length;
    await florian.change((d) => void instantiate(d, { id: "p-wieder-ohne", templateId: null, name: "Wieder ohne", number: "26-091", ownerId: d.me, links: LINKS }));
    await flushAll(florian);
    await florian.pull();
    expect([...tenant.plans.values()].length, "kein Plan im alten Team").toBe(before);
    expect(kinds(florian)).toContain("noTeam");
    await florian.change((d) => setTeam(d, { id: joined.id, name: joined.name }));
    await florian.pull();
    await flushAll(florian);
    expect([...tenant.plans.values()].filter((p) => String(p.title).includes("Wieder ohne"))).toHaveLength(1);
    expect(kinds(florian)).not.toContain("noTeam");
  });

  it("Hauptablage nicht lesbar (403): „Kein Zugriff auf die Hauptablage“; wieder lesbar → weg", async () => {
    const { florian, drive } = await office();
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    florian.mock.inject({ method: "GET", path: /personen\.json/, status: 403, times: 3 });
    await martin.pull();
    expect(kinds(martin)).toContain("noStorageAccess");
    await martin.pull();
    await martin.pull();
    await martin.pull();
    expect(kinds(martin)).not.toContain("noStorageAccess");
  });

  it("Kalender nicht freigegeben: Bitte per Teams; der Kollege sieht sie als „möchte deinen Kalender sehen“, „Erledigt“ blendet sie aus", async () => {
    const { florian, drive } = await office();
    forgetDrives();
    const jana = await harness({ mock: florian.mock, user: JANA, syncedLibraries: [drive.webUrl] });
    const text = t("vor.calendarMessage", { name: "Jana" });
    expect(anfrageArt(text)).toBe("calendar");
    expect(anfrageArt(t("vor.requestMessage", { name: "Florian", team: "VBP" }))).toBe("team");
    expect(anfrageArt("Hallo Jana, wie geht’s?")).toBeNull();
    expect((await chatTo(florian.sync.transport, userId(florian, FLORIAN), userId(florian, JANA), text)).ok).toBe(true);
    await jana.pull();
    const row = activePrereqs(jana.store.getState()).find((p) => p.kind === "calendarRequest")!;
    expect(row, "Jana sieht die Bitte").toBeTruthy();
    expect(row.messageId).toBeTruthy();
    jana.store.applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, handledRequests: { [row.messageId!]: new Date().toISOString() } }));
    expect(kinds(jana)).not.toContain("calendarRequest");
  });

  it("alte zweite Einrichtung: archivieren benennt nur um, Wegweiser zeigt danach auf die gültige, nichts gelöscht", async () => {
    const { florian, drive } = await office();
    const extern = drivePath(drive, drive.rootId, "Extern", true)!;
    // Martin' alte Einrichtung eine Ebene zu hoch, Wegweiser der Bibliothek zeigt auf sie
    putFile(drive, drivePath(drive, extern.id, ".bergwork", true)!.id, "einrichtung.json", b64(JSON.stringify({ format: 1, setup: { origin: { name: "Martin" } } })), "application/json");
    putFile(drive, drivePath(drive, drive.rootId, ".bergwork", true)!.id, "wegweiser.json", b64(JSON.stringify({ format: 1, einrichtung: { driveId: drive.id, itemId: extern.id }, zusatz: 1 })), "application/json");
    const valid = `${drive.id}/${florian.store.getState().setup!.projectsStorage.itemId}`;
    const n = florian.mock.allRequests().length;
    const res = await archiveRivalSetup(florian.sync.transport, `${drive.id}/${extern.id}`, valid, "Kerbler", new Date("2026-11-24T10:00:00Z"));
    expect(res).toMatchObject({ ok: true, archiv: "einrichtung.alt-2026-11-24.json", wegweiser: true });
    expect(drivePath(drive, extern.id, ".bergwork/einrichtung.json")).toBeUndefined();
    expect(drivePath(drive, extern.id, ".bergwork/einrichtung.alt-2026-11-24.json")).toBeTruthy();
    const sign = JSON.parse(unb64(drivePath(drive, drive.rootId, ".bergwork/wegweiser.json")!.content!));
    expect(sign.einrichtung).toEqual({ driveId: valid.split("/")[0], itemId: valid.split("/")[1] });
    expect(sign.zusatz, "unbekannte Felder bleiben").toBe(1);
    expect(florian.mock.allRequests().slice(n).filter((r) => r.method === "DELETE")).toEqual([]);
  });
});
