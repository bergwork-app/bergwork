// #424 Fund 6: Erinnerung „Keine“ (Auswahl -1) wurde als -1 gespeichert und als „Erinnerung an, -1 Minuten“ nach Outlook
// geschickt; am Handy kam eine Erinnerung eine Minute nach Beginn. „Keine“ heißt leer, auch für alte gespeicherte -1.
import { describe, expect, it } from "vitest";
import type { CalendarEvent, State } from "../domain/types";
import { updateEventScoped } from "../domain/calendar";
import { plannedNotices } from "../features/tasks/mobileReminders";
import { dumpableKv } from "./bestand-fixture";
import { harness, type Harness } from "./testing";

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const E = "ev-erinnerung-424";
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const termin = (h: Harness) => h.store.getState().events.find((e) => e.id === E)!;
const dort = (h: Harness) => (h.mock.mailbox(h.sync.status().account!.email).events as unknown as Map<string, G>).get(termin(h).graph!.id)!;
const inEinerStunde = () => new Date(Date.now() + 3_600_000);

async function start() {
  const h = await harness({ kv: dumpableKv({}) });
  await h.change((d: State) => void d.events.push({ id: E, ownerId: d.me, title: "Abstimmung", start: inEinerStunde().toISOString(), end: new Date(inEinerStunde().getTime() + 3_600_000).toISOString(), attendeeIds: [], reminderMin: 15 } as CalendarEvent));
  await abarbeiten(h);
  expect(dort(h).isReminderOn).toBe(true);
  return h;
}

describe("Erinnerung „Keine“", () => {
  it("Auswahl „Keine“: gespeichert leer, Outlook bekommt Erinnerung aus", async () => {
    const h = await start();
    await h.change((d: State) => void updateEventScoped(d, E, { reminderMin: -1 }, "occurrence"));
    await abarbeiten(h);
    expect(termin(h).reminderMin).toBeUndefined();
    expect(dort(h).isReminderOn).toBe(false);
  });
  it("alter Stand mit -1: Outlook bekommt Erinnerung aus, das Handy meldet nichts", async () => {
    const h = await start();
    // wie ein älterer Stand: -1 direkt am Termin, ohne die Umrechnung in updateEvent
    await h.change((d: State) => void (d.events.find((e) => e.id === E)!.reminderMin = -1));
    expect(termin(h).reminderMin).toBe(-1);
    await abarbeiten(h);
    expect(dort(h).isReminderOn).toBe(false);
    const s = structuredClone(h.store.getState());
    s.personalSetup = { ...s.personalSetup, [s.me]: { ...s.personalSetup?.[s.me], notify: { events: true } } } as State["personalSetup"];
    s.signedIn = true;
    expect(plannedNotices(s, Date.now()).filter((n) => n.body.includes("Abstimmung"))).toEqual([]);
  });
});
