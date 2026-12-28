// Vertragstest Klingel (#216, Rückmeldung 26.11.2026: im Team kann eine Benachrichtigung auch den Abgleich auslösen) und Teams im vollen Abgleich nur alle 5 min (vorerst lieber seltener).
// A schreibt aus berg:work → Klingel-Datei in der Hauptablage (nur Format und Zeit) → B's Puls sieht seine Datei im
// Delta, liest einmal die Chatvorschau und genau den geänderten Chat. Nur die eigene Klingel ist Anlass.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ChatChannel, State } from "../domain/types";
import { sendChat } from "../domain/chat";
import { seed } from "../domain/seed";
import { onAppLog } from "../platform/applog";
import { resetThrottle, setThrottleClock } from "./throttle";
import { channelBellName, senderBellName } from "./klingel";
import { dumpRequests, harness, type Harness } from "./testing";
import { unb64, type MockDriveItem } from "./mock/store";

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
const chatWith = (s: State, address: string): ChatChannel => s.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.includes(personOf(s, address).id))!;
const same = (h: Harness, ch: ChatChannel) => h.store.getState().channels.find((c) => c.graph?.id === ch.graph!.id)!;
const textIn = (h: Harness, ch: ChatChannel, text: string) => h.store.getState().chat.some((m) => m.channelId === same(h, ch).id && m.text.includes(text));
const aad = (h: Harness) => h.sync.status().account!.userId!;

async function say(h: Harness, ch: ChatChannel, body: string) {
  await h.change((d) => void sendChat(d, same(h, ch).id, body));
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
  // Klingeln läuft nach dem Senden im Hintergrund
  await new Promise((r) => setTimeout(r, 30));
}

/** Klingel-Dateien im Mock (Name → Inhalt) */
function bells(h: Harness): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of h.mock.tenant.drives.values()) for (const item of d.items.values()) if (d.items.get(item.parentId ?? "")?.name === "klingel" && item.content) out.set(item.name, unb64(item.content));
  return out;
}

async function pair() {
  let clock = Date.now();
  setThrottleClock(() => clock);
  const jana = await harness({ user: JANA, now: () => clock });
  const lukas = await harness({ mock: jana.mock, user: LUKAS, now: () => clock });
  // beide einmal voll abgeglichen (Hauptablage bekannt), Puls hat sein Delta-Zeichen
  await jana.pull();
  await lukas.pull();
  await jana.sync.pulseNow!();
  await lukas.sync.pulseNow!();
  clock += 1_000;
  return { jana, lukas, tick: (ms: number) => (clock += ms) };
}

describe("Klingel (#216)", () => {
  it("A schreibt im Chat → B liest nach einem Takt die Chatvorschau und genau diesen Chat; Datei nennt keinen Empfänger", async () => {
    const { jana, lukas, tick } = await pair();
    const ch = chatWith(jana.store.getState(), LUKAS);
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    await say(jana, ch, "Plan ist hochgeladen");
    const files = bells(jana);
    // genau eine Datei, die des Absenders; Inhalt nur Format und Zeit (kein Empfänger, keine Chat-ID, kein Text)
    expect([...files.keys()]).toEqual([senderBellName(aad(jana))]);
    const content = files.get(senderBellName(aad(jana)))!;
    expect(Object.keys(JSON.parse(content)).sort()).toEqual(["at", "format"]);
    expect(content).not.toContain(ch.graph!.id);
    expect(content).not.toContain(aad(lukas));
    expect(content).not.toContain("Plan ist hochgeladen");
    expect(textIn(lukas, ch, "Plan ist hochgeladen")).toBe(false);
    lukas.mock.clearRequests();
    tick(3_000);
    await lukas.sync.pulseNow!();
    expect(textIn(lukas, ch, "Plan ist hochgeladen")).toBe(true);
    // Abruf mit Anlass: einmal die Chatvorschau, dann genau dieser Chat – kein voller Abgleich, keine Klingel-Datei gelesen
    const teams = lukas.mock.requests.filter((r) => r.method === "GET" && (/^\/me\/chats/.test(r.path) || /^\/chats\/[^/]+\/messages/.test(r.path)));
    expect(teams.map((r) => r.path.split("?")[0])).toEqual(["/me/chats", `/chats/${ch.graph!.id}/messages`]);
    expect(lukas.mock.requests.filter((r) => r.path.includes("/klingel/"))).toEqual([]);
    expect(lukas.mock.requests.some((r) => r.path.startsWith("/me/mailFolders?"))).toBe(false);
    tick(61_000);
    await lukas.sync.pulseNow!();
    await jana.sync.pulseNow!();
    off();
    expect(lines.some((l) => /Klingel: [1-9]\d* gesendet, 0 empfangen/.test(l)), lines.filter((l) => l.includes("Klingel")).join("\n")).toBe(true);
    expect(lines.some((l) => /Klingel: 0 gesendet, 1 empfangen/.test(l)), lines.filter((l) => l.includes("Klingel")).join("\n")).toBe(true);
    expect(jana.mock.violations).toEqual([]);
  });

  it("Unbeteiligte lesen nur die Chatvorschau (kein Chat), eigene Klingel ist kein Anlass; eine Datei je Absender, überschrieben", async () => {
    const { jana, lukas, tick } = await pair();
    const s = jana.store.getState();
    const others = s.channels.find((c) => c.kind === "chat" && c.graph && !c.memberIds.includes(personOf(s, LUKAS).id))!;
    await say(jana, others, "nicht für Lukas");
    lukas.mock.clearRequests();
    tick(3_000);
    await lukas.sync.pulseNow!();
    expect(lukas.mock.requests.filter((r) => r.method === "GET" && r.path.startsWith("/me/chats"))).toHaveLength(1);
    expect(lukas.mock.requests.some((r) => /^\/chats\//.test(r.path))).toBe(false);
    // Jana selbst: ihre eigene Klingel ist kein Anlass
    jana.mock.clearRequests();
    tick(3_000);
    await jana.sync.pulseNow!();
    expect(jana.mock.requests.some((r) => r.path.startsWith("/me/chats"))).toBe(false);
    // zweimal klingeln: weiter genau eine Datei
    const ch = chatWith(s, LUKAS);
    await say(jana, ch, "eins");
    tick(5_000);
    await say(jana, ch, "zwei");
    expect([...bells(jana).keys()]).toEqual([senderBellName(aad(jana))]);
  });

  it("Kanal: Klingel je Kanal (ohne Absender), Teammitglied liest genau diesen Kanal nach", async () => {
    const { jana, lukas, tick } = await pair();
    const ch = jana.store.getState().channels.find((c) => c.kind === "channel" && c.graph?.extra?.teamId && c.projectId === "p-sonnenhain")!;
    await say(lukas, ch, "Absteckung morgen 7 Uhr");
    const file = bells(lukas).get(channelBellName(ch.graph!.id));
    expect(Object.keys(JSON.parse(file!)).sort()).toEqual(["at", "format"]);
    jana.mock.clearRequests();
    tick(3_000);
    await jana.sync.pulseNow!();
    expect(textIn(jana, ch, "Absteckung morgen 7 Uhr")).toBe(true);
    expect(jana.mock.requests.filter((r) => r.method === "GET" && /\/channels\/[^/]+\/messages/.test(r.path)).map((r) => r.path.split("?")[0])).toEqual([`/teams/${ch.graph!.extra!.teamId}/channels/${ch.graph!.id}/messages`]);
  });

  it("privater Kanal: keine Kanal-Datei (verriete die Kanal-Aktivität), nur die Absender-Datei; offener Kanal wird nachgelesen", async () => {
    const { jana, lukas, tick } = await pair();
    const team = jana.mock.tenant.team!;
    const ch0 = jana.store.getState().channels.find((c) => c.kind === "channel" && c.graph?.extra?.teamId && c.projectId === "p-sonnenhain")!;
    team.channels.get(ch0.graph!.id)!.membershipType = "private";
    // beide lesen die Kanalliste neu (Mitgliedschaft „privat“ am Kanal)
    await jana.pull();
    await lukas.pull();
    await jana.sync.pulseNow!();
    tick(1_000);
    const ch = jana.store.getState().channels.find((c) => c.id === ch0.id)!;
    expect(ch.graph?.extra?.membership).toBe("private");
    await jana.sync.openConversation!(ch.id);
    tick(3_000);
    await say(lukas, ch, "nur für den privaten Kanal");
    const names = [...bells(lukas).keys()];
    expect(names).toEqual([senderBellName(aad(lukas))]);
    expect(names.some((n) => n.startsWith("kanal-"))).toBe(false);
    tick(3_000);
    await jana.sync.pulseNow!();
    expect(textIn(jana, ch, "nur für den privaten Kanal")).toBe(true);
  });
});

describe("Teams im vollen Abgleich nur alle 5 min (#216)", () => {
  it("Chats und Nachrichten beim Start, dann erst nach 5 min wieder; Protokoll nennt den letzten vollen Stand", async () => {
    let clock = Date.now();
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    const h = await harness({ user: JANA, now: () => clock, teamsFullMs: 5 * 60_000 });
    h.mock.clearRequests();
    clock += 60_000;
    await h.pull();
    expect(h.mock.requests.some((r) => r.path.startsWith("/me/chats") || /\/channels\/[^/]+\/messages/.test(r.path))).toBe(false);
    // Kanalliste (Projektkanäle) bleibt in jedem Abgleich
    expect(h.mock.requests.some((r) => /^\/teams\/[^/]+\/channels(\?|$)/.test(r.path))).toBe(true);
    expect(lines.some((l) => /Teams-Nachrichten diesmal nicht gelesen, zuletzt voll vor 60 s/.test(l))).toBe(true);
    clock += 4 * 60_000 + 1_000;
    h.mock.clearRequests();
    await h.pull();
    expect(h.mock.requests.some((r) => r.path.startsWith("/me/chats"))).toBe(true);
    off();
    expect(lines.filter((l) => l.includes("Teams voll gelesen")).length).toBeGreaterThanOrEqual(2);
  });
});
