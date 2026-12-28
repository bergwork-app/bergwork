// Vertragstest „Nicht mehr als Projekt führen“ (Rückmeldung 23.11.2026: anfangs falsch als Projekte zugeordnete Ordner
// bleiben stehen, obwohl inzwischen der richtige Hauptordner gewählt ist). Zwei Personen am selben Mock-Mandanten (Florian = Konto Tobias, Martin = Konto Alex),
// dazu ein zweites Gerät von Martin. Je Fall: nichts wird in Microsoft 365 gelöscht oder geschrieben außer Martin'
// eigener einstellungen.json, Florian behält seine Projekte (interne Notiz projekte-nach-ablagewechsel).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { personalSetupOf } from "../domain/onboarding";
import { chooseAnchor } from "../domain/einrichtung";
import { detachProjects, folderKeys, markReleased, outsideMain, reattachProjects, unmarkReleased, type Detached } from "../domain/release-project";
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
  return { florian, martin, mock: florian.mock };
}

/** Wie die Oberfläche (features/projects/release.ts): Merker über `mutate` (folgt dem Konto), Lösen nur lokal */
function release(h: H, ids: string[]): { keys: string[]; gone: Detached } {
  const s = h.store.getState();
  const keys = s.projects.filter((p) => ids.includes(p.id)).flatMap((p) => folderKeys(s, p));
  h.store.mutate("Nicht mehr als Projekt führen", (d) => markReleased(d, keys));
  let gone: Detached | null = null;
  h.store.applyExternal((d) => void (gone = detachProjects(d, ids)));
  return { keys, gone: gone! };
}
function undoRelease(h: H, r: { keys: string[]; gone: Detached }) {
  h.store.applyExternal((d) => reattachProjects(d, r.gone));
  h.store.mutate("Wieder als Projekt geführt", (d) => unmarkReleased(d, r.keys));
}

const writes = (m: MockGraph, since: number) => m.allRequests().slice(since).filter((r) => r.method !== "GET" && !/\$batch/.test(r.path));
const deletes = (m: MockGraph, since: number) => m.allRequests().slice(since).filter((r) => r.method === "DELETE" || (r.method === "POST" && /\$batch/.test(r.path) && JSON.stringify(r.body ?? "").includes('"DELETE"')));
const has = (h: H, id: string) => h.store.getState().projects.some((p) => p.id === id);
function settingsFile(m: MockGraph, ownerMail: string): Record<string, unknown> | null {
  const user = [...m.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === ownerMail.toLowerCase())!;
  const drive = m.tenant.drives.get(m.tenant.userDrives.get(user.id as string)!)!;
  const item = drivePath(drive, drive.rootId, "Apps/Bergwork Projects/einstellungen.json");
  return item?.content ? (JSON.parse(unb64(item.content)) as Record<string, unknown>) : null;
}

/**
 * Florians Bericht nachgestellt: Martin wählt zuerst den falschen Hauptordner „Alt“, „Kunde Alt“ wird Projekt und
 * bekommt eine Aufgabe (Plan, projekt.json), dann wählt er den richtigen „Projekte 2026“. „Kunde Alt“ bleibt.
 */
async function wrongThenRight() {
  const t = await team();
  const url = t.martin.store.getState().setup!.projectsStorage.url;
  const drive = [...t.mock.tenant.drives.values()].find((d) => d.webUrl === url)!;
  const old = drivePath(drive, drive.rootId, "Alt/Kunde Alt", true)!;
  drivePath(drive, old.id, "Pläne", true);
  const right = drivePath(drive, drive.rootId, "Projekte 2026/Kunde Neu", true)!.parentId!;
  // wie in der App (features/onboarding/Ablage.tsx): bestätigter Ordner mit fester Drive-/Item-ID – nur den Pfad zu
  // ändern ginge an der gemerkten Einrichtung (joinedSetup) vorbei, der Abgleich läse wieder die alte
  const pick = (path: string, itemId: string) => (d: Parameters<typeof chooseAnchor>[0]) => chooseAnchor(d, { ...d.setup!.projectsStorage, path, driveId: drive.id, itemId });
  await t.martin.change(pick("Alt", old.parentId!));
  await round(t.martin);
  const alt = t.martin.store.getState().projects.find((p) => p.name === "Kunde Alt")!;
  expect(alt).toBeTruthy();
  await t.martin.change((d) => void addTask(d, { projectId: alt.id, title: "Aufmaß" }));
  await settle(t.martin);
  await t.martin.change(pick("Projekte 2026", right));
  await round(t.martin);
  return { ...t, alt: alt.id, drive, oldFolder: old.id };
}

describe("Projekte nach Wechsel der Hauptablage", () => {
  it("nachgestellt: falsch zugeordneter Ordner bleibt nach dem Wechsel – berg:work zeigt ihn als „außerhalb der Hauptablage“", async () => {
    const { martin, alt } = await wrongThenRight();
    const s = martin.store.getState();
    expect(s.projects.some((p) => p.name === "Kunde Neu")).toBe(true);
    expect(has(martin, alt)).toBe(true);
    expect(outsideMain(s).map((p) => p.id)).toContain(alt);
    expect(outsideMain(s).some((p) => p.name === "Kunde Neu")).toBe(false);
  });

  it("Martin löst ihn: nichts in Microsoft 365 gelöscht oder geändert außer seiner einstellungen.json, bleibt weg, Florian unberührt", async () => {
    const { florian, martin, mock, alt, drive, oldFolder } = await wrongThenRight();
    const planId = martin.store.getState().projects.find((p) => p.id === alt)!.graph?.extra?.planId;
    expect(planId).toBeTruthy();
    const since = mock.allRequests().length;
    release(martin, [alt]);
    await settle(martin);
    await round(martin);
    expect(has(martin, alt)).toBe(false);
    expect(deletes(mock, since)).toEqual([]);
    expect(writes(mock, since).filter((r) => r.path.includes(oldFolder) || /planner|projekt\.json|einrichtung\.json/.test(r.path))).toEqual([]);
    // Ordner, Unterordner, projekt.json und Plan sind noch da
    expect(drive.items.get(oldFolder)).toBeTruthy();
    expect(drivePath(drive, oldFolder, "Pläne")).toBeTruthy();
    expect(drivePath(drive, oldFolder, ".bergwork/projekt.json")).toBeTruthy();
    expect(mock.tenant.plans.has(planId!)).toBe(true);
    expect((settingsFile(mock, MARTIN)!["setup.releasedFolders"] as string[]).some((k) => k.includes(oldFolder))).toBe(true);
    // Florian: liest dieselbe (richtige) Hauptablage, seine Projekte bleiben alle
    const before = florian.store.getState().projects.map((p) => p.id);
    await round(florian);
    for (const id of before) expect(has(florian, id), id).toBe(true);
    expect(personalSetupOf(florian.store.getState()).releasedFolders).toBeUndefined();
  });

  it("Rückgängig: Projekt mit Aufgabe ist wieder da, Merker weg, der nächste Abgleich nimmt nichts weg", async () => {
    const { martin, mock, alt } = await wrongThenRight();
    const tasks = martin.store.getState().tasks.filter((x) => x.projectId === alt).length;
    const r = release(martin, [alt]);
    await settle(martin);
    const since = mock.allRequests().length;
    undoRelease(martin, r);
    await settle(martin);
    await round(martin);
    expect(has(martin, alt)).toBe(true);
    expect(martin.store.getState().tasks.filter((x) => x.projectId === alt).length).toBe(tasks);
    expect(personalSetupOf(martin.store.getState()).releasedFolders ?? []).toEqual([]);
    expect(deletes(mock, since)).toEqual([]);
  });
});

describe("Team: was Martin löst, bleibt bei Florian ein Projekt", () => {
  it("Rechtsklick in der Hauptablage: Martin löst Uferbogen, bei Florian bleibt es samt Plan und Aufgaben; Martin' Abgleich holt es nicht zurück", async () => {
    const { florian, martin, mock } = await team();
    const tasks = florian.store.getState().tasks.filter((x) => x.projectId === P && !x.deleted).length;
    const since = mock.allRequests().length;
    release(martin, [P]);
    await settle(martin);
    await round(martin);
    await round(martin);
    expect(has(martin, P)).toBe(false);
    expect(deletes(mock, since)).toEqual([]);
    await round(florian);
    expect(has(florian, P)).toBe(true);
    expect(florian.store.getState().tasks.filter((x) => x.projectId === P && !x.deleted).length).toBe(tasks);
    // Florian arbeitet weiter im Projekt – bei Martin taucht es dadurch nicht wieder auf
    await florian.change((d) => void addTask(d, { projectId: P, title: "Grenzstein prüfen" }));
    await settle(florian);
    await round(martin);
    expect(has(martin, P)).toBe(false);
  });

  it("zweites Gerät von Martin: der Merker kommt über sein Konto an, dort wird es auch gelöst – Florian nie", async () => {
    const { florian, martin, mock } = await team();
    const tablet = await harness({ mock, user: MARTIN });
    expect(has(tablet, P)).toBe(true);
    release(martin, [P]);
    await settle(martin);
    await round(tablet);
    await round(tablet);
    expect(has(tablet, P)).toBe(false);
    await round(florian);
    expect(has(florian, P)).toBe(true);
  });
});

describe("Robust: offline, 412, 429, 403", () => {
  it("offline gelöst: bleibt lokal weg, ein Abruf dazwischen holt es nicht zurück, danach steht der Merker im Konto", async () => {
    const { florian, martin, mock } = await team();
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });
    try {
      release(martin, [P]);
      await martin.sync.flush();
      await martin.pull();
      expect(has(martin, P)).toBe(false);
    } finally {
      Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
    }
    await settle(martin);
    expect(settingsFile(mock, MARTIN)!["setup.releasedFolders"]).toBeTruthy();
    await round(martin);
    expect(has(martin, P)).toBe(false);
    await round(florian);
    expect(has(florian, P)).toBe(true);
  });

  it("412 (zweites Gerät schrieb gleichzeitig einstellungen.json): beide Merker bleiben, nichts geht verloren", async () => {
    const { florian, martin, mock } = await team();
    const tablet = await harness({ mock, user: MARTIN });
    const other = martin.store.getState().projects.find((p) => p.id !== P && !p.archived && !p.baseId)!.id;
    release(tablet, [other]);
    await settle(tablet);
    // Martin' PC kennt den neuen Stand noch nicht (ETag veraltet → 412 → je Eintrag zusammengeführt)
    release(martin, [P]);
    await settle(martin);
    await round(martin);
    await round(tablet);
    for (const h of [martin, tablet]) {
      expect(has(h, P)).toBe(false);
      expect(has(h, other)).toBe(false);
    }
    const list = settingsFile(mock, MARTIN)!["setup.releasedFolders"] as string[];
    expect(list.length).toBeGreaterThanOrEqual(2);
    await round(florian);
    expect(has(florian, P) && has(florian, other)).toBe(true);
  });

  it("429 und verlorene Antwort beim Schreiben des Merkers: wiederholt, genau ein Eintrag je Ordner", async () => {
    const { florian, martin, mock } = await team();
    mock.inject({ method: "PUT", path: /einstellungen\.json/, status: 429, retryAfter: 1 });
    mock.inject({ method: "PUT", path: /einstellungen\.json/, status: 504, after: true });
    const r = release(martin, [P]);
    await settle(martin);
    expect(martin.sync.queue.size).toBe(0);
    const list = settingsFile(mock, MARTIN)!["setup.releasedFolders"] as string[];
    for (const k of r.keys) expect(list.filter((x) => x === k)).toHaveLength(1);
    await round(martin);
    expect(has(martin, P)).toBe(false);
    await round(florian);
    expect(has(florian, P)).toBe(true);
  });

  it("403 auf einstellungen.json: lokal bleibt es gelöst, nichts gelöscht, kein Dauerversuch; Florian unberührt", async () => {
    const { florian, martin, mock } = await team();
    mock.inject({ method: "PUT", path: /einstellungen\.json/, status: 403, times: 50 });
    const since = mock.allRequests().length;
    release(martin, [P]);
    await settle(martin);
    await round(martin);
    expect(has(martin, P)).toBe(false);
    expect(personalSetupOf(martin.store.getState()).releasedFolders?.length).toBeGreaterThan(0);
    expect(deletes(mock, since)).toEqual([]);
    await round(florian);
    expect(has(florian, P)).toBe(true);
  });
});

// Rückmeldung 23.11.2026: Projekte löschen können; was gilt, wenn der Ordner im Explorer gelöscht wird – Projektordner in OneDrive/SharePoint gelöscht (Papierkorb) und wiederhergestellt
describe("Projektordner im Explorer gelöscht", () => {
  /** Ordner samt Inhalt aus der Bibliothek nehmen (wie Papierkorb); liefert das Zurücklegen */
  function trashFolder(m: MockGraph, h: H, projectId: string) {
    const x = h.store.getState().projects.find((p) => p.id === projectId)!.graph!.extra!;
    const drive = m.tenant.drives.get(x.driveId!)!;
    const under = (id: string): boolean => id === x.folderId || (!!drive.items.get(id)?.parentId && under(drive.items.get(id)!.parentId!));
    const taken = [...drive.items.values()].filter((i) => under(i.id));
    for (const i of taken) drive.items.delete(i.id);
    return () => taken.forEach((i) => drive.items.set(i.id, i));
  }
  // #357: nicht mehr still archiviert – aktiv, Ordner als gelöscht gemerkt (Lage „in Microsoft 365 gelöscht“)
  const geloeschtAktiv = (h: H, id: string) => ((p) => !!p && !p.archived && !!p.vanishedAt && !!p.ordnerGeloeschtAt)(h.store.getState().projects.find((x) => x.id === id));

  it("Martin löscht den Ordner: bei beiden aktiv mit „gelöscht“ (#357, nicht still archiviert), nichts gelöscht oder geschrieben; Ordner zurück → bei beiden wieder da", async () => {
    const { florian, martin, mock } = await team();
    const tasks = florian.store.getState().tasks.filter((x) => x.projectId === P && !x.deleted).length;
    const putBack = trashFolder(mock, martin, P);
    const since = mock.allRequests().length;
    await round(martin);
    await round(florian);
    for (const h of [florian, martin]) {
      expect(geloeschtAktiv(h, P)).toBe(true);
      expect(h.store.getState().tasks.filter((x) => x.projectId === P && !x.deleted).length).toBe(tasks);
    }
    expect(deletes(mock, since)).toEqual([]);
    expect(writes(mock, since).filter((r) => /planner|projekt\.json|channels|onenote/.test(r.path))).toEqual([]);
    putBack();
    await round(martin);
    await round(florian);
    for (const h of [florian, martin]) {
      const p = h.store.getState().projects.find((x) => x.id === P)!;
      expect(p.archived).toBe(false);
      expect(p.vanishedAt).toBeUndefined();
    }
  });

  it("zweites Gerät und 0.1.19-Stand: „gelöscht“ steht nur im eigenen Zustand, projekt.json bekommt keinen neuen Schlüssel", async () => {
    const { florian, martin, mock } = await team();
    const tablet = await harness({ mock, user: MARTIN });
    const doc = JSON.parse(unb64(drivePath(mock.tenant.drives.get(florian.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.driveId!)!, florian.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!, ".bergwork/projekt.json")!.content!)) as Record<string, unknown>;
    expect(Object.keys(doc)).not.toContain("vanishedAt");
    trashFolder(mock, martin, P);
    await round(tablet);
    expect(geloeschtAktiv(tablet, P)).toBe(true);
    await round(florian);
    expect(geloeschtAktiv(florian, P)).toBe(true);
  });

  it("Bibliothek nicht lesbar (403) oder alle Ordner auf einmal weg: nichts archiviert", async () => {
    const { florian, martin, mock } = await team();
    const ids = florian.store.getState().projects.filter((p) => !p.archived && p.graph?.extra?.folderId).map((p) => p.id);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    mock.inject({ method: "GET", path: /\/children/, status: 403, times: 200 });
    await round(florian);
    for (const id of ids) expect(florian.store.getState().projects.find((p) => p.id === id)!.archived, id).toBeFalsy();
    for (const id of ids) trashFolder(mock, martin, id);
    await round(martin);
    for (const id of ids) expect(martin.store.getState().projects.find((p) => p.id === id)!.archived, id).toBeFalsy();
    // auf einmal alle weg: auch nicht als „gelöscht“ gemerkt (eher nicht erreichbar)
    for (const id of ids) expect(martin.store.getState().projects.find((p) => p.id === id)!.vanishedAt, id).toBeUndefined();
  });
});
