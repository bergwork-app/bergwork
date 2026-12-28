// Rückmeldung 24.11.2026: ein neu angelegter Kontakt im Projekt wird weder synchronisiert noch als „wird
// synchronisiert“ gezeigt – Aktivitäten: „3 Aufträge warten auf ein
// Firmenteam“, obwohl das Büro ein Firmenteam hat und 0.1.19 dessen Pläne las.
//
// Bestand: Die Einrichtung trägt `teamSource: "none"` ohne Zeitpunkt (≤ 0.1.21 schrieb keinen), das Gerät kennt das
// Team aus dem Abgleich (`graph.docs.team`). 0.1.19/0.1.20 nahmen dieses Team weiter (Abgleich und Aufträge); 0.1.21
// nimmt „ohne Team“ wörtlich: kein Team im Abgleich, Pläne warten. Ab 0.1.22 gilt das bisher genutzte Team weiter,
// das Verwalter-Gerät schreibt es einmal in die Einrichtung; ein „Ohne Team“, das jemand mit Zeitpunkt wählt, gilt.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { chooseAnchor, companyTeamId, setTeam, teamOf } from "../domain/einrichtung";
import { instantiate } from "../domain/templates";
import { createContact } from "../domain/contacts";
import { activePrereqs } from "../domain/voraussetzungen";
import { folderFromLink, forgetDrives, type FolderView } from "./ablage";
import { dumpRequests, harness } from "./testing";
import { drivePath, unb64 } from "./mock/store";
import { objectSync } from "./object-sync";
import { addTask } from "../domain/tasks";
import { getActivities } from "../platform/activity";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const LINKS = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

afterAll(() => dumpRequests());

async function office() {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN, device: () => ({ id: "g-florian-pc", name: "PC", version: "0.1.21" }) });
  const tenant = florian.mock.tenant;
  const url = florian.mock.seed.state.setup!.projectsStorage.url;
  const drive = [...tenant.drives.values()].find((d) => d.webUrl === url)!;
  drivePath(drive, drive.rootId, "Extern/Projekte/26-001 Neubau Meier", true);
  forgetDrives();
  const view = ((await folderFromLink(florian.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
  const team = florian.store.getState().graph!.joinedTeams!.find((x) => x.id === tenant.team!.id)!;
  await florian.change((d) => {
    chooseAnchor(d, view.location, null, new Date("2026-11-20T10:00:00Z"));
    setTeam(d, { id: team.id, name: team.name });
  });
  for (let i = 0; i < 3; i += 1) {
    await florian.pull();
    await flushAll(florian);
  }
  return { florian, tenant, team, drive };
}

/** Einrichtung wie im Büro: „ohne Team“ ohne Zeitpunkt (so schrieben es 0.1.19–0.1.21), Gerät kennt das Team */
async function legacyNone(h: H) {
  await h.change((d) => {
    d.setup!.teamSource = "none";
    delete d.setup!.teamId;
    delete d.setup!.teamAt;
  });
  await flushAll(h);
}

const setupFile = (h: H, drive: { rootId: string }) => {
  const anchor = h.store.getState().setup!.projectsStorage.itemId!;
  const f = drivePath(drive as never, anchor, ".bergwork/einrichtung.json");
  return f ? (JSON.parse(unb64(f.content!)) as { setup: { teamId?: string; teamSource?: string; teamAt?: string } }) : null;
};

describe("Firmenteam nach dem Update (Bestand ≤ 0.1.21)", () => {
  it("„ohne Team“ ohne Zeitpunkt: das bisher genutzte Team gilt weiter, Pläne entstehen, der Verwalter schreibt es einmal in die Einrichtung", async () => {
    const { florian, tenant, team, drive } = await office();
    await legacyNone(florian);
    expect(setupFile(florian, drive)?.setup.teamSource, "Bestand: Einrichtung sagt „ohne Team“").toBe("none");
    expect(florian.store.getState().graph?.docs?.team?.id, "Gerät kennt das Team").toBe(team.id);

    const before = [...tenant.plans.values()].length;
    await florian.change((d) => void instantiate(d, { id: "p-neu", templateId: null, name: "Neu", number: "26-091", ownerId: d.me, links: LINKS }));
    for (let i = 0; i < 2; i += 1) {
      await florian.pull();
      await flushAll(florian);
    }
    const s = florian.store.getState();
    expect(s.graph?.waits?.team, "wartet nicht auf ein Firmenteam").toBeUndefined();
    expect(activePrereqs(s).map((p) => p.kind)).not.toContain("noTeam");
    expect(s.projects.find((p) => p.id === "p-neu")!.graph?.extra?.planId, "Plan angelegt").toBeTruthy();
    expect([...tenant.plans.values()].length).toBe(before + 1);
    expect(companyTeamId(s)).toBe(team.id);
    expect(teamOf(s).source).not.toBe("none");
    const file = setupFile(florian, drive)!;
    expect(file.setup.teamId, "einmal in die Einrichtung geschrieben").toBe(team.id);
    expect(file.setup.teamSource).not.toBe("none");
    expect(file.setup.teamAt, "mit Zeitpunkt").toBeTruthy();
  });

  it("„Ohne Team“ mit Zeitpunkt (bewusst gewählt) gilt weiter: Plan wartet sichtbar", async () => {
    const { florian } = await office();
    await florian.change((d) => setTeam(d, null));
    expect(florian.store.getState().setup?.teamAt).toBeTruthy();
    await florian.change((d) => void instantiate(d, { id: "p-ohne", templateId: null, name: "Ohne", number: "26-092", ownerId: d.me, links: LINKS }));
    await florian.pull();
    await flushAll(florian);
    expect(florian.store.getState().graph?.waits?.team).toBeGreaterThan(0);
  });
});

describe("Kontakt im Projekt wartet nie auf das Firmenteam", () => {
  it("Projekt wartet auf ein Firmenteam, der Kontakt im Projekt landet trotzdem in Outlook und in projekt.json", async () => {
    const { florian } = await office();
    await florian.change((d) => setTeam(d, null));
    await florian.change((d) => void instantiate(d, { id: "p-k", templateId: null, name: "Kontaktprojekt", number: "26-093", ownerId: d.me, links: LINKS }));
    await flushAll(florian);
    expect(florian.sync.queue.ops.some((o) => o.kind === "project.plan" && o.paused === "team"), "Plan wartet").toBe(true);
    let id = "";
    await florian.change((d) => void (id = createContact(d, { name: "Bauherr Meier", emails: ["meier@example.com"], projectId: "p-k" })));
    await flushAll(florian);
    const s = florian.store.getState();
    const c = s.contacts.find((x) => x.id === id)!;
    expect(c.graph?.id, "in Outlook angelegt").toBeTruthy();
    expect(florian.sync.queue.ops.filter((o) => o.ref === id), "nichts mehr offen für den Kontakt").toHaveLength(0);
    expect(objectSync(florian.sync.queue.ops, "contacts", id)).toBeNull();
    expect(florian.sync.queue.ops.filter((o) => o.kind === "project.doc" && o.ref === "p-k"), "projekt.json geschrieben").toHaveLength(0);

    // Aufgabe im selben Projekt wartet wirklich (auf den Plan, der auf das Team wartet): das Zeichen nennt den Grund
    let task = "";
    await florian.change((d) => void (task = addTask(d, { projectId: "p-k", title: "Angebot prüfen" })));
    await flushAll(florian);
    const st = florian.store.getState();
    expect(objectSync(florian.sync.queue.ops, "tasks", task, st)?.state, "Aufgabe: wartet auf das Firmenteam").toBe("team");
    // die Fortschrittszeile hängt nicht endlos bei „x von y“, ohne Grund zu nennen
    const queueRow = getActivities().find((a) => a.kind === "queue" && a.state === "running");
    if (queueRow) expect(queueRow.waiting, "nennt den Grund").toBeTruthy();
  });
});
