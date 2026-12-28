// Welche Änderungen gerade übertragen werden, und von wo wohin (Rückmeldung 24.11.2026: in den Aktivitäten sehen,
// welche Änderung gerade von wo nach wo übertragen wird): je Auftrag Art + Name, Ziel, Stand mit
// Grund, Sprung zum Objekt; gruppiert nach läuft / wartet / fertig; Markierung am Objekt ohne Zeitangabe.

import { afterEach, describe, expect, it, vi } from "vitest";
import { beschreibe, gruppiere, markeFuer, standVon } from "./auftraege";
import { emptyState } from "./map";
import type { QueuedOp } from "./queue";
import type { State } from "../domain/types";

vi.mock("./exec", () => ({ executeOp: vi.fn() }));

const NOW = Date.UTC(2026, 10, 24, 9, 0, 0);
afterEach(() => vi.useRealTimers());

function op(p: Partial<QueuedOp> & Pick<QueuedOp, "kind" | "ref">): QueuedOp {
  return { key: `${p.kind}:${p.ref}`, id: `op-${p.kind}-${p.ref}`, createdAt: NOW - 60_000, attempts: 0, waits: 0, nextAt: NOW, ...p };
}

function state(): State {
  const s = emptyState() as State;
  s.projects.push({ id: "p-1", name: "Musterhaus", number: "26-001", graph: { id: "g-p", extra: { planId: "plan-1" } } } as unknown as State["projects"][number]);
  s.buckets.push({ id: "b-1", projectId: "p-1", name: "Zu erledigen" } as unknown as State["buckets"][number]);
  s.tasks.push({ id: "t-1", projectId: "p-1", bucketId: "b-1", title: "Lageplan erstellen" } as unknown as State["tasks"][number]);
  s.contacts.push({ id: "c-1", name: "Max Mustermann", emails: [], projectIds: [] } as unknown as State["contacts"][number]);
  s.fileRoots.push({ id: "r-1", kind: "project", projectId: "p-1", label: "Musterhaus", storage: { kind: "sharepoint", site: "", library: "", path: "", url: "" } } as unknown as State["fileRoots"][number]);
  s.files.push({ id: "f-1", rootId: "r-1", parentId: null, name: "03_Messung", kind: "folder" } as unknown as State["files"][number]);
  s.files.push({ id: "f-2", rootId: "r-1", parentId: "f-1", name: "Lageplan.pdf", kind: "file" } as unknown as State["files"][number]);
  s.events.push({ id: "e-1", title: "Baubesprechung", start: "2026-11-25T08:00:00Z", projectId: "p-1" } as unknown as State["events"][number]);
  return s;
}

describe("was und von wo nach wo", () => {
  const s = state();
  it("Florians Beispiele: Kontakt, Aufgabe mit Plan und Bucket, Datei vom PC, projekt.json", () => {
    expect(beschreibe(op({ kind: "contact.patch", ref: "c-1" }), s)).toMatchObject({ was: "Kontakt Max Mustermann", aktion: "geändert", wohin: "→ Outlook-Kontakte" });
    expect(beschreibe(op({ kind: "task.create", ref: "t-1" }), s)).toMatchObject({ was: "Aufgabe Lageplan erstellen", aktion: "neu", wohin: "→ Planner Musterhaus · Zu erledigen", ziel: { projectId: "p-1", tab: "tasks", item: "t-1" } });
    expect(beschreibe(op({ kind: "file.upload", ref: "f-2" }), s)).toMatchObject({ was: "Datei Lageplan.pdf", aktion: "Hochladen", wohin: "Dieser PC → SharePoint · Musterhaus/03_Messung", ziel: { projectId: "p-1", tab: "files", item: "f-2" } });
    expect(beschreibe(op({ kind: "project.doc", ref: "p-1" }), s)).toMatchObject({ was: "Projektdaten Musterhaus", wohin: "→ projekt.json · Musterhaus" });
  });

  it("weitere Arten: Termin, Ordner, Einrichtung, Aufgabe ohne Plan (To Do), Unbekanntes", () => {
    expect(beschreibe(op({ kind: "event.delete", ref: "e-1" }), s)).toMatchObject({ was: "Termin Baubesprechung", aktion: "gelöscht", wohin: "→ Outlook-Kalender", ziel: { projectId: "p-1", tab: "calendar" } });
    expect(beschreibe(op({ kind: "file.create", ref: "f-1" }), s)).toMatchObject({ was: "Ordner 03_Messung", aktion: "neu", wohin: "→ SharePoint · Musterhaus" });
    expect(beschreibe(op({ kind: "doc.setup", ref: "setup" }), s)).toMatchObject({ was: "Einrichtung", wohin: "→ einrichtung.json" });
    expect(beschreibe(op({ kind: "project.rename", ref: "p-1" }), s)).toMatchObject({ was: "Projekt Musterhaus", aktion: "umbenannt", wohin: "→ Projektordner, Plan und Kanal" });
    const todo = state();
    delete (todo.projects[0] as { graph?: unknown }).graph;
    expect(beschreibe(op({ kind: "task.patch", ref: "t-1" }), todo).wohin).toBe("→ To Do");
    // gelöschtes Objekt: nur die Art, nie die ID
    const gone = beschreibe(op({ kind: "task.delete", ref: "t-unbekannt" }), s);
    expect(gone.was).toBe("Aufgabe");
    expect(JSON.stringify(gone)).not.toContain("t-unbekannt");
  });
});

describe("Stand und Gruppen", () => {
  it("läuft, wartet mit Grund, Fehlversuch mit Neuversuch, Freigabe, als Nächstes", () => {
    expect(standVon(op({ kind: "task.patch", ref: "t-1", started: true }), NOW)).toMatchObject({ stand: "running", text: "läuft" });
    expect(standVon(op({ kind: "task.patch", ref: "t-1", paused: "offline" }), NOW)).toMatchObject({ stand: "waiting", text: "keine Verbindung", haengt: true });
    expect(standVon(op({ kind: "task.patch", ref: "t-1", paused: "denied" }), NOW)).toMatchObject({ text: "wartet auf Freigabe", haengt: true });
    expect(standVon(op({ kind: "task.patch", ref: "t-1", attempts: 3, error: "PATCH /planner/tasks/x: 429 Too Many", nextAt: NOW + 20_000 }), NOW)).toMatchObject({ text: "Microsoft 365 ist überlastet (429) · Versuch 3 · neuer Versuch in 20 s", grund: "Microsoft 365 ist überlastet (429)" });
    expect(standVon(op({ kind: "event.patch", ref: "e-1" }), NOW)).toMatchObject({ stand: "next", text: "als Nächstes" });
  });

  it("alle Aufträge, gruppiert: läuft gerade, wartet (Hängendes zuerst), fertig in den letzten Minuten", () => {
    const ops = Array.from({ length: 40 }, (_, i) => op({ kind: "event.patch", ref: "e-1", id: `o${i}`, createdAt: NOW - 1000 * i }));
    ops.push(op({ kind: "contact.patch", ref: "c-1", paused: "auth" }), op({ kind: "task.create", ref: "t-1", started: true }));
    const recent = [
      { op: op({ kind: "file.upload", ref: "f-2" }), at: NOW - 30_000, result: "done" as const },
      { op: op({ kind: "task.patch", ref: "t-1" }), at: NOW - 60_000, result: "failed" as const, text: "PATCH /planner/tasks/x: 403 Forbidden" },
      { op: op({ kind: "event.patch", ref: "e-1" }), at: NOW - 20 * 60_000, result: "done" as const },
    ];
    const g = gruppiere({ ops, recent }, state(), NOW);
    expect(g.laeuft.map((a) => a.was)).toEqual(["Aufgabe Lageplan erstellen"]);
    // alle 41 wartenden, nicht nur fünf; das Hängende zuerst
    expect(g.wartet).toHaveLength(41);
    expect(g.wartet[0]).toMatchObject({ was: "Kontakt Max Mustermann", text: "Anmeldung nötig", haengt: true });
    expect(g.haengen).toBe(1);
    // fertig: nur die letzten 10 Minuten, abgelehnte mit Grund
    expect(g.fertig.map((a) => [a.was, a.text])).toEqual([
      ["Datei Lageplan.pdf", "übertragen"],
      ["Aufgabe Lageplan erstellen", "nicht übertragen: kein Zugriff (403)"],
    ]);
    // nur Aufträge der Aktivität (z. B. Zuordnungen)
    expect(gruppiere({ ops, recent }, state(), NOW, (o) => o.kind === "contact.patch").wartet).toHaveLength(1);
  });

  it("Markierung am Objekt: „wird übertragen“ bzw. „wartet: Grund“, ohne Zeitangabe", () => {
    const ops = [op({ kind: "task.patch", ref: "t-1", attempts: 2, error: "PATCH /x: 503 Unavailable", nextAt: NOW + 7000 }), op({ kind: "contact.patch", ref: "c-1" })];
    expect(markeFuer("t-1", ops, NOW)).toEqual({ haengt: true, text: "wartet: Microsoft 365 ist überlastet (503)" });
    expect(markeFuer("t-1", ops, NOW + 3000)).toEqual(markeFuer("t-1", ops, NOW));
    expect(markeFuer("c-1", ops, NOW)).toEqual({ haengt: false, text: "wird übertragen" });
    expect(markeFuer("e-1", ops, NOW)).toBeNull();
  });
});

describe("Warteschlange als Quelle", () => {
  it("merkt Erledigtes und Abgelehntes und benachrichtigt gedrosselt", async () => {
    vi.useFakeTimers();
    const { executeOp } = await import("./exec");
    const { OpQueue } = await import("./queue");
    const store = new Map<string, unknown>();
    const kv = { get: async <T,>(k: string) => store.get(k) as T | undefined, set: async (k: string, v: unknown) => void store.set(k, v), delete: async (k: string) => void store.delete(k) };
    const q = new OpQueue(kv as never);
    const seen = vi.fn();
    q.subscribe(seen);
    q.enqueue([{ key: "contact.patch:c-1", kind: "contact.patch", ref: "c-1" }, { key: "task.patch:t-1", kind: "task.patch", ref: "t-1" }], Date.now());
    vi.mocked(executeOp).mockImplementation(async (o) => (o.kind === "contact.patch" ? { status: "done" } : { status: "failed", text: "403 Forbidden" }) as never);
    const s = state();
    await q.run({ context: () => ({ state: s }) as never, apply: () => undefined });
    expect(q.ops).toHaveLength(0);
    expect(q.recent.map((r) => [r.op.kind, r.result])).toEqual([
      ["task.patch", "failed"],
      ["contact.patch", "done"],
    ]);
    // viele Änderungen in kurzer Zeit: eine Benachrichtigung
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
