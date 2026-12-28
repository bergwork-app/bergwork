// Team-Protokoll aus dem Zustand: Sitzung mit Quellen, Änderungen mit Auslöser, Projektgruppen-Wechsel, doppelte
// Buckets – ohne Namen (Rückmeldung 23.11.2026: Stempeluhr-Leiste weg, Projekt springt nach „Erledigt“, Buckets doppelt).

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { onAppLog } from "../platform/applog";
import { kurz } from "../platform/teamlog";
import { clockOut, pauseActivity, pauseWork, startActivity, stopActivity } from "../domain/time";
import { sessionFacts, startTeamWatch } from "./teamlog-state";
import { testStore } from "./testing";

const tick = () => new Promise((r) => setTimeout(r, 15));
const P = "p-uferbogen";

async function watched() {
  const store = testStore(seed());
  const lines: string[] = [];
  const offTap = onAppLog((level, text) => lines.push(`${level} ${text}`));
  const off = startTeamWatch(store, 0);
  await tick();
  return {
    store,
    lines,
    stop: () => {
      off();
      offTap();
    },
  };
}

describe("Sitzungsangaben", () => {
  it("Module und Stempeluhr mit Quelle: Einrichtung, Lizenz, Standard bzw. eigene Einstellung", () => {
    const s = seed();
    s.setup!.modules = { notes: false };
    s.graph = { pending: 0, available: { chat: false } };
    delete s.personalSetup?.[s.me];
    const f = sessionFacts(s, { mode: "real" });
    expect(f.get("modul.notes")).toBe("aus(Einrichtung)");
    expect(f.get("modul.chat")).toBe("aus(Lizenz)");
    expect(f.get("modul.time")).toBe("an(Standard)");
    expect(f.get("stempeluhr")).toBe("an(Standard)");
    expect(f.get("persoenlich")).toBe("nein");
    expect(f.get("ich")).toBe(kurz(s.me));
    for (const v of f.values()) expect(v).not.toMatch(/\s/);
  });
});

describe("Wächter", () => {
  it("Start-Zeile, dann nur Änderungen mit Auslöser (Stempeluhr aus durch eigene Bedienung)", async () => {
    const w = await watched();
    expect(w.lines.some((l) => l.startsWith("info [sitzung] Start: ") && l.includes(" stempeluhr="))).toBe(true);
    w.lines.length = 0;
    w.store.mutate("Test", (d) => {
      d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, timeTracking: false };
    });
    await tick();
    w.stop();
    const changed = w.lines.find((l) => l.includes("[sitzung] geändert"));
    expect(changed).toMatch(/Auslöser eigene-bedienung\): .*stempeluhr an\((eigene|Standard)\)→aus\(eigene\)/);
  });

  it("Projekt springt nach „Erledigt“: Gruppenwechsel mit Aufgabenzahlen und Auslöser Abgleich", async () => {
    const w = await watched();
    w.lines.length = 0;
    w.store.applyExternal((d) => {
      for (const t of d.tasks) if (t.projectId === P) t.completedAt = "2026-11-23T10:00:00Z";
    });
    await tick();
    w.stop();
    const line = w.lines.find((l) => l.includes("[projekte] Gruppe geändert"));
    expect(line).toBeDefined();
    expect(line).toContain("(Auslöser abgleich)");
    expect(line).toMatch(new RegExp(`${kurz(P)} (active|waiting)→done[^(]* \\(Grund: [^)]*Aufgaben (\\d+)→\\2, offen \\d+→0`));
  });

  it("Aufgaben als in Planner gelöscht markiert: „Meine“-Gruppe und Grund stehen in der Zeile", async () => {
    const w = await watched();
    w.lines.length = 0;
    // die offenen Aufgaben fehlen in Planner, die abgeschlossenen bleiben: Projekt springt nach „Erledigt“
    const all = w.store.getState().tasks.filter((t) => t.projectId === P);
    const was = all.filter((t) => t.deleted).length;
    const open = all.filter((t) => !t.deleted && !t.completedAt).length;
    w.store.applyExternal((d) => {
      for (const t of d.tasks) if (t.projectId === P && !t.completedAt) t.deleted = true;
    });
    await tick();
    w.stop();
    const line = w.lines.find((l) => l.includes("[projekte] Gruppe geändert"));
    expect(line).toBeDefined();
    expect(line).toContain("(Auslöser abgleich)");
    expect(line).toContain(`als gelöscht markiert ${was}→${was + open}`);
  });

  it("Einzige eigene Aufgabe erledigt (Rückmeldung 24.11.): „Meine“-Wechsel mit Grund vorher und nachher, wie im Tooltip", async () => {
    const w = await watched();
    // P: genau eine offene Aufgabe für mich, alles andere fremd bzw. erledigt, keine Uhr, Mails oder Termine von mir
    let mine = "";
    w.store.mutate("Vorbereiten", (d) => {
      d.activities = d.activities.filter((a) => a.end);
      d.events = (d.events ?? []).filter((e) => e.projectId !== P);
      for (const m of d.mails) if (d.conversations[m.conversationId] === P) m.done = true;
      const someoneElse = d.people.find((x) => x.id !== d.me)!.id;
      for (const t of d.tasks) if (t.projectId === P) {
        t.assigneeIds = [someoneElse];
        delete t.createdBy;
        delete t.history;
      }
      const t = d.tasks.find((x) => x.projectId === P && !x.deleted && !x.completedAt && d.buckets.find((b) => b.id === x.bucketId)?.kind === "open")!;
      t.assigneeIds = [d.me];
      mine = t.id;
    });
    await tick();
    w.lines.length = 0;
    w.store.mutate("Erledigt", (d) => void (d.tasks.find((t) => t.id === mine)!.completedAt = new Date().toISOString()));
    await tick();
    w.stop();
    const line = w.lines.find((l) => l.includes("[projekte] Gruppe geändert"));
    expect(line).toContain(`meine active→done [eigene offene Aufgaben 1, erste ${kurz(mine)} → nichts offen]`);
    expect(line).toContain("eigene Aufgaben");
    expect(line).toContain("(Auslöser eigene-bedienung)");
  });

  it("Zahl unter „Meine“ (#267): Start-Zeile mit aktiv/mit Zahl, bei Änderung der Grund der Projekte ohne Zahl", async () => {
    const w = await watched();
    const start = w.lines.find((l) => l.includes("[projekte] Zahl unter „Meine“"));
    expect(start).toMatch(/aktiv \d+, mit Zahl \d+, ohne Zahl \d+/);
    // Seed: jedes aktive Projekt zählt (kein Grund ohne Zahl, nichts „unerwartet“)
    expect(start).toContain("ohne Zahl 0");
    // P: eigene offene Aufgaben nur noch in einem Status, der nicht handlungsfähig ist → oben, aber ohne Zahl
    let task = "";
    w.lines.length = 0;
    w.store.mutate("Status", (d) => {
      d.activities = d.activities.filter((a) => a.end);
      d.events = (d.events ?? []).filter((e) => e.projectId !== P);
      for (const m of d.mails) if (d.conversations[m.conversationId] === P) m.done = true;
      const someoneElse = d.people.find((x) => x.id !== d.me)!.id;
      for (const t of d.tasks) if (t.projectId === P) {
        t.assigneeIds = [someoneElse];
        delete t.createdBy;
        delete t.history;
      }
      const t = d.tasks.find((x) => x.projectId === P && !x.deleted && !x.completedAt && d.buckets.find((b) => b.id === x.bucketId)?.kind === "open")!;
      t.assigneeIds = [d.me];
      d.buckets.find((b) => b.id === t.bucketId)!.actionable = false;
      task = t.id;
    });
    await tick();
    w.stop();
    expect(task).not.toBe("");
    const line = w.lines.find((l) => l.includes("[projekte] Zahl unter „Meine“"));
    expect(line).toMatch(/ohne Zahl 1 \[open 1\]/);
    expect(line).toContain(`${kurz(P)}:open`);
    expect(line).not.toContain("unerwartet");
  });

  it("Play, Pause, Stopp, Wechsel und Pause der Arbeitszeit: sofort, mit gekürzten IDs und Auslöser", async () => {
    const w = await watched();
    w.store.mutate("Aus", (d) => clockOut(d), { undoable: false });
    w.lines.length = 0;
    const other = w.store.getState().projects.find((p) => p.id !== P && !p.archived)!.id;
    w.store.mutate("Play", (d) => startActivity(d, P), { undoable: false });
    w.store.mutate("Pause", (d) => pauseActivity(d), { undoable: false });
    w.store.mutate("Play", (d) => startActivity(d, P), { undoable: false });
    w.store.mutate("Wechsel", (d) => startActivity(d, other), { undoable: false });
    w.store.mutate("Stopp", (d) => stopActivity(d), { undoable: false });
    w.store.mutate("Play", (d) => startActivity(d, P), { undoable: false });
    w.store.mutate("Pause", (d) => pauseWork(d), { undoable: false });
    const clock = w.lines.filter((l) => l.includes("[uhr]"));
    w.stop();
    expect(clock).toEqual([
      `info [uhr] Play Projekt ${kurz(P)} (Auslöser eigene-bedienung)`,
      `info [uhr] Pause Projekt ${kurz(P)} (Auslöser eigene-bedienung)`,
      `info [uhr] Play Projekt ${kurz(P)} (Auslöser eigene-bedienung)`,
      `info [uhr] Wechsel Projekt ${kurz(P)} → Projekt ${kurz(other)} (Auslöser eigene-bedienung)`,
      `info [uhr] Stopp Projekt ${kurz(other)} (Auslöser eigene-bedienung)`,
      `info [uhr] Play Projekt ${kurz(P)} (Auslöser eigene-bedienung)`,
      `info [uhr] Pause (Arbeitszeit) Projekt ${kurz(P)} (Auslöser eigene-bedienung)`,
    ]);
  });

  it("doppelte Buckets: gleicher Name im selben Projekt wird gemeldet, mit Planner-ID oder „lokal“", async () => {
    const w = await watched();
    w.lines.length = 0;
    w.store.applyExternal((d) => {
      const b = d.buckets.find((x) => x.projectId === P)!;
      d.buckets.push({ ...b, id: "b-doppelt", graph: { id: "planner-b-2" } });
    });
    await tick();
    w.stop();
    const line = w.lines.find((l) => l.includes("[bucket] doppelte Buckets geändert"));
    expect(line).toContain(`${kurz(P)}:[`);
    expect(line).toContain(`${kurz("b-doppelt")}=${kurz("planner-b-2")}`);
  });

  it("keine Namen: Projekt-, Personen-, Firmennamen und Adressen tauchen in keiner Zeile auf", async () => {
    const w = await watched();
    w.store.mutate("Test", (d) => {
      d.setup!.modules = { time: false };
      for (const t of d.tasks) t.completedAt = "2026-11-23T10:00:00Z";
    });
    await tick();
    w.stop();
    const s = w.store.getState();
    const names = [...s.projects.map((p) => p.name), ...s.people.flatMap((p) => [p.name, p.email]), s.company.name, ...s.buckets.map((b) => b.name), ...s.tasks.map((t) => t.title)].filter((x) => x && x.length >= 5);
    const text = w.lines.join("\n");
    expect(w.lines.length).toBeGreaterThan(2);
    for (const n of names) expect(text, n).not.toContain(n);
  });
});
