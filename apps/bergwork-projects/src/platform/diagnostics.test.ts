import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { diagnosticsSummary } from "./diagnostics";
import type { QueuedOp } from "../graph/queue";

// Protokoll-ZIP (20.11.2026, Übergabe 0.1.11): Übersicht nur aus Anzahlen/Arten/Fehlerständen – keine Inhalte
describe("diagnosticsSummary", () => {
  const s = seed();
  s.graph = { account: { name: "Florian Fischer", email: "florian@firma.example", tenantId: "t-1" }, pending: 2, error: "HTTP 403 für chef@firma.example", lastSync: "2026-11-20T12:00:00Z" };
  const queue = [
    { id: "op-1", kind: "mail.send", key: "mail.send:m1", ref: "m1", createdAt: 0, attempts: 3, waits: 0, nextAt: 0, error: "HTTP 403 (kein Senden als)" },
    { id: "op-2", kind: "event.update", key: "event.update:e1", ref: "e1", createdAt: 0, attempts: 0, waits: 0, nextAt: 0, unknown: true },
  ] as unknown as QueuedOp[];
  const out = diagnosticsSummary({ state: s, mode: "real", queue, update: { current: "0.1.11", channel: "test" } }, new Date("2026-11-20T15:00:00Z"));
  const text = JSON.stringify(out);

  it("zählt Bereiche, Warteschlange und Abgleich", () => {
    expect((out.anzahl as Record<string, number>).mails).toBe(s.mails.length);
    expect((out.anzahl as Record<string, number>).projects).toBe(s.projects.length);
    expect(out.warteschlange).toMatchObject({ gesamt: 2, arten: { "mail.send": 1, "event.update": 1 }, mitFehler: 1, maxVersuche: 3, unklar: 1 });
    expect(out.microsoft365).toMatchObject({ mandant: "t-1", offen: 2, letzterAbgleich: "2026-11-20T12:00:00Z" });
    expect(out.update).toEqual({ current: "0.1.11", channel: "test" });
    expect(out.modus).toBe("real");
  });

  it("enthält keine Namen, Adressen, Betreffzeilen oder Ordnernamen", () => {
    expect(text).not.toContain("Florian");
    expect(text).not.toContain("@firma.example");
    expect(text).toContain("[mail]");
    for (const m of s.mails.slice(0, 20)) if (m.subject.length > 6) expect(text).not.toContain(m.subject);
    for (const p of s.projects) expect(text).not.toContain(p.name);
    for (const person of s.people) if (person.name.length > 4) expect(text).not.toContain(person.name);
    expect(text).not.toContain(s.company.name);
  });

  it("verträgt fehlenden Zustand (Fehlerseite)", () => {
    expect(diagnosticsSummary({ state: null, fault: "Ort: Wurzel" })).toMatchObject({ modus: "?", fehlerseite: "Ort: Wurzel" });
  });
});

it("Projektmail-Diagnose ordnet begrenzt gehashte Projekte, Mitgliedschaft, Quellen und saveMail zu", () => {
 const s=seed(); const d=diagnosticsSummary({state:s}) as any;
 expect(d.projektmails.limit).toBe(30);
 expect(d.projektmails.projects.length).toBeGreaterThan(0);
 expect(d.projektmails.projects.length).toBeLessThanOrEqual(30);
 expect(d.projektmails.projects[0]).toMatchObject({project:expect.stringMatching(/^#/),name:expect.stringMatching(/^#/),member:expect.any(Boolean),sharing:expect.any(Boolean),copies:expect.any(Object),sources:expect.any(Object),emlAutomation:expect.any(Array)});
 for(const p of s.projects) expect(JSON.stringify(d.projektmails)).not.toContain(p.name);
 for(const m of s.mailboxes) expect(JSON.stringify(d.projektmails)).not.toContain(m.address);
});
