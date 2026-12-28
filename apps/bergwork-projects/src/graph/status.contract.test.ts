// Vertragstest Statusmodell: Die Bedeutung eines Status liegt in .bergwork/projekt.json und kommt auf einem zweiten
// Gerät (bzw. bei Kollegen) genauso an – ohne Raten aus dem Namen (VERALLGEMEINERUNG.md Befund S3).

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { bucketsOf, openCountOf, progressOf } from "../domain/selectors";
import { addBucket, moveTask, renameBucket, setBucketStatus } from "../domain/tasks";
import type { ProjectDoc } from "./docs";
import { harness } from "./testing";
import { b64 } from "./mock/store";

const P = "p-sonnenhain";
const statuses = (s: State, projectId = P) =>
  bucketsOf(s, projectId).map(({ name, kind, icon, color, countsDone, countsTotal, actionable, parksProject, reminders, isDefault, unconfirmed }) => ({
    name, kind, icon, color, countsDone, countsTotal, actionable, parksProject, reminders, isDefault, unconfirmed,
  }));
const byName = (s: State, name: string, projectId = P) => bucketsOf(s, projectId).find((b) => b.name === name)!;

describe("Status-Definition in Microsoft 365", () => {
  it("Planner: Umbenennen, eigenes Symbol, neuer nicht-erledigter Status kommen auf dem zweiten Gerät gleich an", async () => {
    const a = await harness();
    // Florians Beispiele: „Abgeschlossen“ heißt anders (gleiche Funktion), eigenes Symbol, weiterer Status wie „Bearbeitung Extern“
    let extra = "";
    await a.change((d) => {
      renameBucket(d, byName(d, "Abgeschlossen").id, "Fertig");
      setBucketStatus(d, byName(d, "Prüfung").id, { icon: "badge-check", color: "pink" });
      extra = addBucket(d, P, { name: "Beim Kunden", kind: "active", actionable: false }, byName(d, "Bearbeitung Extern").id);
    });
    for (let i = 0; i < 3 && a.sync.queue.size; i += 1) await a.sync.flush();
    const lager = a.store.getState().tasks.find((t) => t.projectId === P && t.title === "Lageplan erstellen")!;
    await a.change((d) => void moveTask(d, lager.id, extra));
    for (let i = 0; i < 3 && a.sync.queue.size; i += 1) await a.sync.flush();
    expect(a.store.getState().buckets.find((b) => b.id === extra)?.graph?.id).toBeTruthy();

    // projekt.json trägt die Bedeutung je Planner-Bucket
    const docs = a.mock.requests.filter((r) => r.method === "PUT" && /projekt\.json/.test(r.path)).map((r) => (typeof r.body === "string" ? (JSON.parse(r.body) as ProjectDoc) : (r.body as ProjectDoc)));
    const last = docs.filter((d) => d.id === P).at(-1)!;
    expect(last.statuses?.every((x) => x.graphId)).toBe(true);
    expect(last.statuses?.find((x) => x.name === "Beim Kunden")).toMatchObject({ kind: "active", actionable: false });

    // zweites Gerät: frischer Zustand, liest Planner + projekt.json
    const b = await harness({ mock: a.mock });
    const sa = a.store.getState();
    const sb = b.store.getState();
    expect(statuses(sb)).toEqual(statuses(sa));
    expect(statuses(sb).some((x) => x.unconfirmed)).toBe(false);
    expect(byName(sb, "Fertig")).toMatchObject({ kind: "done" });
    expect(byName(sb, "Prüfung")).toMatchObject({ icon: "badge-check", color: "pink" });
    expect(byName(sb, "Beim Kunden")).toMatchObject({ kind: "active", actionable: false });
    // gleiche Rechnung auf beiden Geräten
    expect(progressOf(sb, P)).toEqual(progressOf(sa, P));
    expect(openCountOf(sb, P, "company")).toEqual(openCountOf(sa, P, "company"));
  });

  it("Planner-Bucket ohne Eintrag in projekt.json: Grundart nur als Vorschlag (unbestätigt), Bestätigen wird gespeichert", async () => {
    const a = await harness();
    // Datei ohne Status-Definition (z. B. Plan, den jemand nur in Planner gepflegt hat)
    for (const drive of a.mock.tenant.drives.values())
      for (const item of drive.items.values())
        if (item.name === "projekt.json" && item.content) {
          const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (ch) => ch.charCodeAt(0)))) as ProjectDoc;
          if (doc.id !== P) continue;
          delete doc.statuses;
          item.content = b64(JSON.stringify(doc));
        }
    const c = await harness({ mock: a.mock });
    const guessed = bucketsOf(c.store.getState(), P);
    expect(guessed.every((x) => x.unconfirmed)).toBe(true);
    expect(guessed.filter((x) => x.isDefault)).toHaveLength(1);
    expect(guessed.some((x) => x.kind === "done")).toBe(true);
    // Bestätigen (Board: „Grundart bestätigen“) schreibt die Bedeutung nach projekt.json → drittes Gerät rät nicht mehr
    await c.change((d) => {
      for (const x of bucketsOf(d, P)) setBucketStatus(d, x.id, { kind: x.kind });
    });
    for (let i = 0; i < 3 && c.sync.queue.size; i += 1) await c.sync.flush();
    expect(bucketsOf(c.store.getState(), P).some((x) => x.unconfirmed)).toBe(false);
    const d = await harness({ mock: a.mock });
    expect(bucketsOf(d.store.getState(), P).some((x) => x.unconfirmed)).toBe(false);
    expect(statuses(d.store.getState())).toEqual(statuses(c.store.getState()));
  });

  it("To Do (persönliches Konto): Status stehen nur in projekt.json und kommen gleich an", async () => {
    const a = await harness({ kind: "personal" });
    await a.change((d) => {
      renameBucket(d, byName(d, "Abgeschlossen").id, "Erledigt ✓");
      setBucketStatus(d, byName(d, "Backlog").id, { icon: "inbox" });
      addBucket(d, P, { name: "Verworfen", kind: "canceled" });
    });
    for (let i = 0; i < 3 && a.sync.queue.size; i += 1) await a.sync.flush();
    const b = await harness({ kind: "personal", mock: a.mock });
    expect(statuses(b.store.getState())).toEqual(statuses(a.store.getState()));
    expect(progressOf(b.store.getState(), P)).toEqual(progressOf(a.store.getState(), P));
  });
});
