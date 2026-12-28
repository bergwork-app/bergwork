// #412: Beginn mit berg:work gleich beim Start der Einrichtung, Zeitpunkt des ersten Abgleichs. Vorher setzte ihn nur
// der nächste Abgleich – beim allerersten gab es den Erststart noch nicht, ältere Mails zählten so lange als offen.
import { describe, expect, it } from "vitest";
import type { GraphSnapshot } from "../graph/pull";
import { applySnapshot, emptyState } from "../graph/map";
import { beginFirstRun, skipFirstRun } from "./firstrun";
import { settledWhy } from "./selectors";
import type { MailMessage, State } from "./types";

const AT = "2026-12-24T09:00:00.000Z";
const snap = (extra: Partial<GraphSnapshot> = {}): GraphSnapshot =>
  ({
    at: AT,
    me: { id: "aad-muster", displayName: "Max Muster", mail: "muster@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    ...extra,
  }) as unknown as GraphSnapshot;
/** eine Mail vom Vortag (vor dem ersten Abgleich) */
const alt = { id: "m-alt", conversationId: "c-alt", date: "2026-12-23T09:00:00.000Z" } as MailMessage;
const own = (s: State) => s.personalSetup?.[s.me];

describe("Beginn mit berg:work beim Start der Einrichtung (#412)", () => {
  it("neuer Nutzer nach dem ersten Abgleich: Beginn = erster Abgleich, ältere Mails zählen sofort nicht", () => {
    const s = emptyState();
    applySnapshot(s, snap());
    // erster Abgleich: der Erststart beginnt erst danach (features/onboarding/firstrun/Connect.tsx `afterSignIn`)
    expect(own(s)?.since).toBeUndefined();
    beginFirstRun(s, "owner", new Date("2026-12-24T09:05:00.000Z"));
    expect(own(s)?.since).toBe(AT);
    expect(settledWhy(s, alt, Date.parse("2026-12-24T10:00:00.000Z"))).toBe("beforeStart");
  });

  it("zweites Gerät mit vorhandenem Beginn: bleibt", () => {
    const s = emptyState();
    applySnapshot(s, snap());
    beginFirstRun(s, "owner");
    own(s)!.since = "2026-11-01T08:00:00.000Z";
    applySnapshot(s, snap({ at: "2026-12-24T11:00:00.000Z" } as Partial<GraphSnapshot>));
    expect(own(s)!.since).toBe("2026-11-01T08:00:00.000Z");
    const t = emptyState();
    applySnapshot(t, snap());
    t.personalSetup = { ...t.personalSetup, [t.me]: { ...(t.personalSetup?.[t.me] ?? {}), since: "2026-11-01T08:00:00.000Z" } } as State["personalSetup"];
    beginFirstRun(t, "owner");
    expect(own(t)!.since).toBe("2026-11-01T08:00:00.000Z");
  });

  it("persönlicher Stand nicht lesbar: nichts setzen", () => {
    const s = emptyState();
    applySnapshot(s, snap({ limited: ["personal"] } as Partial<GraphSnapshot>));
    beginFirstRun(s, "owner");
    expect(own(s)?.since).toBeUndefined();
  });

  it("„Später einrichten“: Beginn steht trotzdem", () => {
    const s = emptyState();
    applySnapshot(s, snap());
    beginFirstRun(s, "owner");
    skipFirstRun(s);
    expect(own(s)?.since).toBe(AT);
    applySnapshot(s, snap({ at: "2026-12-24T11:00:00.000Z" } as Partial<GraphSnapshot>));
    expect(own(s)?.since).toBe(AT);
  });

  it("Erststart ohne fertigen ersten Abgleich (nach 120 s): nichts, der nächste Abgleich setzt ihn", () => {
    // dieselbe Person wie nach dem Abgleich, aber noch ohne Abgleich
    const probe = emptyState();
    applySnapshot(probe, snap());
    const s = emptyState();
    s.me = probe.me;
    beginFirstRun(s, "owner");
    expect(own(s)?.since).toBeUndefined();
    applySnapshot(s, snap());
    expect(own(s)?.since).toBe(AT);
  });
});
