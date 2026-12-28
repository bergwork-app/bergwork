// Hintergrundarbeit des Abgleichs meldet sich an und ab (Rückmeldung 23.11.2026: dauert das Einlesen der Projekte
// länger, ist nicht zu sehen, dass die App arbeitet): Abgleich, Projekte einlesen mit
// n von m, Warteschlange. Auch bei gestörter Hauptablage, abgelaufener Anmeldung und Abmelden bleibt kein „läuft“ stehen.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { getActivities, onActivities, openErrors, resetActivities, type Activity } from "../platform/activity";
import { updateEvent } from "../domain/calendar";

afterAll(() => dumpRequests());
beforeEach(() => resetActivities());

/** alle Zustände, die eine Arbeit durchlief (Schlüssel → Zustände, letzter Fortschritt) */
function watch() {
  const seen = new Map<string, { states: Set<string>; last?: Activity }>();
  const off = onActivities(() => {
    for (const a of getActivities()) {
      const e = seen.get(a.key) ?? { states: new Set() };
      e.states.add(a.state);
      if (a.total) e.last = a;
      seen.set(a.key, e);
    }
  });
  return { seen, off };
}
const running = () => getActivities().filter((a) => a.state === "running");

describe("Abgleich als sichtbare Arbeit", () => {
  it("Abgleich und Projekte einlesen melden sich an, zählen die Ordner und melden sich ab", async () => {
    const w = watch();
    const h = await harness();
    w.off();
    // kurze Läufe verschwinden beim Ende aus der Liste (nie sichtbar gewesen): angemeldet war er, jetzt läuft nichts
    expect(w.seen.get("sync")?.states.has("running")).toBe(true);
    const projects = w.seen.get("projects:main");
    expect(projects?.states.has("running")).toBe(true);
    expect(projects?.last?.total).toBeGreaterThan(0);
    expect(projects?.last?.scope).toBeTruthy();
    expect(running()).toEqual([]);
    h.sync.stop();
  });

  it("Projekte einlesen ist erst fertig, wenn der gelesene Stand übernommen ist (davor Schritt „Übernehmen“)", async () => {
    const steps: string[] = [];
    let seen = false;
    let ended = false;
    const off = onActivities(() => {
      const a = getActivities().find((x) => x.key === "projects:main");
      if (a?.state === "running") {
        seen = true;
        if (a.step && steps.at(-1) !== a.step) steps.push(a.step);
      }
      // kurze Läufe verschwinden beim Ende aus der Liste, längere stehen auf „Fertig“
      if (seen && (!a || a.state === "done")) ended = true;
    });
    const h = await harness();
    off();
    // erst gelesen (Schritt „Übernehmen“), dann fertig – und zwar vor dem Ende des Abgleichs, nach dem Übernehmen
    expect(steps).toContain("Übernehmen");
    expect(ended).toBe(true);
    expect(h.store.getState().projects.length).toBeGreaterThan(0);
    expect(running()).toEqual([]);
    h.sync.stop();
  });

  it("Hauptablage gestört: Projekte einlesen schlägt sichtbar fehl (mit „Erneut versuchen“), der Abgleich läuft zu Ende", async () => {
    const h = await harness();
    resetActivities();
    h.mock.inject({ method: "POST", path: /\$batch/, status: 403, times: 200 });
    // auch die Änderungsabfrage gestört: sonst gälte die Hauptablage als unverändert und würde gar nicht gelesen
    h.mock.inject({ method: "GET", path: /\/root\/delta/, status: 403, times: 200 });
    await h.sync.syncNow();
    expect(running()).toEqual([]);
    const errors = openErrors(getActivities());
    expect(errors.map((a) => a.key)).toContain("projects:main");
    expect(errors.find((a) => a.key === "projects:main")).toMatchObject({ canRetry: true });
    h.sync.stop();
  });

  it("Anmeldung abgelaufen (Ausnahme im Abgleich): Fehler bleibt sichtbar, nichts läuft weiter", async () => {
    const h = await harness();
    resetActivities();
    h.mock.inject({ path: /^\/?me\b/, status: 401, times: 20 });
    await h.sync.syncNow();
    expect(running()).toEqual([]);
    expect(openErrors(getActivities()).map((a) => a.key)).toContain("sync");
    h.sync.stop();
  });

  it("Warteschlange: offene Änderungen sind eine Arbeit, nach dem Senden bzw. Abmelden fertig", async () => {
    const h = await harness();
    resetActivities();
    h.store.mutate("Test", (d) => void (d.projects[0]!.name = `${d.projects[0]!.name} 2`));
    await h.sync.flush();
    await Promise.resolve();
    expect(running().filter((a) => a.key === "queue")).toEqual([]);
    h.sync.stop();
    await Promise.resolve();
    expect(running()).toEqual([]);
  });
  it("Termin einem Projekt zugeordnet: „Zuordnungen werden übertragen“ meldet sich an und nach dem Senden ab", async () => {
    const h = await harness();
    resetActivities();
    const w = watch();
    const s = h.store.getState();
    const ev = s.events.find((e) => e.ownerId === s.me && e.graph && !e.seriesId && !e.projectId)!;
    const project = s.projects.find((p) => p.graph && !p.archived)!;
    // offline: die Zuordnung bleibt in der Warteschlange stehen (wartet sichtbar)
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });
    await h.change((d) => void updateEvent(d, ev.id, { projectId: project.id }));
    await Promise.resolve();
    expect(h.sync.queue.ops.some((o) => o.kind === "eventLink.set")).toBe(true);
    expect(running().find((a) => a.key === "links")).toMatchObject({ total: 1, done: 0 });
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
    await h.sync.flush();
    await Promise.resolve();
    w.off();
    expect(w.seen.get("links")?.states.has("running")).toBe(true);
    expect(running().filter((a) => a.key === "links")).toEqual([]);
    h.sync.stop();
    await Promise.resolve();
    expect(running()).toEqual([]);
  });
});
