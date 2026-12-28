// Vertragstest „Projekt von Hand erledigt“ (#141, Rückmeldung 23.11.2026: ein Projekt auch von Hand als erledigt
// abhaken können). Zwei Personen am selben Mandanten (Florian = Mock-Konto Tobias, Martin =
// Mock-Konto Alex), jede mit eigenem Zustand und eigener Warteschlange. Das Häkchen steht in
// `.bergwork/projekt-team.json` (`done`), gilt fürs Team, lässt sich zurücknehmen; der spätere Zeitpunkt gilt; was
// danach neu und offen dazukommt, öffnet das Projekt nicht wieder.

import { afterEach, describe, expect, it } from "vitest";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { seed } from "../domain/seed";
import { setProjectDone } from "../domain/project-done";
import { companyGroup, newSinceDone, personalGroup } from "../domain/selectors";
import { addTask } from "../domain/tasks";
import type { TeamDoc } from "./docs";
import { drivePath } from "./mock/store";
import { harness, type Harness } from "./testing";

type ID = string;
const P = "p-uferbogen";
const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

const fileItem = (h: Harness, projectId: ID) => {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  const d = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  return drivePath(d, p.graph!.extra!.folderId!, ".bergwork/projekt-team.json");
};
const decode = (b64: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
const encode = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
/** projekt-team.json direkt aus dem Mock (was Microsoft 365 gerade hat) */
const teamFile = (h: Harness, projectId: ID): (TeamDoc & Record<string, unknown>) | null => {
  const item = fileItem(h, projectId);
  return item?.content ? decode(item.content) : null;
};
/** Datei so ändern, wie es ein anderes Gerät getan hätte (neue Fassung, ETag ändert sich) */
const writeTeamFile = (h: Harness, projectId: ID, change: (doc: Record<string, unknown>) => void) => {
  const item = fileItem(h, projectId)!;
  const doc = decode(item.content!) as Record<string, unknown>;
  change(doc);
  item.content = encode(doc);
  item.version += 1;
};

const proj = (h: Harness) => h.store.getState().projects.find((p) => p.id === P)!;

afterEach(resetHinweise);

async function team(): Promise<{ florian: Harness; martin: Harness }> {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  const meM = martin.store.getState().me;
  await florian.change((d) => {
    const p = d.projects.find((x) => x.id === P)!;
    for (const who of [d.me, meM]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
  });
  await flushAll(florian);
  await martin.pull();
  return { florian, martin };
}

describe("Projekt von Hand erledigt (#141): gilt fürs Team, zurücknehmbar, späterer Zeitpunkt gilt", () => {
  it("Florian hakt ab → Martin sieht es erledigt; Martin nimmt zurück → bei Florian gilt wieder die automatische Gruppe", async () => {
    const { florian, martin } = await team();
    const F = florian.store.getState().me;
    const automatic = companyGroup(martin.store.getState(), proj(martin));
    expect(automatic).not.toBe("done");
    await florian.change((d) => setProjectDone(d, P, true));
    await flushAll(florian);
    expect(teamFile(florian, P)?.done).toMatchObject({ on: true, by: F });
    await martin.pull();
    expect(proj(martin).manualDone).toMatchObject({ on: true, by: F });
    expect(companyGroup(martin.store.getState(), proj(martin))).toBe("done");
    // Martin nimmt es zurück: fürs Team, mit Zeitpunkt und Person
    await martin.change((d) => setProjectDone(d, P, false, new Date(Date.now() + 1000)));
    await flushAll(martin);
    expect(teamFile(florian, P)?.done).toMatchObject({ on: false, by: martin.store.getState().me });
    await florian.pull();
    expect(proj(florian).manualDone?.on).toBe(false);
    expect(companyGroup(florian.store.getState(), proj(florian))).toBe(automatic);
  });

  it("gleichzeitig: wer später geklickt hat, gilt – auch wenn das frühere Häkchen danach geschrieben wird", async () => {
    const { florian, martin } = await team();
    const M = martin.store.getState().me;
    // Martin hakt um 10:05 ab und nimmt es um 10:06 zurück (geschrieben)
    await martin.change((d) => setProjectDone(d, P, true, new Date("2026-11-23T10:05:00Z")));
    await martin.change((d) => setProjectDone(d, P, false, new Date("2026-11-23T10:06:00Z")));
    await flushAll(martin);
    expect(teamFile(martin, P)?.done).toMatchObject({ on: false, by: M, at: "2026-11-23T10:06:00.000Z" });
    // Florian hatte um 10:00 abgehakt, war aber ohne Netz – kommt erst jetzt an: Martin' späterer Stand bleibt
    await florian.change((d) => setProjectDone(d, P, true, new Date("2026-11-23T10:00:00Z")));
    await flushAll(florian);
    expect(teamFile(florian, P)?.done).toMatchObject({ on: false, by: M });
    expect(proj(florian).manualDone).toMatchObject({ on: false, by: M });
  });

  it("Datei ändert sich zwischen Lesen und Schreiben (412) und kennt Felder einer neueren Fassung: geschrieben, nichts verloren", async () => {
    const { florian } = await team();
    await florian.change((d) => setProjectDone(d, P, true, new Date("2026-11-23T09:00:00Z")));
    await flushAll(florian);
    writeTeamFile(florian, P, (doc) => void (doc.zukunft = { von: "0.1.22" }));
    florian.mock.inject({ method: "PUT", path: /projekt-team\.json/, status: 412, times: 1 });
    await florian.change((d) => setProjectDone(d, P, false, new Date("2026-11-23T09:30:00Z")));
    await flushAll(florian);
    const doc = teamFile(florian, P)!;
    expect(doc.done).toMatchObject({ on: false, at: "2026-11-23T09:30:00.000Z" });
    expect(doc.zukunft).toEqual({ von: "0.1.22" });
    expect(doc.format).toBe(1);
  });

  it("neue offene Aufgabe danach: bleibt erledigt (öffnet sich nicht von selbst), zeigt aber, dass etwas neu ist", async () => {
    const { florian, martin } = await team();
    await florian.change((d) => setProjectDone(d, P, true, new Date(Date.now() - 60_000)));
    await flushAll(florian);
    await martin.pull();
    await martin.change((d) => void addTask(d, { projectId: P, title: "Rechnung stellen" }));
    await flushAll(martin);
    await florian.pull();
    const s = florian.store.getState();
    expect(companyGroup(s, proj(florian))).toBe("done");
    expect(newSinceDone(s, proj(florian))).toBeGreaterThanOrEqual(1);
    // persönlich: „Nichts offen“, solange das Projekt mich etwas angeht
    expect(["done", "none"]).toContain(personalGroup(s, P));
  });

  it("älterer App-Stand (0.1.20) schreibt projekt-team.json ohne `done`-Wissen: das Häkchen bleibt stehen", async () => {
    const { florian } = await team();
    await florian.change((d) => setProjectDone(d, P, true));
    await flushAll(florian);
    // 0.1.20 schreibt per Zusammenführen je Schlüssel nur seine Schlüssel (contacts/stamps/conflicts)
    writeTeamFile(florian, P, (doc) => void (doc.stamps = { ownerId: { value: "", by: "u-x", at: "2026-11-23T08:00:00Z" } }));
    await florian.pull();
    expect(proj(florian).manualDone?.on).toBe(true);
    expect(teamFile(florian, P)?.done?.on).toBe(true);
  });

  it("Projekt ohne Ordner in Microsoft 365: nie still – Hinweis mit Ausweg „Ablage“; nachgetragen, Hinweis weg", async () => {
    const { florian } = await team();
    const known = { ...proj(florian).graph!.extra! };
    const knownRoot = florian.store.getState().fileRoots.find((r) => r.id === `root:${P}`)?.storage;
    florian.store.applyExternal((d) => {
      const p = d.projects.find((y) => y.id === P)!;
      p.folderOnly = true;
      const { folderId: _f, driveId: _d, ...rest } = p.graph!.extra!;
      p.graph = { ...p.graph!, extra: rest };
      const root = d.fileRoots.find((r) => r.id === `root:${P}`);
      if (root) root.storage = { kind: "network", site: "nas", library: "projekte", path: "uferbogen", url: "\\\\nas\\projekte" } as never;
    });
    await florian.change((d) => setProjectDone(d, P, true));
    await flushAll(florian);
    const hw = getHinweise().find((x) => x.key === "auftrag:abgleich:ohneOrt:projekt");
    expect(hw).toMatchObject({ bereich: "abgleich", wer: "verwalter", ziel: { art: "projekt", name: proj(florian).name } });
    expect(hw!.aktionen).toContainEqual({ id: "ablage" });
    // hier gilt es trotzdem
    expect(proj(florian).manualDone?.on).toBe(true);
    // Ort bekannt: „Erneut versuchen“ trägt es nach, der Hinweis verschwindet
    florian.store.applyExternal((d) => {
      const p = d.projects.find((y) => y.id === P)!;
      delete p.folderOnly;
      p.graph = { ...p.graph!, extra: known };
      const root = d.fileRoots.find((r) => r.id === `root:${P}`);
      if (root) root.storage = knownRoot;
    });
    await hw!.erneut!();
    await flushAll(florian);
    expect(teamFile(florian, P)?.done?.on).toBe(true);
    expect(getHinweise().filter((x) => x.key.startsWith("auftrag:abgleich:ohneOrt"))).toEqual([]);
  });
});
