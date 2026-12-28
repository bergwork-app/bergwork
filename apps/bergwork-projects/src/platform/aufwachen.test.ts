// #268 (Rückmeldung 27.11.2026, nachgestellt mit falscher Uhr, ohne Bürodaten): Nach dem Standby lief die Update-Prüfung von
// vor dem Schlaf weiter und scheiterte erst nach 2 Stunden, die nächste kam 10 min später – da schlief der Rechner schon
// wieder; die Aktivitäten meldeten die Schlafzeit als „ohne Fortschritt seit 16618 s“. Vertrag: beim Aufwachen bricht
// die Seite die laufende Prüfung ab (`update_abort`) und prüft gleich neu; eine gescheiterte stille Prüfung kommt nach
// einer Minute wieder; die Schlafzeit zählt nicht als Hängen.

import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as string[], mode: "ok" as "ok" | "hang" | "fail", abort: undefined as undefined | ((why?: string) => void) }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: (cmd: string) => {
    h.calls.push(cmd);
    if (cmd === "update_status") return Promise.resolve({ channel: "test", currentVersion: "0.1.44", supported: true });
    if (cmd === "update_abort") {
      h.abort?.();
      return Promise.resolve(null);
    }
    if (cmd === "update_check") {
      // Rust (update.rs) liefert Fehler als Text
      if (h.mode === "hang") return new Promise((_, reject) => (h.abort = (why = "aborted") => reject(why)));
      if (h.mode === "fail") return Promise.reject("error sending request for url (https://u.example/latest.json)");
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
vi.mock("./filesync", () => ({ settled: async () => undefined }));

async function fresh() {
  vi.resetModules();
  h.calls.length = 0;
  h.abort = undefined;
  await (await import("../i18n")).initLocale(["de-DE"]);
  const wake = await import("./wake");
  const update = await import("./update");
  const state = await import("./update-state");
  const activity = await import("./activity");
  const log = await import("./applog");
  // Prozess angehalten: die Wanduhr springt, die monotone Uhr steht
  wake.setWakeClock({ wall: () => Date.now(), mono: () => 0 });
  return { wake, update, state, activity, log };
}

const checks = () => h.calls.filter((c) => c === "update_check").length;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Update nach dem Aufwachen (#268)", () => {
  it("hängende Prüfung von vor dem Schlaf: abgebrochen und gleich neu geprüft, kein Fehler", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    const { update, state, log } = await fresh();
    h.mode = "hang";
    await update.startUpdates();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(checks()).toBe(1);
    expect(state.getUpdateState().phase).toBe("checking");
    // 2 Stunden angehalten, dann ein Takt
    h.mode = "ok";
    vi.setSystemTime(Date.now() + 7_200_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.calls).toContain("update_abort");
    expect(checks()).toBe(2);
    expect(state.getUpdateState().phase).toBe("current");
    expect(state.getUpdateState().error).toBeUndefined();
    const lines = log.recentLog();
    expect(lines.some((l) => /\[aufwachen\] aufgewacht nach 720\d s, 1 laufende Schritte neu angesetzt/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes("update fehlgeschlagen"))).toBe(false);
  });

  it("Rust bemerkt das Aufwachen selbst („woke …“): kein Fehler, gleich neu geprüft", async () => {
    vi.useFakeTimers();
    const { update, state } = await fresh();
    h.mode = "hang";
    const first = update.checkForUpdates({ quiet: true });
    await vi.advanceTimersByTimeAsync(0);
    h.mode = "ok";
    const abort = h.abort!;
    h.abort = undefined;
    // wie update.rs `Abort::Woke`
    abort("woke after 7200 s");
    await first;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(checks()).toBe(2);
    expect(state.getUpdateState().phase).toBe("current");
  });

  it("gescheiterte stille Prüfung: nach einer Minute noch einmal statt erst im 10-Minuten-Takt", async () => {
    vi.useFakeTimers();
    const { update, state } = await fresh();
    h.mode = "fail";
    await update.checkForUpdates({ quiet: true });
    expect(state.getUpdateState().phase).toBe("error");
    h.mode = "ok";
    await vi.advanceTimersByTimeAsync(update.RETRY_FAILED_MS);
    expect(checks()).toBe(2);
    expect(state.getUpdateState().phase).toBe("current");
  });
});

describe("Aktivitäten nach dem Aufwachen (#268)", () => {
  it("Schlafzeit zählt nicht als „ohne Fortschritt“; danach hängt es wieder ganz normal", async () => {
    vi.useFakeTimers();
    const { activity, log } = await fresh();
    activity.resetActivities();
    const job = activity.startActivity({ key: "sync", kind: "sync", logArea: "abgleich" });
    await vi.advanceTimersByTimeAsync(5_000);
    // 4,6 Stunden Standby
    vi.setSystemTime(Date.now() + 16_618_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(log.recentLog().some((l) => l.includes("sync ohne Fortschritt"))).toBe(false);
    expect(log.recentLog().some((l) => l.includes("[aufwachen] aufgewacht nach 1662"))).toBe(true);
    // hängt es nach dem Aufwachen wirklich, meldet der Wächter es wie immer (Standard 2 min)
    await vi.advanceTimersByTimeAsync(130_000);
    expect(log.recentLog().some((l) => /sync ohne Fortschritt seit 1[23]\d s/.test(l))).toBe(true);
    job.done();
  });
});
