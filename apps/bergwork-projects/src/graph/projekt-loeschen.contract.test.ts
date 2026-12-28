// Vertragstest „Projekt löschen…“ (#135, Rückmeldung 23.11.2026: Projekte löschen können; was gilt, wenn der Ordner im
// Explorer gelöscht wird). Zwei Personen am selben Mock-Mandanten (Florian = Konto Tobias,
// Martin = Konto Alex), dazu Florians zweites Gerät. Geprüft: was in Microsoft 365 gelöscht wird (nur das Gewählte,
// Ordner in den Papierkorb), dass Martin sieht, wer gelöscht hat, dass das zweite Gerät nicht archiviert, dass der
// Ordner aus dem Papierkorb das Projekt zurückbringt, offline nichts gelöscht wird und gleichzeitige Löschungen in der
// Teamdatei beide ankommen (412).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { deleteParts, deletionHints, projectChannel, type DeletePartKey } from "../domain/project-delete";
import { runProjectDelete } from "./project-delete";
import { deletionsPath } from "./deletions-file";
import { dumpRequests, harness } from "./testing";
import { drivePath, unb64 } from "./mock/store";
import type { MockGraph } from "./mock/server";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
afterAll(() => dumpRequests());

async function settle(h: H) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const round = async (h: H) => {
  await h.pull();
  await settle(h);
};

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  await round(florian);
  await round(martin);
  return { florian, martin, mock: florian.mock };
}

/** Wie der Dialog (features/projects/delete.ts) */
function remove(h: H, id: string, chosen: DeletePartKey[], permanent = false, channelDelete = false) {
  return runProjectDelete({ state: h.store.getState, transport: h.sync.transport, apply: (fn) => h.store.applyExternal(fn), mutate: (label, fn) => h.store.mutate(label, fn), channelDelete }, id, new Set(chosen), { bin: true }, permanent);
}

const since = (m: MockGraph, n: number) => m.allRequests().slice(n);
const deletes = (m: MockGraph, n: number) => since(m, n).filter((r) => r.method === "DELETE").map((r) => r.path.split("?")[0]!);
const project = (h: H, id = P) => h.store.getState().projects.find((p) => p.id === id);

/** Projektordner (samt Inhalt) im Mock: wie der Papierkorb der Bibliothek ihn nimmt bzw. zurückgibt */
function folderItems(m: MockGraph, driveId: string, folderId: string) {
  const drive = m.tenant.drives.get(driveId)!;
  const under = (id: string): boolean => id === folderId || (!!drive.items.get(id)?.parentId && under(drive.items.get(id)!.parentId!));
  return { drive, items: [...drive.items.values()].filter((i) => under(i.id)) };
}

function deletionsDoc(m: MockGraph, h: H): Record<string, any> | null {
  const anchor = h.store.getState().graph?.docs?.setup?.extra?.anchor;
  if (!anchor) return null;
  const [driveId, itemId] = anchor.split("/");
  const item = drivePath(m.tenant.drives.get(driveId!)!, itemId!, ".bergwork/geloescht.json");
  return item?.content ? (JSON.parse(unb64(item.content)) as Record<string, any>) : null;
}

describe("Projekt löschen", () => {
  it("Florian löscht Ordner und Outlook-Ordner: nur das gelöscht, Plan bleibt; Martin sieht „von Florian“; zweites Gerät löst; Ordner zurück → wieder da", async () => {
    const { florian, martin, mock } = await team();
    const tablet = await harness({ mock, user: FLORIAN });
    await round(tablet);
    const p = project(florian)!;
    const x = p.graph!.extra!;
    expect(x.folderId && x.driveId, "Projektordner in Microsoft 365").toBeTruthy();
    const parts = deleteParts(florian.store.getState(), p, { bin: true });
    expect(parts.filter((q) => q.on).map((q) => q.key)).not.toContain("plan");
    const { items } = folderItems(mock, x.driveId!, x.folderId!);
    const n = mock.allRequests().length;
    const o = await remove(florian, P, parts.filter((q) => q.on && q.can).map((q) => q.key));
    expect(o.stopped).toBeUndefined();
    expect(o.failed).toEqual([]);
    expect(o.noRecord, "Teamdatei geschrieben").toBe(false);
    // genau der Ordner (und ggf. der eigene Outlook-Ordner), kein Plan, keine Einzeldateien, keine Aufgaben
    const del = deletes(mock, n);
    expect(del).toContain(`/drives/${x.driveId}/items/${x.folderId}`);
    expect(del.filter((d) => d !== `/drives/${x.driveId}/items/${x.folderId}` && !/\/mailFolders\//.test(d))).toEqual([]);
    if (x.planId) expect(mock.tenant.plans.has(x.planId)).toBe(true);
    expect(project(florian)).toBeUndefined();
    // Teamdatei: format, minApp, Eintrag mit Name
    const doc = deletionsDoc(mock, florian)!;
    expect(doc).toMatchObject({ format: 1, minApp: "0.1.22" });
    expect(doc.projects[P]).toMatchObject({ id: P, folder: "trash", by: { id: florian.store.getState().me } });
    // Martin: Projekt archiviert, Hinweis nennt Florian
    await round(martin);
    const mp = project(martin)!;
    expect(mp.archived && !!mp.vanishedAt).toBe(true);
    const hints = deletionHints(martin.store.getState());
    expect(hints.map((h) => h.project.id)).toEqual([P]);
    expect(hints[0]!.entry.by.name).toBeTruthy();
    // Florians Tablet: nicht ins Archiv, sondern weg
    await round(tablet);
    expect(project(tablet)).toBeUndefined();
    // Ordner aus dem Papierkorb zurück: bei Martin wieder aktiv, kein Hinweis; bei Florian wieder da
    const { drive } = folderItems(mock, x.driveId!, x.folderId!);
    for (const i of items) drive.items.set(i.id, i);
    await round(martin);
    expect(project(martin)!.archived).toBe(false);
    expect(deletionHints(martin.store.getState())).toEqual([]);
    await round(florian);
    expect(project(florian)?.archived ?? true).toBe(false);
    expect(mock.violations ?? []).toEqual([]);
  });

  it("Plan nur mit „endgültig“ bestätigt; ohne Bestätigung bleibt er (Lösch-Bremse)", async () => {
    const { florian, mock } = await team();
    const planId = project(florian)!.graph!.extra!.planId;
    expect(planId, "Plan vorhanden").toBeTruthy();
    await remove(florian, P, ["folder", "plan"], false);
    expect(mock.tenant.plans.has(planId!)).toBe(true);
    const { florian: f2, mock: m2 } = await team();
    const plan2 = project(f2)!.graph!.extra!.planId!;
    const o = await remove(f2, P, ["folder", "plan"], true);
    expect(o.failed).toEqual([]);
    expect(m2.tenant.plans.has(plan2)).toBe(false);
  });

  it("Teams-Kanal: ohne Berechtigung bzw. ohne Rückfrage bleibt er; mit beidem gelöscht, Martin' Kanal weg", async () => {
    const { florian, mock } = await team();
    const ch = projectChannel(florian.store.getState(), project(florian)!);
    expect(ch?.graph?.id, "Projektkanal vorhanden").toBeTruthy();
    const teamOf = () => [mock.tenant.team, ...mock.tenant.otherTeams].find((x) => x?.channels.has(ch!.graph!.id));
    const n = mock.allRequests().length;
    // ohne Berechtigung: angekreuzt zählt nicht
    await remove(florian, P, ["folder", "channel"], true, false);
    expect(deletes(mock, n).filter((d) => /\/channels\//.test(d))).toEqual([]);
    expect(teamOf()).toBeTruthy();
    // mit Berechtigung, aber ohne zweite Rückfrage: bleibt
    const t2 = await team();
    const ch2 = projectChannel(t2.florian.store.getState(), project(t2.florian)!)!;
    await remove(t2.florian, P, ["folder", "channel"], false, true);
    expect([t2.mock.tenant.team, ...t2.mock.tenant.otherTeams].some((x) => x?.channels.has(ch2.graph!.id))).toBe(true);
    // mit Berechtigung und Rückfrage: gelöscht, im Eintrag genannt
    const t3 = await team();
    const ch3 = projectChannel(t3.florian.store.getState(), project(t3.florian)!)!;
    const o = await remove(t3.florian, P, ["folder", "channel"], true, true);
    expect(o.failed).toEqual([]);
    expect(o.done).toContain("channel");
    expect([t3.mock.tenant.team, ...t3.mock.tenant.otherTeams].some((x) => x?.channels.has(ch3.graph!.id))).toBe(false);
    expect(deletionsDoc(t3.mock, t3.florian)!.projects[P].parts).toContain("channel");
    expect(t3.mock.violations ?? []).toEqual([]);
  });

  it("keine Verbindung: nichts gelöscht, Projekt bleibt, Teamdatei unberührt", async () => {
    const { florian, mock } = await team();
    const x = project(florian)!.graph!.extra!;
    mock.inject({ method: "DELETE", path: /\/items\//, status: 0, times: 5 });
    const o = await remove(florian, P, ["folder", "outlook"]);
    expect(o.stopped?.kind).toBe("offline");
    expect(project(florian)).toBeTruthy();
    expect(folderItems(mock, x.driveId!, x.folderId!).items.length).toBeGreaterThan(0);
    expect(deletionsDoc(mock, florian)).toBeNull();
  });

  it("Ordner abgewählt: Ordner bleibt, für Florian nicht mehr geführt, für Martin weiter ein Projekt mit Hinweis „Ordner geblieben“", async () => {
    const { florian, martin, mock } = await team();
    const x = project(florian)!.graph!.extra!;
    const n = mock.allRequests().length;
    const o = await remove(florian, P, []);
    expect(o.stopped).toBeUndefined();
    expect(deletes(mock, n)).toEqual([]);
    expect(folderItems(mock, x.driveId!, x.folderId!).items.length).toBeGreaterThan(0);
    expect(project(florian)).toBeUndefined();
    await round(florian);
    expect(project(florian), "nicht wieder aufgenommen").toBeUndefined();
    await round(martin);
    expect(project(martin)!.archived).toBe(false);
    expect(deletionHints(martin.store.getState()).map((h) => h.entry.folder)).toEqual(["kept"]);
  });

  it("gleichzeitig: Martin löscht ein anderes Projekt, Florians Schreiben bekommt 412 – beide Einträge stehen in der Datei", async () => {
    const { florian, martin, mock } = await team();
    const other = martin.store.getState().projects.find((p) => p.id !== P && !p.archived && p.graph?.extra?.folderId)!;
    await remove(martin, other.id, []);
    // Florians Gerät kennt den neuen Stand nicht; sein PUT trifft auf einen geänderten ETag
    mock.inject({ method: "PUT", path: /geloescht\.json/, status: 412, times: 1 });
    await remove(florian, P, []);
    const doc = deletionsDoc(mock, florian)!;
    expect(Object.keys(doc.projects).sort()).toEqual([other.id, P].sort());
  });

  it("Teamdatei einer neueren Fassung (format 2): nicht überschrieben, gelöscht wird trotzdem, Florian erfährt es", async () => {
    const { florian, mock } = await team();
    const anchor = florian.store.getState().graph!.docs!.setup!.extra!.anchor!;
    const body = JSON.stringify({ format: 2, minApp: "0.2.0", projects: {}, neu: true });
    await florian.sync.transport.request({ method: "PUT", path: `${deletionsPath(anchor)}:/content`, bodyText: body, contentType: "application/json" });
    const o = await remove(florian, P, ["folder"]);
    expect(o.stopped).toBeUndefined();
    expect(o.noRecord).toBe(true);
    expect(deletionsDoc(mock, florian)).toMatchObject({ format: 2, neu: true });
  });
});
