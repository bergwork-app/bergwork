// Verbindungsseite während des ersten Abgleichs (Rückmeldung 26.11.2026): sie muss sichtbar arbeiten – Bereich mit Anzahl,
// seit wann, und ohne Rückmeldung den Grund mit „Erneut versuchen“ (wie die Aktivitätsanzeige), nicht nur ein Balken.

import { describe, expect, it } from "vitest";
import type { Activity } from "../platform/activity";
import { fmtTime } from "../domain/dates";
import { connectingStatus } from "./SignIn";

const t0 = new Date(2026, 10, 26, 9, 41, 0).getTime();
const job = (over: Partial<Activity> = {}): Activity => ({ id: "sync-1", key: "sync", kind: "sync", state: "running", startedAt: t0, progressAt: t0, stallMs: 120_000, showAfter: 1500, logArea: "abgleich", canRetry: true, ...over });

describe("Verbindungsseite: erster Abgleich", () => {
  it("zeigt Bereich mit Anzahl und seit wann", () => {
    const s = connectingStatus({ step: "mail", count: 1234, at: t0 + 5_000 }, job({ progressAt: t0 + 5_000 }), t0 + 10_000);
    expect(s.line).toBe(`Mails … ${(1234).toLocaleString()} · Seit ${fmtTime(new Date(t0))}`);
    expect(s.hangs).toBeNull();
  });

  it("steht der Bereich länger: Sekunden dazu", () => {
    const s = connectingStatus({ step: "files", at: t0 }, job(), t0 + 45_000);
    expect(s.line).toBe(`Ablage … · 45 s · Seit ${fmtTime(new Date(t0))}`);
  });

  it("vor dem ersten Bereich: schon „seit wann“", () => {
    expect(connectingStatus({ step: null, at: 0 }, job(), t0 + 1_000).line).toBe(`Seit ${fmtTime(new Date(t0))}`);
  });

  it("ohne Rückmeldung (2 min): Meldung statt stillem Balken", () => {
    const s = connectingStatus({ step: "tasks", at: t0 }, job(), t0 + 3 * 60_000);
    expect(s.hangs).toMatch(/^Keine Rückmeldung seit 3 min/);
  });
});
