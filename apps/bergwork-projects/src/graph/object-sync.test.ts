import { describe, expect, it } from "vitest";
import { objectSync, parkedOn } from "./object-sync";
import type { QueuedOp } from "./queue";

const op = (o: Partial<QueuedOp> & Pick<QueuedOp, "kind" | "ref">): QueuedOp => ({ key: `${o.kind}:${o.ref}`, id: `op-${o.kind}-${o.ref}`, createdAt: 0, attempts: 0, waits: 0, nextAt: 0, ...o }) as QueuedOp;
const s = { tasks: [{ id: "t1", projectId: "p1" }], buckets: [{ id: "b1", projectId: "p1" }] } as never;

describe("Übertragung am Objekt (aus der Warteschlange)", () => {
  it("nichts offen → null; offen → „wird übertragen“; geparkt → Grund", () => {
    expect(objectSync([], "contacts", "c1")).toBeNull();
    expect(objectSync([op({ kind: "contact.create", ref: "c1" })], "contacts", "c1")?.state).toBe("sending");
    expect(objectSync([op({ kind: "contact.create", ref: "c2" })], "contacts", "c1")).toBeNull();
    expect(objectSync([op({ kind: "contact.create", ref: "c1", paused: "offline" })], "contacts", "c1")?.state).toBe("offline");
    expect(objectSync([op({ kind: "event.create", ref: "e1", stillTrying: true, error: "503" })], "events", "e1")).toEqual({ state: "retrying", error: "503" });
    expect(objectSync([op({ kind: "mailLink.set", ref: "m1" })], "mails", "m1")?.state).toBe("sending");
    expect(objectSync([op({ kind: "channel.create", ref: "ch1", paused: "denied" })], "channels", "ch1")?.state).toBe("denied");
  });

  it("Aufgabe wartet auf den Plan, der Plan auf das Firmenteam: die Aufgabe nennt das Firmenteam", () => {
    const ops = [op({ kind: "project.plan", ref: "p1", paused: "team", error: "Wartet auf ein Firmenteam" }), op({ kind: "task.create", ref: "t1", waits: 3, error: "Plan wird noch angelegt" }), op({ kind: "bucket.create", ref: "b1", waits: 2 })];
    expect(objectSync(ops, "tasks", "t1", s)?.state).toBe("team");
    expect(objectSync(ops, "projects", "p1", s)?.state).toBe("team");
    expect(parkedOn(ops[1]!, ops, s)).toBe("team");
    expect(parkedOn(ops[2]!, ops, s)).toBe("team");
    // Kontakt im selben Projekt: wartet nie mit
    const withContact = [...ops, op({ kind: "contact.create", ref: "c1" })];
    expect(parkedOn(withContact[3]!, withContact, s)).toBeNull();
    expect(objectSync(withContact, "contacts", "c1", s)?.state).toBe("sending");
  });
});
