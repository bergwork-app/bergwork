// Vertragstest „Voraussetzungen kommuniziert die App selbst“ (Rückmeldung 23.11.2026: die App muss es selbst mitteilen,
// man kann nicht jeden Nutzer einzeln anschreiben).
// Zwei Personen am selben Mock-Mandanten, Einrichtung in einer Bibliothek ohne Team (wie Florians Büro), Firmenteam
// gewählt. Martin ist nicht im Firmenteam:
// - er sieht es selbst (Aktivitätsanzeige) und fragt mit einem Knopf an (Teams-Nachricht an den Besitzer, einmal),
// - Florian sieht es, ohne dass Martin etwas tun muss (personen.json/Beitrittsmarke gegen die Teammitglieder),
// - Florian nimmt auf (per Graph, wenn freigegeben), danach verschwindet alles auf beiden Seiten von selbst.
// Dazu: Fassungen der Kollegen, und Aufträge ohne Firmenteam warten sichtbar statt still zu entfallen
// (interne Notiz voraussetzungen).

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { chooseAnchor, setTeam } from "../domain/einrichtung";
import { instantiate } from "../domain/templates";
import { activePrereqs, inCompanyTeam, prerequisites } from "../domain/voraussetzungen";
import { setAppVersion } from "../domain/doc-format";
import { ALL_WORK } from "./capabilities";
import { folderFromLink, forgetDrives, type FolderView } from "./ablage";
import { dumpRequests, harness } from "./testing";
import { b64, drivePath, unb64 } from "./mock/store";
import { addToTeam, requestTeam, type PersonenHost } from "./personen-sync";
import { t } from "../i18n";
import "../i18n/voraussetzungen";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const userId = (h: H, address: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const host = (h: H): PersonenHost => ({ t: h.sync.transport, getState: h.store.getState, apply: (fn) => h.store.applyExternal(fn), now: Date.now });
const kinds = (h: H) => prerequisites(h.store.getState()).map((p) => p.kind);
const LINKS = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;

afterAll(() => dumpRequests());
afterEach(() => setAppVersion(""));

/** Florian richtet unter `Extern/Projekte` (Bibliothek ohne Team) ein und wählt das Firmenteam (bzw. keins) */
async function office(options: { team: boolean; florianCaps?: typeof ALL_WORK; florianVersion?: string } = { team: true }) {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN, ...(options.florianCaps ? { capabilities: options.florianCaps } : {}), device: () => ({ id: "g-florian-pc", name: "PC", version: options.florianVersion ?? "0.1.20" }) });
  const tenant = florian.mock.tenant;
  const url = florian.mock.seed.state.setup!.projectsStorage.url;
  const drive = [...tenant.drives.values()].find((d) => d.webUrl === url)!;
  drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
  forgetDrives();
  const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
  const team = florian.store.getState().graph!.joinedTeams!.find((x) => x.id === tenant.team!.id)!;
  await florian.change((d) => {
    chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
    setTeam(d, options.team ? { id: team.id, name: team.name } : null);
  });
  for (let i = 0; i < 3; i += 1) {
    await florian.pull();
    await flushAll(florian);
  }
  return { florian, drive, tenant, team };
}

const personenFile = (h: H) => {
  const st = h.store.getState().setup!.projectsStorage;
  const item = drivePath(h.mock.tenant.drives.get(st.driveId!)!, st.itemId!, ".bergwork/personen.json");
  return item ? (JSON.parse(unb64(item.content!)) as { format: number; minApp?: string; people: Record<string, { devices?: Record<string, { app?: string }>; request?: { done?: unknown; notified?: { to: string[] } } }> }) : null;
};

describe("Martin ist nicht im Firmenteam: beide sehen es, Florian nimmt auf, alles läuft von selbst weiter", () => {
  it("Betroffener und Besitzer sehen es (ohne dass Martin etwas tut), Anfrage einmal per Teams, Aufnahme per Graph, danach auf beiden Seiten weg", async () => {
    const { florian, drive, tenant } = await office({ team: true, florianCaps: { ...ALL_WORK, teamMembersWrite: true } });
    const alex = userId(florian, MARTIN);
    const tobias = userId(florian, FLORIAN);
    // Martin ist nicht im Firmenteam (Teams: nie aufgenommen)
    const membership = tenant.team!.members.find((m) => m.userId === alex)!;
    tenant.team!.members = tenant.team!.members.filter((m) => m !== membership);
    await florian.pull();
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: MARTIN, syncedLibraries: [drive.webUrl], device: () => ({ id: "g-martin", name: "Laptop", version: "0.1.20" }) });
    await martin.pull();

    // Martin selbst: „Nicht im Firmenteam“ in der Aktivitätsanzeige (nicht still)
    const ms = martin.store.getState();
    expect(inCompanyTeam(ms)).toBe(false);
    const mine = activePrereqs(ms).find((p) => p.kind === "notInTeam")!;
    expect(mine, "Martin sieht es").toBeTruthy();
    expect(mine.team).toBe(tenant.team!.displayName);
    expect(mine.requested).toBeUndefined();
    // Martin kann das Team nicht ändern: keine „Aufnehmen“-Zeilen bei ihm
    expect(kinds(martin)).not.toContain("memberMissing");

    // Florian sieht es, ohne dass Martin etwas getan hat (personen.json + Beitrittsmarke gegen die Teammitglieder)
    await florian.pull();
    const missing = activePrereqs(florian.store.getState()).find((p) => p.kind === "memberMissing" && p.aad === alex)!;
    expect(missing, "Florian sieht Martin ohne Team").toBeTruthy();
    expect(missing.email!.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(missing.requested).toBeUndefined();
    // personen.json: je Person ein Eintrag mit eigenem Gerät, neue Datei mit Format und minApp
    const file = personenFile(florian)!;
    expect(file).toMatchObject({ format: 1, minApp: "0.1.20" });
    expect(Object.keys(file.people[alex]!.devices!)).toEqual(["g-martin"]);
    expect(Object.keys(file.people[tobias]!.devices!)).toEqual(["g-florian-pc"]);

    // „Aufnahme anfragen“: Teams-Nachricht an den Besitzer, einmal (zweiter Klick schickt nichts doppelt)
    const text = (name: string) => t("vor.requestMessage", { name, team: mine.team ?? "" });
    const first = await requestTeam(host(martin), text, true);
    expect(first.owners.map((o) => o.aad)).toContain(tobias);
    expect(first.notified).toBeGreaterThan(0);
    await requestTeam(host(martin), text, true);
    const sent = [...tenant.chats.values()].flatMap((c) => [...c.messages.values()]).filter((m) => m.from?.user?.id === alex && String(m.body?.content).includes(mine.team!));
    expect(sent, "genau eine Nachricht").toHaveLength(1);
    expect(personenFile(florian)!.people[alex]!.request!.notified!.to).toEqual([tobias]);
    expect(activePrereqs(martin.store.getState()).find((p) => p.kind === "notInTeam")!.requested, "Knopf wird zu „Erneut prüfen“").toBeTruthy();
    // ein weiterer Abgleich schickt nichts nach
    await martin.pull();
    expect([...tenant.chats.values()].flatMap((c) => [...c.messages.values()]).filter((m) => m.from?.user?.id === alex && String(m.body?.content).includes(mine.team!))).toHaveLength(1);

    // Florian: dieselbe Zeile, jetzt als Anfrage; die Nachricht kommt auch in seinem Chat an
    await florian.pull();
    expect(activePrereqs(florian.store.getState()).find((p) => p.kind === "memberMissing")!.requested).toBeTruthy();
    expect(florian.store.getState().chat.some((m) => m.text.includes(mine.team!))).toBe(true);

    // „Aufnehmen“ (TeamMember.ReadWrite.All freigegeben): per Graph, Anfrage erledigt
    expect(await addToTeam(host(florian), alex)).toBe(true);
    expect(tenant.team!.members.some((m) => m.userId === alex)).toBe(true);
    expect(personenFile(florian)!.people[alex]!.request!.done).toBeTruthy();

    // beide Seiten: Hinweise weg, ohne Zutun
    await martin.pull();
    expect(inCompanyTeam(martin.store.getState())).toBe(true);
    expect(kinds(martin)).not.toContain("notInTeam");
    expect(martin.store.getState().graph?.teamRequest).toBeUndefined();
    await florian.pull();
    expect(kinds(florian)).not.toContain("memberMissing");
    // nichts doppelt: ein Mitglied-Eintrag, eine Nachricht, je Person ein Geräte-Eintrag
    expect(tenant.team!.members.filter((m) => m.userId === alex)).toHaveLength(1);
    expect(Object.keys(personenFile(florian)!.people[alex]!.devices!)).toEqual(["g-martin"]);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("ohne Schreibrecht (Normalfall): „Aufnehmen“ geht nicht per Graph; nach der Aufnahme in Teams erledigt Florians App die Anfrage selbst", async () => {
    const { florian, drive, tenant } = await office({ team: true });
    const alex = userId(florian, MARTIN);
    const membership = tenant.team!.members.find((m) => m.userId === alex)!;
    tenant.team!.members = tenant.team!.members.filter((m) => m !== membership);
    await florian.pull();
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: MARTIN, syncedLibraries: [drive.webUrl], device: () => ({ id: "g-martin", version: "0.1.20" }) });
    await requestTeam(host(martin), (name) => `Hallo ${name}, bitte aufnehmen`, true);
    await florian.pull();
    expect(kinds(florian)).toContain("memberMissing");
    // Florian nimmt in Teams auf (Mitglied hinzufügen)
    tenant.team!.members.push(membership);
    await florian.pull();
    expect(kinds(florian)).not.toContain("memberMissing");
    expect(personenFile(florian)!.people[alex]!.request!.done, "Florians App hat die Anfrage erledigt").toBeTruthy();
    await martin.pull();
    expect(kinds(martin)).not.toContain("notInTeam");
  });

  it("verschiedene Fassungen: eine 0.1.19 (ohne personen.json) stört nichts; wer eine neuere nutzt, sieht der Ältere als „Aktualisieren“", async () => {
    setAppVersion("0.1.20");
    const { florian, drive } = await office({ team: true, florianVersion: "0.1.20" });
    // 0.1.19 kennt personen.json nicht: Datei mit unbekanntem Feld bleibt beim Schreiben erhalten
    const st = florian.store.getState().setup!.projectsStorage;
    const item = drivePath(florian.mock.tenant.drives.get(st.driveId!)!, st.itemId!, ".bergwork/personen.json")!;
    const doc = JSON.parse(unb64(item.content!));
    doc.zukunft = { von: "0.1.30" };
    item.content = b64(JSON.stringify(doc));
    item.version += 1;
    item.lastModifiedDateTime = new Date().toISOString();
    forgetDrives();
    const martin = await harness({ mock: florian.mock, user: MARTIN, syncedLibraries: [drive.webUrl], device: () => ({ id: "g-martin", version: "0.1.21" }) });
    await martin.pull();
    expect(personenFile(florian)).toMatchObject({ zukunft: { von: "0.1.30" } });
    await florian.pull();
    const newer = activePrereqs(florian.store.getState()).find((p) => p.kind === "newerApp")!;
    expect(newer, "Florian (älter) sieht „Aktualisieren“").toBeTruthy();
    expect(newer.app).toBe("0.1.21");
  });
});

describe("Einrichtung ohne Firmenteam: Plan entfällt nicht still", () => {
  it("Projekt mit Aufgaben wartet sichtbar auf ein Firmenteam; nach der Wahl entsteht der Plan von selbst, einmal", async () => {
    const { florian, tenant, team } = await office({ team: false });
    const before = [...tenant.plans.values()].length;
    await florian.change((d) => void instantiate(d, { id: "p-ohne-team", templateId: null, name: "Ohne Team", number: "26-090", ownerId: d.me, links: LINKS }));
    await flushAll(florian);
    const s = florian.store.getState();
    expect(s.graph?.waits?.team, "wartet auf ein Firmenteam").toBeGreaterThan(0);
    expect(activePrereqs(s).map((p) => p.kind)).toContain("noTeam");
    expect([...tenant.plans.values()].length).toBe(before);
    // nie verworfen, auch nach vielen Läufen
    for (let i = 0; i < 3; i += 1) await florian.pull();
    expect(florian.sync.queue.ops.some((o) => o.kind === "project.plan" && o.paused === "team")).toBe(true);
    // Team wählen → läuft weiter, Hinweis weg
    await florian.change((d) => setTeam(d, { id: team.id, name: team.name }));
    await florian.pull();
    await flushAll(florian);
    const after = florian.store.getState();
    expect(after.projects.find((p) => p.id === "p-ohne-team")!.graph?.extra?.planId, "Plan angelegt").toBeTruthy();
    expect(after.graph?.waits).toBeUndefined();
    expect(activePrereqs(after).map((p) => p.kind)).not.toContain("noTeam");
    expect([...tenant.plans.values()].filter((p) => String(p.title).includes("Ohne Team"))).toHaveLength(1);
  });
});
