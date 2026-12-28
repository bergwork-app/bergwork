// Vertragstest „verschiedene Stände im Team“ (Rückmeldung 23.11.2026: was gilt, wenn jemand im Team anders eingerichtet
// hat oder Stände auseinanderlaufen; das gehört zu „robust“). Zwei Personen am selben Mock-Mandanten, dazu simulierte ältere (0.1.19) und
// neuere (0.1.21) App-Fassungen, die die geteilten Dateien schreiben (interne Notiz team-staende).

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State, StorageLocation } from "../domain/types";
import { chooseAnchor, rememberChoice, setTeam } from "../domain/einrichtung";
import { updateSetup } from "../domain/onboarding-setup";
import { applyProposal, applyValues, itemValues, joinRows, proposalItems, rivalOffer, rowValues, keepOwnSetup, settleItems } from "../domain/setup-join";
import { setAppVersion } from "../domain/doc-format";
import { companySetup } from "../domain/workspace";
import { personalSetupOf } from "../domain/onboarding";
import { projectToDoc, setupToDoc, applySetupDoc, type SetupDoc } from "./docs";
import { folderFromLink, forgetDrives, type FolderView } from "./ablage";
import { backupSetup, readBackup, readSetupDoc, sendProposal, settleProposal } from "./setup-join";
import { dumpRequests, harness } from "./testing";
import { drivePath, putFile, b64, newDrive, mockId } from "./mock/store";
import type { MockDrive, MockDriveItem } from "./mock/store";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const text = (item: MockDriveItem) => new TextDecoder().decode(Uint8Array.from(atob(item.content!), (c) => c.charCodeAt(0)));
const puts = (h: H, rx: RegExp) => h.mock.allRequests().filter((r) => r.method === "PUT" && rx.test(r.path));

afterAll(() => dumpRequests());
afterEach(() => setAppVersion(""));

/** projekt.json eines Projekts im Mock */
function projectFile(h: H, projectId: string): { drive: MockDrive; item: MockDriveItem; parentId: string } {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  const drive = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  const item = drivePath(drive, p.graph!.extra!.folderId!, ".bergwork/projekt.json")!;
  return { drive, item, parentId: item.parentId! };
}
const readProject = (h: H, id: string) => JSON.parse(text(projectFile(h, id).item)) as Record<string, unknown> & { variables: { key: string; value: string; formel?: string }[]; m365: Record<string, unknown> };
/** Datei „als“ eine andere App-Fassung schreiben (Mock-Konto als letzter Bearbeiter) */
function writeAs(h: H, id: string, doc: unknown, byEmail: string) {
  const f = projectFile(h, id);
  const user = [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === byEmail.toLowerCase())!;
  putFile(f.drive, f.parentId, "projekt.json", b64(JSON.stringify(doc)), "application/json", user.id as string);
}

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  return { florian, martin };
}

describe("Geteilte Dateien: neuere App-Fassung im Team", () => {
  it("Martin hat 0.1.21 (neue Felder in projekt.json): Florian mit 0.1.20 ändert eine Variable – alles Unbekannte bleibt", async () => {
    const { florian } = await team();
    const doc = readProject(florian, P);
    const key = doc.variables[0]!.key;
    // so schreibt eine spätere Fassung: neuer oberster Schlüssel, neues Feld in m365 und an einer Variablen
    writeAs(florian, P, { ...doc, zukunft: { prognose: 3 }, m365: { ...doc.m365, wiki: "w-1" }, variables: doc.variables.map((v, i) => (i === 0 ? { ...v, formel: "a+b" } : v)) }, MARTIN);
    await florian.pull();
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "Neu von Florian"));
    await flushAll(florian);
    const after = readProject(florian, P);
    expect(after.variables.find((v) => v.key === key)).toMatchObject({ value: "Neu von Florian", formel: "a+b" });
    expect(after.zukunft).toEqual({ prognose: 3 });
    expect(after.m365.wiki).toBe("w-1");
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Projekt-Emoji: die aktuelle Fassung liest und schreibt emoji in projekt.json, es bleibt bei anderen Änderungen; ohne emoji steht der Schlüssel nicht in der Datei", async () => {
    const { florian, martin } = await team();
    expect(readProject(florian, P)).not.toHaveProperty("emoji");
    // Florian wählt ein Emoji (ausdrückliche Wahl) → steht in projekt.json
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.emoji = "triangular-ruler"));
    await flushAll(florian);
    expect(readProject(florian, P).emoji).toBe("triangular-ruler");
    // Martin liest es und ändert etwas anderes: das Emoji bleibt
    await martin.pull();
    expect(martin.store.getState().projects.find((p) => p.id === P)!.emoji).toBe("triangular-ruler");
    const key = readProject(martin, P).variables[0]!.key;
    await martin.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "Martin"));
    await flushAll(martin);
    expect(readProject(martin, P).emoji).toBe("triangular-ruler");
    // „Vorschlag nehmen“: die eigene Wahl fällt weg, der Schlüssel verschwindet wieder
    await florian.pull();
    await florian.change((d) => void delete d.projects.find((p) => p.id === P)!.emoji);
    await flushAll(florian);
    expect(readProject(florian, P)).not.toHaveProperty("emoji");
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Datei verlangt eine neuere Version (minApp 0.1.21): 0.1.20 liest weiter, schreibt nie, Hinweis mit Namen und Aktualisieren", async () => {
    const { florian, martin } = await team();
    setAppVersion("0.1.20");
    const doc = readProject(florian, P);
    const key = doc.variables[0]!.key;
    const newer = { ...doc, minApp: "0.1.21", variables: doc.variables.map((v, i) => (i === 0 ? { ...v, value: "von 0.1.21" } : v)) };
    writeAs(florian, P, newer, MARTIN);
    const before = text(projectFile(florian, P).item);
    await florian.pull();
    // lesen geht weiter
    expect(florian.store.getState().projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value).toBe("von 0.1.21");
    const notice = florian.store.getState().graph!.notices!.find((n) => n.kind === "newer")!;
    expect(notice.by).toBe(martin.store.getState().people.find((p) => p.id === martin.store.getState().me)!.name);
    expect(notice.items.join()).toMatch(/Projekt/);
    // eigene Änderung: nichts geschrieben, Datei unverändert
    const putsBefore = puts(florian, /projekt\.json/).length;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "Rückmeldung 0.1.20"));
    await flushAll(florian);
    expect(puts(florian, /projekt\.json/).length).toBe(putsBefore);
    expect(text(projectFile(florian, P).item)).toBe(before);
    expect(florian.store.getState().sync.some((e) => /neuere berg:work-Version/.test(e.text))).toBe(true);
    // der nächste Abgleich holt den gespeicherten Stand zurück (nichts weicht still ab)
    await florian.pull();
    expect(florian.store.getState().projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value).toBe("von 0.1.21");
  });

  it("unbekannte Bauart (format 2): Inhalt wird nicht übernommen, bekannter Stand bleibt, nie geschrieben", async () => {
    const { florian } = await team();
    const doc = readProject(florian, P);
    const key = doc.variables[0]!.key;
    const known = florian.store.getState().projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value;
    writeAs(florian, P, { format: 2, ganzAnders: true, variables: { [key]: "neu gedeutet" } }, MARTIN);
    await florian.pull();
    expect(florian.store.getState().projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value).toBe(known);
    expect(florian.store.getState().graph!.notices!.some((n) => n.kind === "newer")).toBe(true);
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.name = d.projects.find((p) => p.id === P)!.name));
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "x"));
    await flushAll(florian);
    expect(JSON.parse(text(projectFile(florian, P).item)).format).toBe(2);
  });

  it("einrichtung.json einer neueren Fassung: unbekannte Felder (oben, in setup, in company) bleiben bei einer Änderung", async () => {
    forgetDrives();
    const jana = await harness({ fresh: true, user: FLORIAN });
    const url = jana.mock.seed.state.setup!.projectsStorage.url;
    const drive = [...jana.mock.tenant.drives.values()].find((d) => d.webUrl === url)!;
    drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau", true);
    const view = ((await folderFromLink(jana.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
    await jana.change((d) => chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z")));
    await flushAll(jana);
    const file = drivePath(drive, view.location.itemId!, ".bergwork/einrichtung.json")!;
    const doc = JSON.parse(text(file)) as Record<string, Record<string, unknown>>;
    putFile(drive, file.parentId!, "einrichtung.json", b64(JSON.stringify({ ...doc, zukunft: 1, setup: { ...doc.setup, neuesFeld: "n" }, company: { ...doc.company, rechtsform: "GmbH" } })), "application/json");
    await jana.pull();
    await jana.change((d) => updateSetup(d, { numberScheme: "{yy}-{nnn}x" }));
    await flushAll(jana);
    const after = JSON.parse(text(drivePath(drive, view.location.itemId!, ".bergwork/einrichtung.json")!)) as Record<string, Record<string, unknown>>;
    expect(after.setup!.numberScheme).toBe("{yy}-{nnn}x");
    expect(after.zukunft).toBe(1);
    expect(after.setup!.neuesFeld).toBe("n");
    expect(after.company!.rechtsform).toBe("GmbH");
  });
});

describe("0.1.19 im Team (draußen, nicht mehr änderbar)", () => {
  // Schlüssel, die 0.1.19 kennt (graph/docs.ts in release/projects-0119): alles andere schriebe 0.1.19 beim nächsten
  // Speichern weg, weil es die Datei aus seinem Stand neu schreibt
  const PROJECT_0119 = ["format", "id", "number", "name", "icon", "iconColor", "createdAt", "ownerId", "memberIds", "templateId", "templateVersion", "archived", "variables", "roles", "lastActivity", "attachmentRule", "automations", "automationOverrides", "contactSuggestions", "links", "budget", "costCenter", "tasks", "channelPins", "statuses", "folderRoles", "m365"];
  const SETUP_0119 = ["format", "company", "setup", "templates"];

  // Bewusste Ausnahme (Leitstand Projects 19.12.2026): `emoji` (selbst gewähltes Projekt-Emoji, Studie 8) ist rein
  // optisch. Speichert jemand mit 0.1.19, geht es verloren und das Projekt zeigt wieder das Emoji seiner Art; laut
  // Sichtung #352 ist keine 0.1.19 mehr im Einsatz (Notiz team-staende-offen).
  const AFTER_0119_OPTICAL = ["emoji"];

  it("0.1.20 schreibt in projekt.json und einrichtung.json nur Schlüssel, die 0.1.19 kennt (Ausnahme: das optische emoji)", () => {
    const s = seed();
    s.projects[0]!.emoji = "house-with-garden";
    for (const p of s.projects) for (const k of Object.keys(projectToDoc(s, p))) expect([...PROJECT_0119, ...AFTER_0119_OPTICAL]).toContain(k);
    for (const k of Object.keys(setupToDoc(s)!)) expect(SETUP_0119).toContain(k);
  });

  it("Martin mit 0.1.19 speichert projekt.json aus seinem Stand: Florians Termin- und Mail-Zuordnungen (eigene Dateien) bleiben", async () => {
    const { florian } = await team();
    const f = projectFile(florian, P);
    const links = { format: 1, events: { "ical-1": { by: "u-tobias", at: "2026-11-23T10:00:00Z", title: "Ortstermin" } } };
    const mails = { format: 1, mails: { "<m-1@example.org>": { by: "u-tobias", at: "2026-11-23T10:00:00Z" } } };
    putFile(f.drive, f.parentId, "termine.json", b64(JSON.stringify(links)), "application/json");
    putFile(f.drive, f.parentId, "mails.json", b64(JSON.stringify(mails)), "application/json");
    // 0.1.19: Datei aus dem eigenen Stand neu (nur bekannte Schlüssel), ohne vorher zu lesen
    const doc = readProject(florian, P);
    writeAs(florian, P, Object.fromEntries(Object.entries({ ...doc, name: doc.name }).filter(([k]) => PROJECT_0119.includes(k))), MARTIN);
    await florian.pull();
    expect(JSON.parse(text(drivePath(f.drive, f.parentId, "termine.json")!))).toEqual(links);
    expect(JSON.parse(text(drivePath(f.drive, f.parentId, "mails.json")!))).toEqual(mails);
    expect(florian.store.getState().eventLinks?.[P]?.entries["ical-1"]).toBeTruthy();
    expect(florian.store.getState().mailLinks?.[P]?.entries["<m-1@example.org>"]).toBeTruthy();
  });

  it("mails.json mit Feldern einer späteren Fassung: 0.1.20 trägt eine Zuordnung ein, die übrigen Schlüssel bleiben", async () => {
    const { florian } = await team();
    await florian.change((d) => {
      const p = d.projects.find((x) => x.id === P)!;
      if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
    });
    await flushAll(florian);
    const f = projectFile(florian, P);
    putFile(f.drive, f.parentId, "mails.json", b64(JSON.stringify({ format: 1, mails: {}, aufraeumen: { bis: "2027-01-01" } })), "application/json");
    await florian.pull();
    const msgId = "<staende-1@example.org>";
    const m = florian.mock.receive(FLORIAN, { subject: "Grenzstein", from: "erika.sommer@example.org", internetMessageId: msgId });
    await florian.pull();
    const { assignConversation } = await import("../domain/mail");
    await florian.change((d) => assignConversation(d, d.mails.find((x) => x.graph?.id === m.id)!.conversationId, P));
    await flushAll(florian);
    const after = JSON.parse(text(drivePath(f.drive, f.parentId, "mails.json")!)) as { mails: Record<string, unknown>; aufraeumen?: unknown };
    expect(after.mails[msgId]).toBeTruthy();
    expect(after.aufraeumen).toEqual({ bis: "2027-01-01" });
  });
});

/**
 * Beide richten ein, ohne voneinander zu wissen: Martin startet, bevor es eine Einrichtung gibt; dann richtet Florian
 * unter `Extern/Projekte` mit Team ein (Wegweiser in Bibliothek und Team-Ablage); danach richtet Martin – ohne
 * dazwischen abzugleichen – in seiner eigenen Bibliothek selbst ein.
 */
async function bothSetUp(own?: (d: State) => void) {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN });
  const t = florian.mock.tenant;
  const url = florian.mock.seed.state.setup!.projectsStorage.url;
  const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
  const host = new URL(url).host;
  const mdrive = newDrive(t, "Dokumente", `https://${host}/sites/Martin/Dokumente`);
  t.sites.set(`${host}:/sites/Martin`, { id: mockId("site"), webUrl: `https://${host}/sites/Martin`, drives: [mdrive.id] });
  drivePath(mdrive, mdrive.rootId, "Projekte/M-001 Eigenes", true);
  forgetDrives();
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
  forgetDrives();
  const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
  const team = florian.store.getState().graph!.joinedTeams![0]!;
  await florian.change((d) => {
    chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
    setTeam(d, { id: team.id, name: team.name });
  });
  await flushAll(florian);
  forgetDrives();
  const mine = ((await folderFromLink(martin.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
  await martin.change((d) => {
    chooseAnchor(d, mine.location, null, new Date("2026-11-21T08:00:00Z"));
    own?.(d);
  });
  await flushAll(martin);
  forgetDrives();
  await martin.pull();
  return { florian, martin, drive, view, mdrive, own: mine };
}

/**
 * Florians Einrichtung auf einer SharePoint-Seite „Buero“, die Martin weder über ein Team noch per Sync erreicht;
 * Martin hat seine eigene. `follow`: Martin folgt der Seite in SharePoint
 */
async function siteSetUp(follow: boolean) {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN });
  const t = florian.mock.tenant;
  const host = new URL(florian.mock.seed.state.setup!.projectsStorage.url).host;
  const fdrive = newDrive(t, "Dokumente", `https://${host}/sites/Buero/Dokumente`);
  const site = { id: mockId("site"), webUrl: `https://${host}/sites/Buero`, drives: [fdrive.id] };
  t.sites.set(`${host}:/sites/Buero`, site);
  drivePath(fdrive, fdrive.rootId, "Projekte/26-001 Neubau Meier", true);
  const mdrive = newDrive(t, "Dokumente", `https://${host}/sites/Martin/Dokumente`);
  t.sites.set(`${host}:/sites/Martin`, { id: mockId("site"), webUrl: `https://${host}/sites/Martin`, drives: [mdrive.id] });
  drivePath(mdrive, mdrive.rootId, "Projekte/M-001 Eigenes", true);
  forgetDrives();
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  forgetDrives();
  const view = ((await folderFromLink(florian.sync.transport, `${fdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
  await florian.change((d) => chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z")));
  await flushAll(florian);
  forgetDrives();
  const mine = ((await folderFromLink(martin.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
  await martin.change((d) => chooseAnchor(d, mine.location, null, new Date("2026-11-21T08:00:00Z")));
  await flushAll(martin);
  const martinId = [...t.users.values()].find((u) => String(u.mail).toLowerCase() === MARTIN.toLowerCase())!.id as string;
  if (follow) t.followedSites = new Map([[martinId, [site.id]]]);
  forgetDrives();
  await martin.pull();
  return { florian, martin, fdrive, view };
}

describe("Zweite Einrichtung außerhalb der eigenen Teams und Bibliotheken", () => {
  it("auf einer SharePoint-Seite, der Martin folgt: Vorschlag mit Herkunft (Seite), seine eigene gilt weiter", async () => {
    const { martin, fdrive, view } = await siteSetUp(true);
    const s = martin.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(rivalOffer(s)).toMatchObject({ anchor: `${fdrive.id}/${view.location.itemId}`, via: "site", place: "Buero" });
    // Vergleichen liest die gefundene Einrichtung
    expect((await readSetupDoc(martin.sync.transport, rivalOffer(s)!.anchor))?.setup).toBeTruthy();
  });

  it("auf einer Seite, der Martin nicht folgt: die Microsoft-Suche findet sie, Herkunft „Microsoft-Suche in Buero“", async () => {
    const { martin, fdrive, view } = await siteSetUp(false);
    const s = martin.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(rivalOffer(s)).toMatchObject({ anchor: `${fdrive.id}/${view.location.itemId}`, via: "search", place: "Buero" });
  });
});

describe("Konkurrierende Einrichtungen", () => {
  it("Martin hat schon selbst eingerichtet: sieht Florians Einrichtung als zweite, Liste seiner Abweichungen, Sicherung, Vorschlag, Wiederherstellen", async () => {
    // Martin: eigene Nummern, eigene Vorlage
    const { florian, martin, drive, view, mdrive, own } = await bothSetUp((d) => {
      updateSetup(d, { numberScheme: "M-{nnn}" });
      d.templates.push({ ...structuredClone(d.templates[0] ?? seed().templates[0]!), id: "tpl-martin", name: "Martin Vorlage" });
    });
    const ownBefore = text(drivePath(mdrive, own.location.itemId!, ".bergwork/einrichtung.json")!);
    // Florians Einrichtung erscheint als zweite (nicht nur im Protokoll), Martin' eigene gilt weiter
    let s = martin.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(rivalOffer(s)).toMatchObject({ anchor: `${drive.id}/${view.location.itemId}` });
    expect(rivalOffer(s)?.by).toBeTruthy();

    // Vergleichen: Liste (Einstellung, deine, Firma)
    const company = (await readSetupDoc(martin.sync.transport, rivalOffer(s)!.anchor))!;
    const mine = setupToDoc(s)!;
    const rows = joinRows(mine, company);
    expect(rows.map((r) => r.label)).toEqual(expect.arrayContaining(["Projektnummern", "Vorlage „Martin Vorlage“"]));
    expect(rows.find((r) => r.label === "Projektnummern")).toMatchObject({ mine: "M-{nnn}" });

    // Beitreten wie JoinDialog: erst sichern, dann nur den Ort, dann Vorschlag an den Verwalter
    const path = await backupSetup(martin.sync.transport, mine);
    const storage = (company.setup as { projectsStorage: StorageLocation }).projectsStorage;
    martin.store.applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: storage };
      rememberChoice(d, storage);
    });
    await martin.pull();
    s = martin.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(rivalOffer(s)).toBeNull();
    const nums = rows.find((r) => r.label === "Projektnummern")!;
    const me = s.people.find((p) => p.id === s.me)!;
    await sendProposal(martin.sync.transport, storage, { by: { id: me.id, email: me.email, name: me.name }, at: new Date().toISOString(), values: rowValues(mine, nums.key), labels: [nums.label] }, me.email.toLowerCase());
    // seine eigene Einrichtung am alten Ort ist unberührt, nichts gelöscht
    expect(text(drivePath(mdrive, own.location.itemId!, ".bergwork/einrichtung.json")!)).toBe(ownBefore);
    expect(martin.mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
    // Sicherung im eigenen App-Ordner, lesbar
    const backup = (await readBackup(martin.sync.transport, path))!;
    expect((backup.setup as { numberScheme?: string }).numberScheme).toBe("M-{nnn}");
    expect(backup.templates!.some((x) => x.name === "Martin Vorlage")).toBe(true);

    // Florian (Verwalter) sieht den Vorschlag und übernimmt ihn
    await florian.pull();
    const prop = florian.store.getState().graph!.proposals!.find((p) => p.by.email === me.email)!;
    expect(prop.labels).toEqual(["Projektnummern"]);
    await florian.change((d) => void applyProposal(d, prop));
    await flushAll(florian);
    expect(JSON.parse(text(drivePath(drive, view.location.itemId!, ".bergwork/einrichtung.json")!)).setup.numberScheme).toBe("M-{nnn}");

    // Martin stellt seine Einrichtung wieder her: zurück an seinen Ort, mit seinen Werten
    martin.store.applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: (backup.setup as SetupDoc["setup"]).projectsStorage };
      rememberChoice(d, (backup.setup as SetupDoc["setup"]).projectsStorage);
    });
    await martin.pull();
    s = martin.store.getState();
    if (s.setup?.origin?.at !== (backup.setup as SetupDoc["setup"]).origin?.at) martin.store.mutate("wiederherstellen", (d) => applySetupDoc(d, backup as SetupDoc));
    expect(martin.store.getState().setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(martin.store.getState().templates.some((x) => x.name === "Martin Vorlage")).toBe(true);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Vorschlag je Punkt: Florian übernimmt einen, verwirft den anderen; ein neuerer Vorschlag bleibt unberührt", async () => {
    const { florian, martin, drive, view } = await bothSetUp((d) => {
      updateSetup(d, { numberScheme: "M-{nnn}" });
      d.templates.push({ ...structuredClone(d.templates[0] ?? seed().templates[0]!), id: "tpl-martin", name: "Martin Vorlage" });
    });
    let s = martin.store.getState();
    const company = (await readSetupDoc(martin.sync.transport, rivalOffer(s)!.anchor))!;
    const mine = setupToDoc(s)!;
    const rows = joinRows(mine, company).filter((r) => r.label === "Projektnummern" || r.label === "Vorlage „Martin Vorlage“");
    expect(rows.length).toBe(2);
    const storage = (company.setup as { projectsStorage: StorageLocation }).projectsStorage;
    martin.store.applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: storage };
      rememberChoice(d, storage);
    });
    await martin.pull();
    s = martin.store.getState();
    const me = s.people.find((p) => p.id === s.me)!;
    const values = Object.assign({}, ...rows.map((r) => rowValues(mine, r.key)));
    await sendProposal(martin.sync.transport, storage, { by: { id: me.id, email: me.email, name: me.name }, at: "2026-11-24T08:00:00.000Z", values, labels: rows.map((r) => r.label) }, me.email.toLowerCase());

    await florian.pull();
    const prop = florian.store.getState().graph!.proposals!.find((p) => p.by.email === me.email)!;
    const items = proposalItems(florian.store.getState(), prop);
    expect(items.map((x) => x.label)).toEqual(["Projektnummern", "Vorlage „Martin Vorlage“"]);
    expect(items[0]).toMatchObject({ proposed: "M-{nnn}" });
    // Projektnummern übernehmen (wie der Dialog „Vorschlag von …“), die Vorlage noch offen lassen
    const nums = items[0]!.key;
    let rest: ReturnType<typeof settleItems> = null;
    await florian.change((d) => {
      applyValues(d, itemValues(prop, [nums]));
      rest = settleItems(d, prop, [nums]);
    });
    const left = rest as ReturnType<typeof settleItems>;
    expect(left?.labels).toEqual(["Vorlage „Martin Vorlage“"]);
    await settleProposal(florian.sync.transport, florian.store.getState().setup!.projectsStorage, prop, left);
    await flushAll(florian);
    const setupFile = () => JSON.parse(text(drivePath(drive, view.location.itemId!, ".bergwork/einrichtung.json")!)) as SetupDoc;
    expect(setupFile().setup.numberScheme).toBe("M-{nnn}");
    const proposals = () => JSON.parse(text(drivePath(drive, view.location.itemId!, ".bergwork/vorschlaege.json")!)) as { proposals: Record<string, { at: string; labels: string[]; values: Record<string, unknown> }> };
    const key = me.email.toLowerCase();
    expect(Object.keys(proposals().proposals[key]!.values)).toEqual([items[1]!.key]);
    expect(proposals().proposals[key]!.labels).toEqual(["Vorlage „Martin Vorlage“"]);

    // Vorlage verwerfen: Eintrag weg, Vorlage nicht in der Einrichtung
    await florian.pull();
    const open = florian.store.getState().graph!.proposals!.find((p) => p.by.email === me.email)!;
    await florian.change((d) => void (rest = settleItems(d, open, [items[1]!.key])));
    await settleProposal(florian.sync.transport, florian.store.getState().setup!.projectsStorage, open, null);
    await flushAll(florian);
    expect(proposals().proposals[key]).toBeUndefined();
    expect(setupFile().templates?.some((x) => x.name === "Martin Vorlage")).toBe(false);

    // Martin schlägt neu vor, während Florian noch einen alten Stand vor sich hat: der neue bleibt stehen
    await sendProposal(martin.sync.transport, storage, { by: { id: me.id, email: me.email, name: me.name }, at: "2026-11-24T09:00:00.000Z", values: rowValues(mine, rows[1]!.key), labels: [rows[1]!.label] }, key);
    await settleProposal(florian.sync.transport, florian.store.getState().setup!.projectsStorage, open, null);
    expect(proposals().proposals[key]?.at).toBe("2026-11-24T09:00:00.000Z");
  });

  it("„Eigene behalten“ blendet die zweite Einrichtung dauerhaft aus (folgt dem Konto)", async () => {
    const { martin } = await bothSetUp();
    expect(rivalOffer(martin.store.getState())).not.toBeNull();
    await martin.change((d) => keepOwnSetup(d));
    await flushAll(martin);
    expect(rivalOffer(martin.store.getState())).toBeNull();
    expect(personalSetupOf(martin.store.getState()).keptSetups?.length).toBe(1);
  });

  it("beide richten gleichzeitig am selben Ort ein: der Zweite überschreibt nicht, er bekommt „dort beitreten“", async () => {
    forgetDrives();
    const florian = await harness({ fresh: true, user: FLORIAN });
    const url = florian.mock.seed.state.setup!.projectsStorage.url;
    const drive = [...florian.mock.tenant.drives.values()].find((d) => d.webUrl === url)!;
    drivePath(drive, drive.rootId, "Gemeinsam/Projekte", true);
    const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Gemeinsam/Projekte`)) as { view: FolderView }).view;
    // Martin' Gerät: zwischen seiner Prüfung („noch keine Einrichtung da“) und seinem Schreiben legt Florian sie an
    let raced = false;
    const base = florian.mock;
    const fetchRace: typeof fetch = async (input, init) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!raced && (init?.method ?? "GET") === "PUT" && u.includes(".bergwork/einrichtung.json")) {
        raced = true;
        await florian.change((d) => chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z")));
        await flushAll(florian);
      }
      return base.fetch(input, init);
    };
    const mockRace = new Proxy(base, { get: (t, k) => (k === "fetch" ? fetchRace : (t as unknown as Record<string | symbol, unknown>)[k]) });
    forgetDrives();
    const martin = await harness({ fresh: true, mock: mockRace, user: MARTIN });
    await martin.change((d) => chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:01Z")));
    await flushAll(martin);
    expect(raced).toBe(true);
    const doc = JSON.parse(text(drivePath(drive, view.location.itemId!, ".bergwork/einrichtung.json")!)) as SetupDoc;
    expect(doc.setup.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(martin.store.getState().sync.some((e) => /schon eine andere berg:work-Einrichtung/.test(e.text))).toBe(true);
  });
});
