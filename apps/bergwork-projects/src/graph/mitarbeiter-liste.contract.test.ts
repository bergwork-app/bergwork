// Mitarbeiterliste und Personen-IDs im Team (Rückmeldung 23.11.2026: zwei Geräte zeigen verschiedene Mitarbeiter an; dazu: Florians Projektleitung kam bei Martin nicht an). Zwei Personen am selben
// Mock-Mandanten (interne Notiz different-colleague-lists):
// - Einrichtung ohne gemeinsames Team (Florians Büro: Bibliothek, die an kein Team hängt): jedes Gerät sammelte seine
//   Kollegen aus den eigenen Chats, Terminen und Mails. Jetzt schreibt das Verwalter-Gerät seine Liste daneben.
// - Mit Team, aber Martin kann die Mitglieder nicht lesen: die Liste der Einrichtung gilt.
// - Kannte ein Gerät Florian zuerst nur aus Mails, führte es ihn unter einer anderen ID: „Projektleitung“ fand niemanden.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { chooseAnchor, employees, ownStaff, rivalOffer, setTeam } from "../domain/einrichtung";
import { companyExists } from "../domain/firstrun";
import { ALL_WORK } from "./capabilities";
import { setupToDoc } from "./docs";
import { folderFromLink, forgetDrives, type FolderView } from "./ablage";
import { personId } from "./map";
import { mailPersonId } from "./person-ids";
import { dumpRequests, harness } from "./testing";
import { b64, drivePath, mailbox, mockId, newDrive, putFile, unb64, type MockDrive, type MockDriveItem } from "./mock/store";
import { recentLog } from "../platform/applog";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const reqs = (h: H, method: string, rx: RegExp, from = 0) => h.mock.allRequests().slice(from).filter((r) => r.method === method && rx.test(r.path));
const logHas = (rx: RegExp) => recentLog().some((l) => rx.test(l));
const addresses = (list: { email: string }[]) => list.map((p) => p.email.toLowerCase()).sort();
const userId = (h: H, address: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const personOf = (h: H, address: string) => h.store.getState().people.filter((p) => p.email.toLowerCase() === address.toLowerCase());
const ROSTER = /\.bergwork\/mitarbeiter\.json/;

/** Gerät, dessen Netz für passende Pfade abbricht */
const offlineFor = (rx: RegExp, state: { on: boolean }, method?: string) => (f: typeof fetch): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (state.on && rx.test(decodeURIComponent(url)) && (!method || (init?.method ?? "GET") === method)) throw new TypeError("Failed to fetch");
  return f(input, init);
}) as typeof fetch;

/** Mail in den Posteingang einer Person (der Mock stellt sie beim nächsten Abgleich zu) */
function mailTo(h: H, address: string, from: { name: string; address: string }) {
  const mb = mailbox(h.mock.tenant, address);
  const inbox = [...mb.folders.values()].find((x) => x._wellKnown === "inbox")!;
  const id = mockId("AAMkAD-msg-");
  mb.messages.set(id, { id, conversationId: `AAQkAD-conv-${id}`, parentFolderId: inbox.id, subject: "Hallo", body: { contentType: "text", content: "Hallo" }, from: { emailAddress: from }, toRecipients: [{ emailAddress: { name: "", address } }], ccRecipients: [], bccRecipients: [], receivedDateTime: new Date().toISOString(), sentDateTime: new Date().toISOString(), isRead: false, isDraft: false, flag: { flagStatus: "notFlagged" }, categories: [], hasAttachments: false, changeKey: mockId("CQAAAB"), _attachments: [], _seq: h.mock.tenant.seq });
  mb.log.push({ seq: h.mock.tenant.seq++, folder: inbox.id as string, id, type: "upsert" });
}

afterAll(() => dumpRequests());

// ---------------------------------------------------------------- Einrichtung ohne Team (Florians Büro)

const FLORIAN = mail("u-alex");
const MARTIN = mail("u-jana");

/**
 * Florians Büro: Projekte in `Extern/Projekte` einer SharePoint-Bibliothek ohne Team; ältere Einrichtung ohne Team,
 * Florians Start hat sie in die Hauptablage gebracht (graph/setup-move.ts)
 */
async function office() {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN });
  const mock = florian.mock;
  const t = mock.tenant;
  const url = mock.seed.state.setup!.projectsStorage.url;
  const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
  const projects = drivePath(drive, drive.rootId, "Extern/Projekte", true)!;
  drivePath(drive, projects.id, "26-001 Neubau Meier", true);
  const doc = setupToDoc({ ...seed() })! as unknown as { setup: Record<string, unknown> };
  const { origin: _o, steward: _s, history: _h, teamId: _t, teamSource: _ts, ...legacy } = doc.setup;
  void [_o, _s, _h, _t, _ts];
  doc.setup = { ...legacy, projectsStorage: { kind: "sharepoint", site: "Projekte", library: "Dokumente", url, path: "Extern/Projekte" } };
  const own = t.drives.get(t.userDrives.get(userId(florian, FLORIAN))!)!;
  putFile(own, drivePath(own, own.rootId, "Apps/Bergwork Projects", true)!.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
  // 1. Abgleich: App-Ordner, 2.: Umzug in die Hauptablage, 3.: dort gelesen → Mitarbeiterliste
  for (let i = 0; i < 3; i += 1) {
    await florian.pull();
    await flushAll(florian);
  }
  return { mock, drive, projects, florian };
}

const rosterFile = (drive: MockDrive, projects: MockDriveItem) => {
  const item = drivePath(drive, projects.id, ".bergwork/mitarbeiter.json");
  return item ? (JSON.parse(unb64(item.content!)) as { format: number; source: string; teamId?: string; members: { aad: string; email: string; role: string }[] }) : null;
};

describe("Einrichtung ohne gemeinsames Team: alle sehen die Kollegenliste des Verwalter-Geräts (0.1.20)", () => {
  it("Ursache belegt (Martin' Gerät sammelt eigene Kollegen aus seinen Mails); jetzt dieselbe Liste wie bei Florian", async () => {
    const { mock, drive, projects, florian } = await office();
    const domain = FLORIAN.split("@")[1]!;
    // nur Martin hat Mail von der Praktikantin; nur Florian vom Steuerberater-Kollegen im Haus
    mailTo(florian, MARTIN, { name: "Pia Praktikantin", address: `pia@${domain}` });
    mailTo(florian, FLORIAN, { name: "Bernd Buchhaltung", address: `bernd@${domain}` });
    await florian.pull();
    await flushAll(florian);
    const file = rosterFile(drive, projects)!;
    expect(file).toMatchObject({ format: 1, source: "colleagues" });
    expect(file.teamId).toBeUndefined();
    expect(file.members.map((m) => m.email)).toEqual(expect.arrayContaining([FLORIAN.toLowerCase(), `bernd@${domain}`]));
    // nichts Persönliches: nur Entra-ID, Name, Adresse, Rolle
    for (const m of file.members) expect(Object.keys(m).sort()).toEqual(["aad", "email", "name", "role"]);

    const before = mock.allRequests().length;
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    const ms = martin.store.getState();
    expect(companyExists(ms)).toBe(true);
    // Ursache: was Martin' Gerät selbst sammelt, weicht ab (Pia kennt nur er)
    expect(addresses(ownStaff(ms).list)).toContain(`pia@${domain}`);
    expect(addresses(employees(florian.store.getState()).list)).not.toContain(`pia@${domain}`);
    // jetzt: dieselbe Liste wie Florian
    expect(addresses(employees(ms).list)).toEqual(addresses(employees(florian.store.getState()).list));
    expect(addresses(employees(ms).list)).toContain(`bernd@${domain}`);
    // nur das Verwalter-Gerät schreibt die Liste
    expect(reqs(martin, "PUT", ROSTER, before)).toEqual([]);
    // Martin ist mit Florians Einrichtung verbunden (Unternehmenseinstellungen „Verbunden seit“)
    expect(ms.personalSetup?.[ms.me]?.joinedSetup).toMatchObject({ anchor: `${drive.id}/${projects.id}`, originAt: ms.setup!.origin!.at });
    expect(martin.mock.violations ?? []).toEqual([]);
  });

  it("neue Kollegin bei Florian: Liste wird einmal neu geschrieben, Martin sieht sie beim nächsten Abgleich; ohne Änderung kein Schreiben", async () => {
    const { mock, drive, florian } = await office();
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    const n = reqs(florian, "PUT", ROSTER).length;
    await florian.pull();
    await flushAll(florian);
    expect(reqs(florian, "PUT", ROSTER).length).toBe(n);
    const domain = FLORIAN.split("@")[1]!;
    mailTo(florian, FLORIAN, { name: "Clara Neu", address: `clara@${domain}` });
    await florian.pull();
    await flushAll(florian);
    expect(reqs(florian, "PUT", ROSTER).length).toBe(n + 1);
    await martin.pull();
    expect(addresses(employees(martin.store.getState()).list)).toContain(`clara@${domain}`);
  });
});

// ---------------------------------------------------------------- Mit Team: Martin kann die Mitglieder nicht lesen

const TOBIAS = mail("u-tobias");
const ALEX = mail("u-alex");

describe("Gemeinsames Team: wer die Mitglieder nicht lesen kann, nimmt die Liste der Einrichtung (0.1.20)", () => {
  /** Florian richtet unter `Extern/Projekte` mit gemeinsamem Team ein (aktuelle Fassung: Ursprung, Verwalter, Team-ID) */
  async function teamSetUp() {
    forgetDrives();
    const florian = await harness({ fresh: true, user: TOBIAS });
    const t = florian.mock.tenant;
    const url = florian.mock.seed.state.setup!.projectsStorage.url;
    const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
    drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
    forgetDrives();
    const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
    const team = florian.store.getState().graph!.joinedTeams!.find((x) => x.id === t.team!.id)!;
    await florian.change((d) => {
      chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
      setTeam(d, { id: team.id, name: team.name });
    });
    for (let i = 0; i < 3; i += 1) {
      await florian.pull();
      await flushAll(florian);
    }
    return { florian, drive };
  }
  async function team(martinCaps = { ...ALL_WORK, teamMembers: false }) {
    const { florian, drive } = await teamSetUp();
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: ALEX, capabilities: martinCaps, syncedLibraries: [drive.webUrl] });
    return { florian, martin };
  }
  const anchorOf = (h: H) => h.store.getState().graph!.docs!.setup!.extra!.anchor!;
  const fileOf = (h: H) => {
    const [driveId, itemId] = anchorOf(h).split("/");
    const item = drivePath(h.mock.tenant.drives.get(driveId!)!, itemId!, ".bergwork/mitarbeiter.json");
    return item ? JSON.parse(unb64(item.content!)) : null;
  };

  it("Florians Gerät schreibt die Teammitglieder; Martin (ohne Freigabe „Rollen aus dem Team“) sieht dieselben, mit Rollen", async () => {
    const { florian, martin } = await team();
    const file = fileOf(florian);
    const teamMembers = florian.mock.tenant.team!.members as { userId?: string }[];
    expect(file).toMatchObject({ format: 1, source: "team", teamId: florian.store.getState().setup!.teamId });
    expect(file.members.length).toBe(teamMembers.filter((m) => m.userId).length);
    const ms = martin.store.getState();
    expect(addresses(employees(ms).list)).toEqual(addresses(employees(florian.store.getState()).list));
    // Florian steht als Besitzer da (Chef-Rolle für Rechte), auch auf Martin' Gerät
    const tob = personOf(martin, TOBIAS)[0]!;
    expect(tob.id).toBe(personId(userId(martin, TOBIAS)));
    expect(tob.msRoles).toEqual(expect.arrayContaining([file.members.find((m: { aad: string; role: string }) => m.aad === userId(martin, TOBIAS))!.role === "owner" ? "team-owner" : "team-member"]));
  });

  it("Einrichtung ohne Team-ID (ältere Fassung): Florians Gerät hält das Team einmal fest, alle lesen dasselbe Team", async () => {
    const { florian } = await team();
    const [driveId, itemId] = anchorOf(florian).split("/");
    const drive = florian.mock.tenant.drives.get(driveId!)!;
    const file = drivePath(drive, itemId!, ".bergwork/einrichtung.json")!;
    const doc = JSON.parse(unb64(file.content!));
    const teamId = doc.setup.teamId;
    delete doc.setup.teamId;
    delete doc.setup.teamSource;
    putFile(drive, file.parentId!, "einrichtung.json", b64(JSON.stringify(doc)), "application/json", userId(florian, ALEX));
    // neuer Start bei Florian
    forgetDrives();
    const again = await harness({ mock: florian.mock, user: TOBIAS });
    await flushAll(again);
    expect(JSON.parse(unb64(drivePath(drive, itemId!, ".bergwork/einrichtung.json")!.content!)).setup.teamId).toBe(teamId);
    expect(logHas(/gemeinsames Team in der Einrichtung festgehalten/)).toBe(true);
  });

  it("Martin mit 0.1.19 schreibt einrichtung.json aus seinem Stand: mitarbeiter.json bleibt unberührt, Martin' 0.1.20-Gerät nutzt sie weiter", async () => {
    const { florian, martin } = await team();
    const before = JSON.stringify(fileOf(florian));
    const [driveId, itemId] = anchorOf(florian).split("/");
    const drive = florian.mock.tenant.drives.get(driveId!)!;
    const file = drivePath(drive, itemId!, ".bergwork/einrichtung.json")!;
    // 0.1.19: Einrichtung aus dem eigenen Stand neu (kennt nur seine Schlüssel – teamId gehört dazu)
    putFile(drive, file.parentId!, "einrichtung.json", b64(JSON.stringify(setupToDoc(martin.store.getState()))), "application/json", userId(florian, ALEX));
    await florian.pull();
    await flushAll(florian);
    await martin.pull();
    expect(JSON.stringify(fileOf(florian))).toBe(before);
    expect(addresses(employees(martin.store.getState()).list)).toEqual(addresses(employees(florian.store.getState()).list));
  });

  it("Schreiben abgelehnt (403): ein Versuch je Start, Protokoll; 429/offline: der nächste Abgleich holt es nach", async () => {
    const { florian: first } = await teamSetUp();
    const mock = first.mock;
    // Liste weg, Verwalter-Gerät neu gestartet: 403
    const anchor = anchorOf(first);
    const [driveId, itemId] = anchor.split("/");
    const drive = mock.tenant.drives.get(driveId!)!;
    const del = () => {
      const item = drivePath(drive, itemId!, ".bergwork/mitarbeiter.json");
      if (item) drive.items.delete(item.id);
    };
    del();
    mock.inject({ method: "PUT", path: ROSTER, status: 403, times: 1 });
    forgetDrives();
    const a = await harness({ mock, user: TOBIAS });
    await a.pull();
    expect(reqs(a, "PUT", ROSTER).filter((r) => r.status === 403).length).toBe(1);
    expect(logHas(/Mitarbeiterliste nicht geschrieben: HTTP 403/)).toBe(true);
    // 429 auch nach den Wiederholungen: der nächste Abgleich schreibt sie
    del();
    mock.inject({ method: "PUT", path: ROSTER, status: 429, retryAfter: 0, times: 5 });
    forgetDrives();
    const b = await harness({ mock, user: TOBIAS });
    for (let i = 0; i < 3 && !logHas(/Mitarbeiterliste nicht geschrieben: HTTP 429/); i += 1) await b.pull();
    expect(logHas(/Mitarbeiterliste nicht geschrieben: HTTP 429/)).toBe(true);
    await b.pull();
    expect(drivePath(drive, itemId!, ".bergwork/mitarbeiter.json")).toBeTruthy();
    // offline beim Schreiben: ebenso
    del();
    const net = { on: true };
    forgetDrives();
    const c = await harness({ mock, user: TOBIAS, wrapFetch: offlineFor(/mitarbeiter\.json/, net, "PUT") });
    for (let i = 0; i < 3 && !logHas(/Mitarbeiterliste nicht geschrieben: HTTP 0/); i += 1) await c.pull();
    expect(logHas(/Mitarbeiterliste nicht geschrieben: HTTP 0/)).toBe(true);
    expect(drivePath(drive, itemId!, ".bergwork/mitarbeiter.json")).toBeFalsy();
    net.on = false;
    await c.pull();
    expect(drivePath(drive, itemId!, ".bergwork/mitarbeiter.json")).toBeTruthy();
  });

  it("Liste nicht lesbar (403/429): letzter Stand bleibt, niemand verschwindet", async () => {
    const { florian, martin } = await team();
    const list = addresses(employees(martin.store.getState()).list);
    // Liste ändern lassen, damit Martin neu lesen müsste, dann das Lesen sperren
    martin.mock.inject({ method: "GET", path: ROSTER, status: 403, times: 3 });
    await martin.pull();
    expect(addresses(employees(martin.store.getState()).list)).toEqual(list);
    martin.mock.inject({ method: "GET", path: ROSTER, status: 429, retryAfter: 0, times: 20 });
    await martin.pull();
    expect(addresses(employees(martin.store.getState()).list)).toEqual(list);
    void florian;
  });
});

// ---------------------------------------------------------------- Eine Person, eine ID

describe("Eine Person, eine ID auf allen Geräten: Projektleitung kommt an (0.1.20)", () => {
  async function team() {
    forgetDrives();
    const florian = await harness({ user: TOBIAS });
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: ALEX });
    return { florian, martin };
  }

  it("Martin kannte Florian zuerst nur aus Mails (Adress-ID, 0.1.19-Stand): Florian bekommt seine gemeinsame ID, Verweise ziehen mit, Projektleitung kommt an", async () => {
    const { florian, martin } = await team();
    const P = martin.store.getState().projects.find((p) => p.graph?.extra?.folderId)!.id;
    const aad = userId(martin, TOBIAS);
    const old = mailPersonId(TOBIAS);
    // Stand eines 0.1.19-Geräts: Florian unter der Adress-ID (mit bzw. ohne Entra-ID), eine Aufgabe ihm zugewiesen
    martin.store.applyExternal((d) => {
      const p = d.people.find((x) => x.email.toLowerCase() === TOBIAS.toLowerCase())!;
      const was = p.id;
      p.id = old;
      delete p.graph;
      for (const t of d.tasks) t.assigneeIds = t.assigneeIds.map((x) => (x === was ? old : x));
      const t = d.tasks.find((x) => x.projectId === P && !x.deleted)!;
      t.assigneeIds = [...new Set([...t.assigneeIds, old])];
      for (const pr of d.projects) {
        if (pr.ownerId === was) pr.ownerId = old;
        pr.memberIds = pr.memberIds.map((x) => (x === was ? old : x));
      }
    });
    // Florian setzt sich als Projektleitung (seine ID: personId(Entra-ID))
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = d.me));
    await flushAll(florian);
    await martin.pull();
    const s = martin.store.getState();
    const tob = personOf(martin, TOBIAS);
    expect(tob.length).toBe(1);
    expect(tob[0]!.id).toBe(personId(aad));
    expect(s.projects.find((p) => p.id === P)!.ownerId).toBe(tob[0]!.id);
    // keine Adress-ID mehr irgendwo im Zustand
    expect(JSON.stringify({ ...s, people: [] })).not.toContain(old);
    expect(s.tasks.filter((t) => t.assigneeIds.includes(tob[0]!.id)).length).toBeGreaterThan(0);
  });

  it("Projektdatei von Martin' 0.1.19-Gerät mit Florians Adress-ID: Florians Gerät löst sie auf (keine doppelten Mitglieder)", async () => {
    const { florian } = await team();
    const fs0 = florian.store.getState();
    const p = fs0.projects.find((x) => x.graph?.extra?.folderId)!;
    const drive = florian.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    const item = drivePath(drive, p.graph!.extra!.folderId!, ".bergwork/projekt.json")!;
    const doc = JSON.parse(unb64(item.content!));
    const old = mailPersonId(TOBIAS);
    doc.ownerId = old;
    doc.memberIds = [...new Set([...(doc.memberIds as string[]), old, fs0.me])];
    putFile(drive, item.parentId!, "projekt.json", b64(JSON.stringify(doc)), "application/json", userId(florian, ALEX));
    await florian.pull();
    const after = florian.store.getState().projects.find((x) => x.id === p.id)!;
    expect(after.ownerId).toBe(fs0.me);
    expect(after.memberIds.filter((x) => x === fs0.me).length).toBe(1);
    expect(after.memberIds).not.toContain(old);
  });
});

// ---------------------------------------------------------------- Zwei Einrichtungen

describe("Zwei Einrichtungen: deutlich sichtbar, auch wenn Florians nur über die Microsoft-Suche auffindbar ist (0.1.20)", () => {
  it("Martin hat selbst eingerichtet; Florians Einrichtung liegt auf einer Seite ohne Team/Sync → Banner „zweite Einrichtung … Vergleichen“", async () => {
    const { mock, drive, projects } = await office();
    const t = mock.tenant;
    const host = new URL(drive.webUrl).host;
    const mdrive = newDrive(t, "Dokumente", `https://${host}/sites/Martin/Dokumente`);
    t.sites.set(`${host}:/sites/Martin`, { id: mockId("site"), webUrl: `https://${host}/sites/Martin`, drives: [mdrive.id] });
    drivePath(mdrive, mdrive.rootId, "Projekte/M-001 Eigenes", true);
    // Martin richtet ein, solange die Suche Florians Einrichtung noch nicht kennt (Index hinkt nach)
    t.unindexed = new Set(t.drives.keys());
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    forgetDrives();
    const mine = ((await folderFromLink(martin.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
    await martin.change((d: State) => chooseAnchor(d, mine.location, null, new Date("2026-11-21T08:00:00Z")));
    await flushAll(martin);
    // neuer Start: Florians Einrichtung nur über die Suche erreichbar (keine gemeinsame Bibliothek, kein Team)
    t.unindexed = new Set();
    forgetDrives();
    const again = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    const s = again.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(rivalOffer(s)).toMatchObject({ anchor: `${drive.id}/${projects.id}` });
    expect(logHas(/zweite Einrichtung gefunden \(Microsoft-Suche\)/)).toBe(true);
    // die eigene Einrichtung gilt nicht als zweite
    expect(rivalOffer(s)!.at).not.toBe(s.setup!.origin!.at);
    // Florian sieht Martin' Einrichtung ebenso (Martin ist nicht verbunden)
    forgetDrives();
    const florian = await harness({ mock, user: FLORIAN });
    expect(rivalOffer(florian.store.getState())?.by).toBeTruthy();

    // Martin tritt Florians Einrichtung bei (wie JoinDialog: nur der Ort); seine eigene bleibt liegen, wird aber nicht
    // mehr als zweite gemeldet – auch nicht bei Florian, sobald Martin verbunden ist
    const storage = (await import("./setup-join")).readSetupDoc;
    const company = (await storage(again.sync.transport, rivalOffer(s)!.anchor))!;
    again.store.applyExternal((d) => void (d.setup = { ...d.setup!, projectsStorage: (company.setup as { projectsStorage: NonNullable<State["setup"]>["projectsStorage"] }).projectsStorage }));
    await again.pull();
    await flushAll(again);
    expect(again.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    // zweites Gerät von Martin (synchronisiert Florians Bibliothek, nicht die alte eigene): findet Florians; die Suche
    // nach einer zweiten findet seine alte eigene – die wird nicht gemeldet
    forgetDrives();
    const before = mock.allRequests().length;
    const third = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    expect(mock.allRequests().slice(before).filter((r) => r.method === "POST" && r.path === "/search/query").length).toBe(1);
    expect(third.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(rivalOffer(third.store.getState())).toBeNull();
    forgetDrives();
    const florian2 = await harness({ mock, user: FLORIAN });
    expect(rivalOffer(florian2.store.getState())).toBeNull();
    expect(mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
  });
});

// ---------------------------------------------------------------- Gemerkte Einrichtung (alle Geräte einer Person)

describe("Beigetreten ist gemerkt: jedes Gerät der Person nimmt zuerst diese Einrichtung (0.1.20)", () => {
  const appFile = (h: H, address: string) => {
    const t = h.mock.tenant;
    const own = t.drives.get(t.userDrives.get(userId(h, address))!)!;
    return { own, item: drivePath(own, own.rootId, "Apps/Bergwork Projects/einstellungen.json") };
  };
  const remembered = (h: H, address: string) => {
    const { item } = appFile(h, address);
    return item ? (JSON.parse(unb64(item.content!)) as Record<string, unknown>)["setup.joinedSetup"] as { anchor: string; originAt?: string } | undefined : undefined;
  };

  /**
   * Florians Büro; Martin hat zuerst selbst eingerichtet (eigene Bibliothek, Gerät A), dann ist er auf Gerät A Florians
   * Einrichtung beigetreten (wie JoinDialog: nur der Ort). Seine eigene Datei bleibt liegen.
   */
  async function joined() {
    const o = await office();
    const t = o.mock.tenant;
    const host = new URL(o.drive.webUrl).host;
    const mdrive = newDrive(t, "Dokumente", `https://${host}/sites/Martin/Dokumente`);
    t.sites.set(`${host}:/sites/Martin`, { id: mockId("site"), webUrl: `https://${host}/sites/Martin`, drives: [mdrive.id] });
    drivePath(mdrive, mdrive.rootId, "Projekte/M-001 Eigenes", true);
    // Martin' eigenes OneDrive (persönliche Einstellungen im App-Ordner)
    const uid = userId(o.florian, MARTIN);
    const od = newDrive(t, "OneDrive", `https://${host.replace(".sharepoint", "-my.sharepoint")}/personal/martin/Documents`, uid);
    t.userDrives.set(uid, od.id);
    t.unindexed = new Set(t.drives.keys());
    forgetDrives();
    const a = await harness({ mock: o.mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    forgetDrives();
    const mine = ((await folderFromLink(a.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
    await a.change((d: State) => chooseAnchor(d, mine.location, null, new Date("2026-11-21T08:00:00Z")));
    await flushAll(a);
    await a.pull();
    await flushAll(a);
    t.unindexed = new Set();
    const ownAnchor = `${mdrive.id}/${mine.location.itemId}`;
    expect(remembered(a, MARTIN)?.anchor).toBe(ownAnchor);
    return { ...o, mdrive, a, ownAnchor };
  }
  const join = async (h: H, drive: MockDrive, projects: MockDriveItem) => {
    const { rememberChoice } = await import("../domain/einrichtung");
    const view = ((await folderFromLink(h.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
    h.store.applyExternal((d) => {
      d.setup = { ...d.setup!, projectsStorage: view.location };
      rememberChoice(d, view.location);
    });
    await h.pull();
    await flushAll(h);
    expect(h.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(remembered(h, MARTIN)).toMatchObject({ anchor: `${drive.id}/${projects.id}`, originAt: h.store.getState().setup!.origin!.at });
  };

  it("neues Gerät, das noch die alte eigene Bibliothek synchronisiert: nimmt Florians Einrichtung, nie still die alte", async () => {
    const { mock, drive, projects, mdrive, a } = await joined();
    await join(a, drive, projects);
    forgetDrives();
    const b = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    const s = b.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(s.setup!.projectsStorage.itemId).toBe(projects.id);
    // die alte eigene wird nicht als die eigene genommen (verlassen: auch nicht als zweite gemeldet)
    expect(rivalOffer(s)).toBeNull();
    expect(addresses(employees(s).list)).toEqual(addresses(employees(a.store.getState()).list));
    expect(mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
  });

  it("zweites Gerät mit veraltetem Stand (zeigte noch auf die eigene): folgt dem Beitritt von Gerät A und setzt die alte nicht zurück", async () => {
    const { mock, drive, projects, mdrive, a, ownAnchor } = await joined();
    forgetDrives();
    const b = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    expect(b.store.getState().setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    await join(a, drive, projects);
    await b.pull();
    await flushAll(b);
    await b.pull();
    await flushAll(b);
    expect(b.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(remembered(b, MARTIN)?.anchor).toBe(`${drive.id}/${projects.id}`);
    // Gerät A bleibt ebenfalls dort
    await a.pull();
    expect(a.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    // bewusst zurück zur eigenen (Firmenordner wählen auf Gerät B): Gerät A folgt
    forgetDrives();
    const own = ((await folderFromLink(b.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
    await b.change((d: State) => chooseAnchor(d, own.location, null));
    await flushAll(b);
    await b.pull();
    await flushAll(b);
    expect(remembered(b, MARTIN)?.anchor).toBe(ownAnchor);
    await a.pull();
    expect(a.store.getState().setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
  });

  it("gemischt mit 0.1.19: Martin' 0.1.19-Laptop schreibt einstellungen.json ohne den Schlüssel – Gerät A trägt ihn nach, ein neues Gerät findet Florians", async () => {
    const { mock, drive, projects, mdrive, a } = await joined();
    await join(a, drive, projects);
    // 0.1.19 (kennt `setup.joinedSetup` nicht; schlimmster Fall: schreibt aus seinem Stand ohne ihn)
    const { own, item } = appFile(a, MARTIN);
    const doc = JSON.parse(unb64(item!.content!)) as Record<string, unknown>;
    delete doc["setup.joinedSetup"];
    delete (doc.personalSetup as Record<string, unknown> | undefined)?.joinedSetup;
    putFile(own, item!.parentId!, "einstellungen.json", b64(JSON.stringify(doc)), "application/json", userId(a, MARTIN));
    expect(remembered(a, MARTIN)).toBeUndefined();
    await a.pull();
    await flushAll(a);
    expect(remembered(a, MARTIN)?.anchor).toBe(`${drive.id}/${projects.id}`);
    forgetDrives();
    const c = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    expect(c.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    // unbekannte Schlüssel des 0.1.19-Stands bleiben (Zusammenführen je Schlüssel)
    expect(Object.keys(JSON.parse(unb64(appFile(a, MARTIN).item!.content!)))).toEqual(expect.arrayContaining(Object.keys(doc).filter((k) => k.startsWith("setup."))));
  });

  it("gemerkte nicht lesbar (403): die alte eigene wird nicht stattdessen genommen; wieder lesbar → Florians", async () => {
    const { mock, drive, projects, mdrive, a } = await joined();
    await join(a, drive, projects);
    mock.inject({ method: "GET", path: new RegExp(`/drives/${drive.id.replace(/[!]/g, "\\!")}/items/${projects.id}:/\\.bergwork/einrichtung\\.json`), status: 403, times: 1 });
    forgetDrives();
    const c = await harness({ mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    expect(c.store.getState().setup?.origin?.email?.toLowerCase()).not.toBe(MARTIN.toLowerCase());
    expect(logHas(/gemerkte Einrichtung nicht lesbar – eine frühere eigene wird nicht stattdessen genommen/)).toBe(true);
    await c.pull();
    expect(c.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
  });
});

// ---------------------------------------------------------------- Team-Protokoll 23.11.: zwei stille Fehler

describe("Ordner-Projekt ohne Microsoft-365-Zuordnung: Änderungen nie still liegen lassen (0.1.20)", () => {
  const strip = (h: H, id: string, path?: string) =>
    h.store.applyExternal((d) => {
      // wie aus dem lokal synchronisierten Ordner übernommen: Ordner bekannt, aber ohne Drive-/Item-ID
      delete d.projects.find((x) => x.id === id)!.graph;
      if (path) {
        const r = d.fileRoots.find((x) => x.projectId === id)!;
        r.storage = { ...r.storage!, path };
        delete r.storage.driveId;
        delete r.storage.itemId;
      }
    });

  it("Florian setzt die Projektleitung: die App findet den Ordner in SharePoint, schreibt projekt.json, Martin sieht Florian als Projektleitung", async () => {
    const { mock, drive, projects, florian } = await office();
    const P = florian.store.getState().projects.find((p) => p.name === "26-001 Neubau Meier")!;
    expect(P.folderOnly).toBe(true);
    strip(florian, P.id);
    await florian.change((d) => void (d.projects.find((x) => x.id === P.id)!.ownerId = d.me));
    await flushAll(florian);
    const file = drivePath(drive, projects.id, "26-001 Neubau Meier/.bergwork/projekt.json");
    expect(file).toBeTruthy();
    expect(JSON.parse(unb64(file!.content!)).ownerId).toBe(florian.store.getState().me);
    expect(florian.store.getState().projects.find((x) => x.id === P.id)!.graph?.extra?.folderId).toBeTruthy();
    expect((florian.store.getState().graph?.notices ?? []).some((n) => n.kind === "localOnly")).toBe(false);
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    const mp = martin.store.getState().projects.find((x) => x.id === P.id)!;
    expect(mp.ownerId).toBe(personOf(martin, FLORIAN)[0]!.id);
  });

  it("Ordner (noch) nicht in Microsoft 365: sichtbar „nur auf diesem Gerät“, nichts geschrieben; sobald er da ist, nachgeholt – Martin sieht es dann", async () => {
    const { mock, drive, projects } = await office();
    let clock = Date.parse("2026-11-23T10:00:00Z");
    forgetDrives();
    const f = await harness({ mock, user: FLORIAN, now: () => clock });
    const P = f.store.getState().projects.find((p) => p.name === "26-001 Neubau Meier")!;
    strip(f, P.id, "Extern/Projekte/26-009 Nur lokal");
    await f.change((d) => void (d.projects.find((x) => x.id === P.id)!.ownerId = d.me));
    await flushAll(f);
    const notice = (f.store.getState().graph?.notices ?? []).find((n) => n.kind === "localOnly");
    expect(notice?.items).toEqual([P.name]);
    expect(f.sync.queue.size).toBe(1);
    expect(drivePath(drive, projects.id, "26-009 Nur lokal")).toBeUndefined();
    // OneDrive hat den Ordner hochgeladen
    drivePath(drive, projects.id, "26-009 Nur lokal", true);
    clock += 6 * 60_000;
    await flushAll(f);
    expect(f.sync.queue.size).toBe(0);
    const file = drivePath(drive, projects.id, "26-009 Nur lokal/.bergwork/projekt.json");
    expect(JSON.parse(unb64(file!.content!)).ownerId).toBe(f.store.getState().me);
    expect((f.store.getState().graph?.notices ?? []).some((n) => n.kind === "localOnly")).toBe(false);
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    expect(martin.store.getState().projects.find((x) => x.id === P.id)?.ownerId).toBe(personOf(martin, FLORIAN)[0]!.id);
  });
});

describe("Beitreten zeigt das tatsächliche Ergebnis (0.1.20)", () => {
  it("Florians Einrichtung beim Beitreten nicht lesbar: nicht „beigetreten“, es gilt Martin' eigene, Ort und Merker wie vorher; lesbar → beigetreten", async () => {
    const o = await office();
    const t = o.mock.tenant;
    const host = new URL(o.drive.webUrl).host;
    const mdrive = newDrive(t, "Dokumente", `https://${host}/sites/Martin/Dokumente`);
    t.sites.set(`${host}:/sites/Martin`, { id: mockId("site"), webUrl: `https://${host}/sites/Martin`, drives: [mdrive.id] });
    drivePath(mdrive, mdrive.rootId, "Projekte", true);
    t.unindexed = new Set(t.drives.keys());
    forgetDrives();
    const m = await harness({ mock: o.mock, user: MARTIN, syncedLibraries: [mdrive.webUrl] });
    forgetDrives();
    const mine = ((await folderFromLink(m.sync.transport, `${mdrive.webUrl}/Projekte`)) as { view: FolderView }).view;
    await m.change((d: State) => chooseAnchor(d, mine.location, null, new Date("2026-11-21T08:00:00Z")));
    await flushAll(m);
    await m.pull();
    t.unindexed = new Set();
    const { readSetupDoc } = await import("./setup-join");
    const { joinOutcome, undoJoin } = await import("../domain/setup-join");
    const { rememberChoice } = await import("../domain/einrichtung");
    const target = (await readSetupDoc(m.sync.transport, `${o.drive.id}/${o.projects.id}`))!;
    const storage = (target.setup as { projectsStorage: NonNullable<State["setup"]>["projectsStorage"] }).projectsStorage;
    const attempt = async () => {
      const before = { joined: m.store.getState().personalSetup?.[m.store.getState().me]?.joinedSetup, storage: m.store.getState().setup!.projectsStorage };
      m.store.applyExternal((d) => {
        d.setup = { ...d.setup!, projectsStorage: storage };
        rememberChoice(d, storage);
      });
      await m.pull();
      const outcome = joinOutcome(m.store.getState(), target);
      if (!outcome.ok) m.store.applyExternal((d) => undoJoin(d, storage, before));
      return { outcome, before };
    };
    // Florians Einrichtung gerade nicht lesbar (Rechte)
    o.mock.inject({ method: "GET", path: new RegExp(`/items/${o.projects.id}:/\\.bergwork/einrichtung\\.json`), status: 403, times: 50 });
    const failed = await attempt();
    expect(failed.outcome).toMatchObject({ ok: false });
    const s = m.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(s.setup!.projectsStorage.itemId).toBe(mine.location.itemId);
    expect(s.personalSetup?.[s.me]?.joinedSetup?.anchor).toBe(failed.before.joined?.anchor);
    // wieder lesbar: beigetreten
    o.mock.inject({ method: "GET", path: /^\/never$/, status: 403, times: 1 });
    for (let i = 0; i < 50; i += 1) await o.mock.fetch(`https://graph.microsoft.com/v1.0/drives/${o.drive.id}/items/${o.projects.id}:/.bergwork/einrichtung.json`, { headers: { authorization: `Bearer ${o.mock.issueToken(MARTIN)}` } }).catch(() => undefined);
    const ok = await attempt();
    expect(ok.outcome).toEqual({ ok: true });
    expect(m.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
  });
});
