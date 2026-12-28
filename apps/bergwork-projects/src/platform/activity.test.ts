// Hintergrundarbeit immer sichtbar (Rückmeldung 23.11.2026: immer zeigen, was im Hintergrund läuft): jede Arbeit meldet sich an und ab – auch bei Fehler, Abbruch und Ausnahme –, kurze Läufe
// blinken nicht auf, Hängen und Fehler bleiben sichtbar, offene Arbeiten überstehen einen Neustart im Protokoll.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActivities, interruptedLastTime, openErrors, resetActivities, retryActivity, runActivity, startActivity, stalled, touchActivity, visibleActivities } from "./activity";
import { appLog, recentLog } from "./applog";

beforeEach(() => resetActivities());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const running = () => getActivities().filter((a) => a.state === "running");

describe("Aktivitäten-Register", () => {
  it("kurzer Lauf blinkt nicht auf und bleibt nicht in der Liste", () => {
    const h = startActivity({ key: "projects:main", kind: "projects" });
    expect(visibleActivities(getActivities())).toEqual([]);
    h.done();
    expect(getActivities()).toEqual([]);
  });

  it("langer Lauf erscheint nach 1,5 s mit Fortschritt n von m und bleibt nach dem Ende als „fertig“", async () => {
    vi.useFakeTimers();
    const h = startActivity({ key: "projects:main", kind: "projects", scope: "Projekte" });
    h.progress(120, 340);
    await vi.advanceTimersByTimeAsync(1600);
    const [a] = visibleActivities(getActivities());
    expect(a).toMatchObject({ kind: "projects", done: 120, total: 340, scope: "Projekte", state: "running", shown: true });
    h.done();
    expect(getActivities()[0]).toMatchObject({ state: "done", done: 340 });
    expect(running()).toEqual([]);
    expect(recentLog().at(-1)).toMatch(/\[aktivitaet\] projects:main fertig in \d+ ms \(340\)/);
  });

  it("Ausnahme: runActivity meldet ab, Fehler bleibt offen, bis ein späterer Lauf gelingt", async () => {
    await expect(runActivity({ key: "projects:main", kind: "projects", retry: () => undefined }, async () => {
      throw new Error("Netzlaufwerk nicht erreichbar");
    })).rejects.toThrow();
    expect(running()).toEqual([]);
    expect(openErrors(getActivities())).toMatchObject([{ key: "projects:main", error: "Netzlaufwerk nicht erreichbar", canRetry: true }]);
    expect(visibleActivities(getActivities())).toHaveLength(1);
    expect(recentLog().at(-1)).toMatch(/projects:main fehlgeschlagen .*Netzlaufwerk nicht erreichbar/);
    await runActivity({ key: "projects:main", kind: "projects" }, async () => 1);
    expect(openErrors(getActivities())).toEqual([]);
  });

  it("Erneut versuchen ruft die Arbeit wieder auf und nimmt den Fehler aus der Liste", async () => {
    const retry = vi.fn();
    const h = startActivity({ key: "sync", kind: "sync", retry });
    h.fail("HTTP 503");
    retryActivity(getActivities()[0]!.id);
    expect(retry).toHaveBeenCalledOnce();
    expect(getActivities()).toEqual([]);
  });

  it("Abbruch und doppeltes Abmelden: kein ewiges „läuft“, kein zweiter Eintrag", () => {
    const a = startActivity({ key: "queue", kind: "queue" });
    const b = startActivity({ key: "queue", kind: "queue" });
    expect(a.id).toBe(b.id);
    expect(getActivities()).toHaveLength(1);
    a.cancelled();
    a.done();
    b.fail("egal");
    expect(running()).toEqual([]);
    expect(recentLog().at(-1)).toMatch(/queue abgebrochen/);
  });

  it("hängt: ohne Fortschritt über die Frist sichtbar, mit Grund aus dem Protokoll; Warten ist kein Hängen", async () => {
    vi.useFakeTimers();
    const h = startActivity({ key: "projects:main", kind: "projects", stallMs: 60_000, logArea: "hauptablage" });
    appLog("warn", "hauptablage", "lokale Hauptablage nicht lesbar: Zeitüberschreitung");
    await vi.advanceTimersByTimeAsync(30_000);
    touchActivity("projects:main");
    await vi.advanceTimersByTimeAsync(40_000);
    expect(stalled(getActivities()[0]!, Date.now())).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stalled(getActivities()[0]!, Date.now())).toBe(true);
    expect(recentLog().some((l) => /projects:main ohne Fortschritt seit \d+ s – zuletzt: lokale Hauptablage nicht lesbar: Zeitüberschreitung/.test(l))).toBe(true);
    h.wait("wartet auf Verbindung");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stalled(getActivities()[0]!, Date.now())).toBe(false);
    h.done();
  });

  it("nach Neustart: was beim Beenden noch lief, steht einmal bereit (der Abgleich nicht, der startet ohnehin)", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    startActivity({ key: "sync", kind: "sync" });
    const q = startActivity({ key: "queue", kind: "queue" });
    resetActivities();
    expect(interruptedLastTime()).toMatchObject([{ key: "queue", kind: "queue" }]);
    expect(interruptedLastTime()).toEqual([]);
    q.done();
  });
});

describe("derselbe Lauf erneut", () => {
  it("ein neuer Abgleich ersetzt den beendeten, ein Fehler bleibt stehen", () => {
    const a = startActivity({ key: "sync", kind: "sync", showAfter: 0 });
    a.done();
    const b = startActivity({ key: "sync", kind: "sync", showAfter: 0 });
    expect(getActivities().filter((x) => x.key === "sync").map((x) => x.state)).toEqual(["running"]);
    b.fail(new Error("offline"));
    startActivity({ key: "sync", kind: "sync", showAfter: 0 });
    expect(getActivities().filter((x) => x.key === "sync").map((x) => x.state)).toEqual(["running", "error"]);
  });
});
