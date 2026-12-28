// Vertragstest Outlook-Ampel (Rückmeldung 26.11.2026: robuster gegenüber Microsoft 365): Exchange erlaubt je App
// und Postfach höchstens vier gleichzeitige Anfragen (learn.microsoft.com/graph/throttling-limits#outlook-service-limits),
// ein ungeordneter $batch belegt bis zu vier davon. Der Mock zählt gleichzeitige Outlook-Anfragen je Postfach (mit
// Antwortzeit, damit Anfragen wie im Netz überlappen) – über vollen Abgleich, Puls und Warteschlange nie mehr als vier.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { at } from "../domain/dates";
import { createMailboxGate, mailboxOf, outlookSlots } from "./mailbox-gate";
import { onAppLog } from "../platform/applog";
import { dumpRequests, harness } from "./testing";

afterAll(() => dumpRequests());

const ME = seed().people.find((p) => p.id === "u-alex")!.email;

describe("Outlook-Ampel", () => {
  it("ordnet Anfragen dem Postfach zu; $batch ungeordnet min(4, n), mit dependsOn-Kette 1", () => {
    expect(mailboxOf("/me/messages/x/attachments", ME)).toBe(`u:${ME.toLowerCase()}`);
    expect(mailboxOf(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(ME)}/calendarView?x=1`)).toBe(`u:${ME.toLowerCase()}`);
    expect(mailboxOf("/groups/g1/calendar/events")).toBe("g:g1");
    expect(mailboxOf("/me/drive/root/delta")).toBeUndefined();
    expect(mailboxOf("/me/planner/tasks")).toBeUndefined();
    expect(mailboxOf("/groups/g1/planner/plans")).toBeUndefined();
    const reqs = Array.from({ length: 7 }, (_, i) => ({ id: String(i), method: "GET", url: `/me/messages/m${i}/attachments` }));
    expect(outlookSlots({ method: "POST", path: "/$batch", body: { requests: [...reqs, { id: "d", method: "GET", url: "/drives/x/root/delta" }] } }, ME)).toEqual(new Map([[`u:${ME.toLowerCase()}`, 4]]));
    const chain = reqs.map((r, i) => (i ? { ...r, dependsOn: [String(i - 1)] } : r));
    expect(outlookSlots({ method: "POST", path: "/$batch", body: { requests: chain } }, ME)).toEqual(new Map([[`u:${ME.toLowerCase()}`, 1]]));
  });

  it("Ampel: höchstens vier je Postfach, anderes Postfach wartet nicht; Wartezeit in der Minutenzeile", async () => {
    let clock = 0;
    const gate = createMailboxGate(4, () => clock);
    const a = new Map([["u:a", 1]]);
    const held = await Promise.all([gate.enter(a), gate.enter(a), gate.enter(new Map([["u:a", 2]]))]);
    expect(gate.inUse("u:a")).toBe(4);
    let fifth = false;
    const p = gate.enter(a).then((r) => ((fifth = true), r));
    const other = await gate.enter(new Map([["u:b", 4]]));
    expect(gate.inUse("u:b")).toBe(4);
    await Promise.resolve();
    expect(fifth).toBe(false);
    clock = 250;
    held[0]!();
    const r5 = await p;
    expect(fifth).toBe(true);
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    clock = 61_000;
    await gate.enter(new Map([["u:c", 1]]));
    off();
    expect(lines.some((l) => /Outlook-Ampel .*1 Anfragen warteten.*längstens 250 ms/.test(l))).toBe(true);
    for (const r of [...held, r5, other]) r();
  });

  it("voller Abgleich, Puls und Warteschlange zusammen: nie mehr als vier gleichzeitige Anfragen je Postfach", async () => {
    const h = await harness({ user: ME, latencyMs: 4 });
    // viele Mails mit Anhang: der volle Abgleich liest Anhänge in mehreren $batch-Paketen (vorher bis zu drei gleichzeitig)
    for (let i = 0; i < 70; i += 1) h.mock.receive(ME, { subject: `Lieferung ${i}`, from: "lieferant@extern.example", attachments: [{ name: `beleg-${i}.pdf`, content: "%PDF" }] });
    h.mock.resetConcurrency();
    await h.sync.pulseNow!();
    const own = h.store.getState().events.find((e) => e.ownerId === h.store.getState().me && e.graph?.id && !e.recurrence && !e.seriesId && e.isOrganizer !== false)!;
    await Promise.all([
      h.pull(),
      h.sync.pulseNow!(),
      h.change((d) => void (d.events.find((e) => e.id === own.id)!.title = "Ampel-Test")),
      h.change((d) => void (d.events.find((e) => e.id === own.id)!.end = at(3, "18:00"))),
    ]);
    const peak = h.mock.concurrency()[`u:${ME.toLowerCase()}`] ?? 0;
    expect(peak, JSON.stringify(h.mock.concurrency())).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(h.store.getState().mails.filter((m) => m.subject.startsWith("Lieferung ")).length).toBe(70);
    expect(h.mock.violations).toEqual([]);
  });
});
