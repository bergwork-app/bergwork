// Protokoll 30.11.2026 (#280): „projectsDrive/contacts: nach 600 s abgebrochen (hängt)“ fiel jedes Mal auf das Aufwachen
// des Rechners (Fehler nach 20 min bzw. 8 h, alles in derselben Sekunde). Schlaf zählt nicht zur Zeitgrenze eines Bereichs.

import { afterEach, describe, expect, it, vi } from "vitest";
import { deadline } from "./pull";
import { onWake, resetWake, setWakeClock } from "../platform/wake";

let off: (() => void) | undefined;
afterEach(() => {
  off?.();
  resetWake();
  setWakeClock(null);
  vi.useRealTimers();
});

/** Uhr wie im Betrieb (Takt alle 5 s läuft mit); `sleep(ms)`: Wanduhr springt, als hätte der Rechner geschlafen */
function clock() {
  vi.useFakeTimers();
  let jump = 0;
  setWakeClock({ wall: () => Date.now() + jump, mono: () => Date.now() });
  off = onWake(() => undefined);
  return (ms: number) => void (jump += ms);
}

describe("Zeitgrenze eines Abgleich-Bereichs", () => {
  it("hängt wirklich → Abbruch nach der Zeitgrenze", async () => {
    clock();
    let settled: string | undefined;
    void deadline(new Promise<never>(() => undefined), 600_000, "bereich").catch((e: Error) => (settled = e.message));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(settled).toMatch(/nach 600 s abgebrochen/);
  });

  it("Rechner schlief: Uhr feuert beim Aufwachen → volle Zeit noch einmal, Ergebnis kommt an", async () => {
    const sleep = clock();
    let done!: (v: string) => void;
    let settled: string | undefined;
    void deadline(new Promise<string>((r) => (done = r)), 600_000, "bereich").then(
      (v) => (settled = v),
      (e: Error) => (settled = e.message),
    );
    await vi.advanceTimersByTimeAsync(300_000);
    sleep(8 * 3_600_000);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(settled).toBeUndefined();
    done("ok");
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe("ok");
  });

  it("nach dem Aufwachen weiter hängend → Abbruch nach der zweiten Zeitgrenze", async () => {
    const sleep = clock();
    let settled: string | undefined;
    void deadline(new Promise<never>(() => undefined), 600_000, "bereich").catch((e: Error) => (settled = e.message));
    await vi.advanceTimersByTimeAsync(100_000);
    sleep(3_600_000);
    await vi.advanceTimersByTimeAsync(500_000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(settled).toMatch(/abgebrochen/);
  });
});
