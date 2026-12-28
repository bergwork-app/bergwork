// #424 Fund 2 an Exchange: „Ganze Serie“ an einem späteren Vorkommen, Uhrzeit geändert. Outlook bekommt die neue Zeit am
// Stammtermin, der Serienbeginn (`range.startDate`) springt nicht, vergangene Vorkommen bleiben. Mit Gästen fragt die App
// vor dem Senden wie bisher; ohne Freigabe geht nichts still hinaus.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { CalendarEvent, State } from "../domain/types";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { updateEventScoped } from "../domain/calendar";
import { occurrenceId } from "../domain/recurrence";
import { dumpableKv } from "./bestand-fixture";
import { harness, type Harness } from "./testing";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => void (tzBefore === undefined ? delete env.TZ : (env.TZ = tzBefore)));
afterEach(() => vergissAussenFreigaben());

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const S = "ev-serie-424";
const GAST = "gast.serie@extern.example";
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const serie = (h: Harness) => h.store.getState().events.find((e) => e.id === S)!;
const dort = (h: Harness) => (h.mock.mailbox(h.sync.status().account!.email).events as unknown as Map<string, G>).get(serie(h).graph!.id)!;

async function start(gaeste: boolean) {
  const asked: { an: { email: string; art: string }[] }[] = [];
  const h = await harness({ kv: dumpableKv({}), aussen: "send", asked });
  await h.change((d: State) => {
    aussenFreigeben(S);
    d.events.push({ id: S, ownerId: d.me, title: "Jour fixe", start: at(2026, 11, 2, 9).toISOString(), end: at(2026, 11, 2, 10).toISOString(), attendeeIds: [], recurrence: { freq: "weekly", interval: 1 }, ...(gaeste ? { external: [{ name: "Gast Serie", email: GAST }] } : {}) } as CalendarEvent);
  });
  await abarbeiten(h);
  expect(serie(h).graph?.id).toBeTruthy();
  h.mock.clearPost();
  asked.length = 0;
  return { h, asked };
}
const neueZeit = (h: Harness, frei: boolean) => h.change((d: State) => {
  if (frei) aussenFreigeben(S);
  updateEventScoped(d, occurrenceId(S, "2026-12-28"), { start: at(2026, 12, 28, 11, 30).toISOString(), end: at(2026, 12, 28, 13).toISOString() }, "series");
});

describe("ganze Serie: neue Uhrzeit an Exchange", () => {
  it("ohne Gäste: Stammtermin auf 11:30 ab dem ersten Tag, Serienbeginn bleibt", async () => {
    const { h } = await start(false);
    await neueZeit(h, true);
    await abarbeiten(h);
    const g = dort(h);
    expect(Date.parse(`${g.start.dateTime}Z`)).toBe(at(2026, 11, 2, 11, 30).getTime());
    expect(Date.parse(`${g.end.dateTime}Z`)).toBe(at(2026, 11, 2, 13).getTime());
    expect(g.recurrence.range.startDate).toBe("2026-11-02");
    expect(serie(h).graph?.conflict ?? null).toBeNull();
    expect(h.sync.queue.size).toBe(0);
  });

  it("mit Gästen und Freigabe: genau eine Aktualisierung, Serienbeginn bleibt", async () => {
    const { h, asked } = await start(true);
    await neueZeit(h, true);
    await abarbeiten(h);
    expect(dort(h).recurrence.range.startDate).toBe("2026-11-02");
    expect(asked).toEqual([]);
    expect(h.mock.post().filter((p) => p.an.toLowerCase() === GAST).map((p) => p.art)).toEqual(["update"]);
  });

  it("mit Gästen ohne Freigabe: Rückfrage vor dem Senden, nichts still", async () => {
    const { h, asked } = await start(true);
    await neueZeit(h, false);
    await abarbeiten(h);
    expect(asked.flatMap((a) => a.an.map((x) => `${x.art} ${x.email.toLowerCase()}`))).toEqual([`update ${GAST}`]);
  });
});
