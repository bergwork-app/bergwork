// Nach der Anmeldung: die Hülle erscheint erst, wenn feststeht, ob die Einrichtung kommt. Büro-Tag 24./25.11.2026
// (BT01/BT03/BT04/BT05/BT06 rot): nach dem ersten Abgleich stand kurz die App da, erst danach öffnete `afterSignIn` (Runde
// alle 150 ms) die Einrichtung darüber – ein Kollege sah die App, dann sprang „Du trittst … bei“ auf.

import { afterEach, describe, expect, it } from "vitest";
import { emptyState } from "../../../graph/map";
import { getState, mutate, startReal, subscribe } from "../../../store/store";
import { getUI } from "../../../store/ui";
import { shellReady } from "../../../domain/selectors";
import { beginFirstRun, finishFirstRun, firstRunOf, needsFirstRun } from "../../../domain/firstrun";
import { afterSignIn } from "./Connect";

const ME = "u-kollege";

/** Erster Abgleich fertig: Person da, Einrichtungsdatei der Firma gelesen */
function firstSync(withSetup: boolean) {
  mutate("Abgleich", (d) => {
    d.me = ME;
    d.people.push({ id: ME, name: "Kai Kollege", email: "kai@firma.example", title: "" } as (typeof d.people)[number]);
    d.graph = { ...d.graph!, lastSync: new Date().toISOString(), ...(withSetup ? { docs: { setup: { id: "einrichtung-json" } } } : {}) };
  }, { undoable: false });
}

/** Beobachtet jeden Zustandswechsel: zeigte die App (App.tsx) dabei je die Hülle ohne entschiedene Einrichtung? */
function watchShell() {
  const seen: string[] = [];
  const off = subscribe(() => {
    const s = getState();
    if (shellReady(s) && !getUI().firstRunPending && !firstRunOf(s)) seen.push("Hülle ohne Einrichtung");
  });
  return { seen, off };
}

afterEach(() => startReal(emptyState()));

describe("Anmeldung → Einrichtung (afterSignIn)", () => {
  it("Kollege: Verbindungsseite bleibt bis zur Entscheidung, dann sofort „Beitreten“ – nie kurz die App", async () => {
    const start = emptyState();
    start.signedIn = true;
    start.graph = { account: { name: "Kai Kollege", email: "kai@firma.example", tenantId: "t" }, pending: 0 };
    startReal(start);
    const watch = watchShell();
    const done = afterSignIn("auto");
    expect(getUI().firstRunPending).toBe(true);
    firstSync(true);
    // Zustand ist bereit, die Einrichtung noch nicht begonnen: die Sperre hält die Verbindungsseite
    expect(shellReady(getState())).toBe(true);
    expect(getUI().firstRunPending).toBe(true);
    await done;
    watch.off();
    expect(watch.seen).toEqual([]);
    expect(getUI().firstRunPending).toBe(false);
    expect(firstRunOf(getState())?.path).toBe("member");
    expect(needsFirstRun(getState())).toBe(true);
  });

  it("entscheidet beim Zustandswechsel, nicht erst in der nächsten Runde", async () => {
    const start = emptyState();
    start.signedIn = true;
    start.graph = { account: { name: "Kai Kollege", email: "kai@firma.example", tenantId: "t" }, pending: 0 };
    startReal(start);
    const done = afterSignIn("auto");
    firstSync(false);
    const t0 = Date.now();
    await done;
    expect(Date.now() - t0).toBeLessThan(100);
    expect(firstRunOf(getState())?.path).toBe("owner");
    expect(getUI().firstRunPending).toBe(false);
  });

  it("erneute Anmeldung mit gespeichertem, abgeglichenem Stand: sofort in die App, ohne Warten und ohne Einrichtung", async () => {
    const start = emptyState();
    start.signedIn = true;
    start.graph = { account: { name: "Kai Kollege", email: "kai@firma.example", tenantId: "t" }, pending: 0 };
    startReal(start);
    firstSync(true);
    mutate("früher eingerichtet", (d) => {
      beginFirstRun(d, "member");
      finishFirstRun(d);
    }, { undoable: false });
    const watch = watchShell();
    const done = afterSignIn("auto");
    // im selben Aufruf entschieden: keine Sperre, kein Warten auf einen Abgleich
    expect(getUI().firstRunPending).toBe(false);
    expect(firstRunOf(getState())?.doneAt).toBeTruthy();
    expect(needsFirstRun(getState())).toBe(false);
    await done;
    watch.off();
    expect(watch.seen).toEqual([]);
    expect(needsFirstRun(getState())).toBe(false);
  });
});
