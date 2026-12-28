// Vertragstest Teams bei Bedarf (#216, Rückmeldung 26.11.2026: auch Teams-Nachrichten brauchen lange). Microsoft
// erlaubt kein Abfragen im Takt (learn.microsoft.com/graph/api/resources/teams-api-overview#polling-requirements), ein
// delegiertes Delta gibt es nicht: der offene Chat bzw. Kanal wird beim Öffnen, beim Sichtbarwerden des Fensters und nach
// dem eigenen Senden gelesen – ungeöffnete Chats nie im Puls. 429/503 pausiert nur Teams; eigene wartende gewinnen.

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel, State } from "../domain/types";
import { sendChat } from "../domain/chat";
import { seed } from "../domain/seed";
import { onAppLog } from "../platform/applog";
import { resetThrottle, setThrottleClock } from "./throttle";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());
afterEach(() => {
  resetThrottle();
  setThrottleClock(Date.now);
});

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");
const personOf = (s: State, address: string) => s.people.find((p) => p.email.toLowerCase() === address.toLowerCase())!;

/** gemeinsamer Chat mit dieser Person (gleiche Graph-ID auf beiden Geräten; in den Beispieldaten ein Gruppenchat) */
function chatWith(s: State, address: string): ChatChannel {
  const id = personOf(s, address).id;
  return s.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.includes(id))!;
}
const sameChat = (h: Harness, ch: ChatChannel) => h.store.getState().channels.find((c) => c.graph?.id === ch.graph!.id)!;
const textIn = (h: Harness, ch: ChatChannel, text: string) => h.store.getState().chat.some((m) => m.channelId === sameChat(h, ch).id && m.text.includes(text));

async function say(h: Harness, ch: ChatChannel, body: string) {
  await h.change((d) => void sendChat(d, ch.id, body));
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
}

const teamsReads = (h: Harness) => h.mock.requests.filter((r) => /^\/(chats|teams)\/[^/]+(\/channels\/[^/]+)?\/messages/.test(r.path) && r.method === "GET");

describe("Teams bei Bedarf (#216)", () => {
  it("Kollege schreibt im Chat → beim Öffnen sofort da; Puls fragt ungeöffnete Chats nie ab", async () => {
    let clock = Date.now();
    const jana = await harness({ user: JANA, now: () => clock });
    const lukas = await harness({ mock: jana.mock, user: LUKAS, now: () => clock });
    const ch = chatWith(jana.store.getState(), LUKAS);
    // Puls im Takt: keine Chat- oder Kanalnachrichten
    jana.mock.clearRequests();
    for (let i = 0; i < 3; i += 1) await jana.sync.pulseNow!();
    expect(jana.mock.requests.filter((r) => /^\/(me\/)?chats|\/channels\//.test(r.path))).toEqual([]);
    await say(lukas, sameChat(lukas, ch), "Grenzstein gefunden");
    expect(textIn(jana, ch, "Grenzstein gefunden")).toBe(false);
    jana.mock.clearRequests();
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    expect(textIn(jana, ch, "Grenzstein gefunden")).toBe(true);
    expect(teamsReads(jana).map((r) => r.path.split("?")[0])).toEqual([`/chats/${ch.graph!.id}/messages`]);
    expect(jana.mock.requests.some((r) => r.path.startsWith("/me/chats"))).toBe(false);
    expect(jana.mock.violations).toEqual([]);
  });

  it("Fenster wird sichtbar → offener Chat gelesen; nach dem eigenen Senden ebenso; Minutenzeile zählt die Lesungen", async () => {
    let clock = Date.now();
    let visible = true;
    const shown = new Set<() => void | Promise<void>>();
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    const jana = await harness({ user: JANA, now: () => clock, visible: async () => visible, onShown: (l) => (shown.add(l), () => void shown.delete(l)) });
    const lukas = await harness({ mock: jana.mock, user: LUKAS, now: () => clock });
    const ch = chatWith(jana.store.getState(), LUKAS);
    await jana.sync.openConversation!(ch.id);
    visible = false;
    await say(lukas, sameChat(lukas, ch), "Bin gleich da");
    // verborgen: nichts gelesen
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    expect(textIn(jana, ch, "Bin gleich da")).toBe(false);
    visible = true;
    clock += 3_000;
    await Promise.all([...shown].map((l) => l()));
    expect(textIn(jana, ch, "Bin gleich da")).toBe(true);
    // eigene Nachricht senden: danach nachgelesen (Lukas' Antwort kam dazwischen)
    await say(lukas, sameChat(lukas, ch), "Antwort von Lukas");
    clock += 3_000;
    jana.mock.clearRequests();
    await say(jana, ch, "Danke");
    // Nachlesen nach dem Senden läuft im Hintergrund (sync.ts `readConversation(…, "send")`): auf den Zustand warten,
    // nicht auf die Uhr (#259: fest 50 ms war unter Last zu kurz)
    await vi.waitFor(() => expect(textIn(jana, ch, "Antwort von Lukas")).toBe(true), { timeout: 10_000, interval: 20 });
    clock += 61_000;
    await jana.sync.pulseNow!();
    off();
    expect(lines.some((l) => /Teams bei Bedarf: \d+ Lesungen/.test(l)), lines.filter((l) => l.includes("Puls")).join("\n")).toBe(true);
  });

  it("Kanal: Beitrag eines Kollegen beim Öffnen des Kanals da (Antworten mitgelesen)", async () => {
    let clock = Date.now();
    const jana = await harness({ user: JANA, now: () => clock });
    const lukas = await harness({ mock: jana.mock, user: LUKAS, now: () => clock });
    const ch = jana.store.getState().channels.find((c) => c.kind === "channel" && c.graph?.extra?.teamId && c.projectId === "p-sonnenhain")!;
    await say(lukas, sameChat(lukas, ch), "Absteckung morgen 7 Uhr");
    jana.mock.clearRequests();
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    expect(textIn(jana, ch, "Absteckung morgen 7 Uhr")).toBe(true);
    expect(teamsReads(jana).map((r) => r.path.split("?")[0])).toEqual([`/teams/${ch.graph!.extra!.teamId}/channels/${ch.graph!.id}/messages`]);
    expect(jana.mock.violations).toEqual([]);
  });

  it("429 bei Teams: nur Teams pausiert (Retry-After), Puls läuft weiter; höchstens eine Lesung je Chat und 2 s", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const jana = await harness({ user: JANA, now: () => clock });
    const ch = chatWith(jana.store.getState(), LUKAS);
    await jana.sync.pulseNow!();
    jana.mock.inject({ method: "GET", path: /^\/chats\/[^/]+\/messages/, status: 429, retryAfter: 60 });
    jana.mock.clearRequests();
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    expect(teamsReads(jana)).toHaveLength(1);
    // Puls (Posteingang, Kalender, Ablage) unberührt
    await jana.sync.pulseNow!();
    expect(jana.mock.requests.some((r) => r.path === "/$batch")).toBe(true);
    clock += 61_000;
    await jana.sync.openConversation!(ch.id);
    expect(teamsReads(jana)).toHaveLength(2);
    // gleich noch einmal: innerhalb von 2 s keine zweite Lesung
    await jana.sync.openConversation!(ch.id);
    expect(teamsReads(jana)).toHaveLength(2);
  });

  it("eigene wartende Änderung an einer Nachricht gewinnt gegen den gelesenen Stand", async () => {
    let clock = Date.now();
    const jana = await harness({ user: JANA, now: () => clock });
    const ch = chatWith(jana.store.getState(), LUKAS);
    await say(jana, ch, "Erste Fassung");
    const msg = jana.store.getState().chat.find((m) => m.channelId === ch.id && m.text === "Erste Fassung")!;
    jana.mock.inject({ method: "PATCH", path: /^\/chats\//, status: 503, times: 50 });
    await jana.change((d) => void (d.chat.find((m) => m.id === msg.id)!.text = "Korrigiert"));
    clock += 3_000;
    await jana.sync.openConversation!(ch.id);
    expect(jana.store.getState().chat.find((m) => m.id === msg.id)!.text).toBe("Korrigiert");
  });
});
