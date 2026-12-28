// Vertragstest #208: lokal gelöschter Zeitblock kommt nicht zurück, solange das Löschen nach Microsoft 365 noch wartet
// (Rückmeldung 26.11.: nach dem Löschen eines Termins und dem Ziehen eines anderen kommt der Fehler weiterhin)

import { afterAll, describe, expect, it } from "vitest";
import { addActivity, deleteActivity } from "../domain/time";
import { at } from "../domain/dates";
import { dumpRequests, harness, type Harness } from "./testing";
import { applyTimeDoc, timeToDoc } from "./docs";

afterAll(() => dumpRequests());

async function block(h: Harness, from: string, to: string) {
  let id = "";
  await h.change((d) => {
    expect(addActivity(d, "p-sonnenhain", undefined, new Date(at(-10, from)), new Date(at(-10, to))).ok).toBe(true);
    id = d.activities.at(-1)!.id;
  });
  return id;
}

describe("Zeitblock löschen, Übertragung wartet", () => {
  it("Zeitkalender-Termin noch da (DELETE scheitert) → Abruf holt den Block nicht zurück; Draufziehen ohne Überschneidung", async () => {
    const h = await harness();
    const id = await block(h, "20:00", "21:00");
    h.mock.inject({ method: "DELETE", path: /\/me\/events\//, status: 503, times: 50 });
    await h.change((d) => deleteActivity(d, id));
    expect(h.store.getState().activities.some((a) => a.id === id)).toBe(false);
    await h.pull();
    expect(h.store.getState().activities.some((a) => a.id === id)).toBe(false);
    let overlap: boolean | undefined;
    await h.change((d) => {
      const r = addActivity(d, "p-uferbogen", undefined, new Date(at(-10, "20:00")), new Date(at(-10, "21:00")));
      expect(r.ok).toBe(true);
      overlap = r.ok ? r.overlap : undefined;
    });
    expect(overlap).toBeFalsy();
  });

  it("zeiten.json noch mit dem Block, eigenes Schreiben wartet → nicht zurückgeholt; ohne Warten: neues Segment eines anderen Geräts kommt", async () => {
    const h = await harness();
    const id = await block(h, "18:00", "19:00");
    const doc = timeToDoc(h.store.getState())!;
    const s = structuredClone(h.store.getState());
    deleteActivity(s, id);
    expect(applyTimeDoc(s, doc, () => true, true).held).toBe(1);
    expect(s.activities.some((a) => a.id === id)).toBe(false);
    // Löschen des Zeitkalender-Termins wartet (Referenz = Segment-ID)
    expect(applyTimeDoc(s, doc, (x) => x !== id, false).held).toBe(1);
    expect(s.activities.some((a) => a.id === id)).toBe(false);
    expect(applyTimeDoc(s, doc, () => true, false).held).toBe(0);
    expect(s.activities.some((a) => a.id === id)).toBe(true);
  });
});
