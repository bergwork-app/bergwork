// #338 (Windows-Abnahme 0.1.78, Schritt T): Der Mock gab im Puls einmal 429 mit Retry-After 300 auf das Delta des
// Posteingangs, als Teil eines `$batch`. Die App hielt nur diese Quelle des Pulses an; der volle Abgleich 9 s später las
// dasselbe Postfach normal weiter (413 Mail-Anfragen in den 300 s), Speichern ging sofort durch. Outlook drosselt je App
// und Postfach, vor Ablauf gezählte Anfragen verlängern die Sperre.
//
// Rotprobe: Teil-429 im Puls → in 300 s keine Hintergrund-Anfrage an dieses Postfach, das Firmenpostfach läuft weiter;
// eine Nutzeraktion auf dem gesperrten Postfach geht nicht raus, die Warteschlange holt sie nach.

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { setConversationDone } from "../domain/mail-actions";
import { resetThrottle, setThrottleClock, throttledFor } from "./throttle";
import { harness } from "./testing";
import { recentLog } from "../platform/applog";

afterEach(() => {
  resetThrottle();
  setThrottleClock(Date.now);
});

const ME = seed().people.find((p) => p.id === "u-alex")!.email;

describe("Drosselung je Postfach (#338)", () => {
  it("Batch-Teil-429 mit Retry-After 300 auf das Posteingangs-Delta im Puls: 300 s keine Hintergrund-Anfrage an dieses Postfach, das Firmenpostfach läuft weiter", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ user: ME, now: () => clock });
    const s0 = h.store.getState();
    const shared = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!.address.toLowerCase();
    const own = new RegExp(`^/(me|users/${ME.replace(/[.@]/g, "\\$&")})/(messages|mailFolders)`, "i");
    const sharedBox = new RegExp(`^/users/${shared.replace(/[.@]/g, "\\$&")}/(messages|mailFolders)`, "i");
    const sent = (from: number, re: RegExp) => h.mock.requests.slice(from).filter((r) => r.path !== "/$batch" && re.test(r.path));
    // erster Takt: Delta-Zeichen je Quelle
    await h.sync.pulseNow!();

    h.mock.inject({ method: "GET", path: /^\/me\/mailFolders\/inbox\/messages\/delta/, status: 429, retryAfter: 300 });
    let n = h.mock.requests.length;
    await h.sync.pulseNow!();
    expect(h.mock.requests.slice(n).some((r) => /\/mailFolders\/inbox\/messages\/delta/.test(r.path) && r.status === 429), "Mock drosselt den Teil").toBe(true);
    const lock = throttledFor("/me/messages");
    const sharedLock = throttledFor(`/users/${shared}/messages`);
    const logged = recentLog().some((l) => /\[drossel\] GET mail 429 \(eigenes Postfach\), Retry-After 300 s/.test(l));

    // die nächsten 300 s: Puls alle 3 s, voller Abgleich nach 9 s und jede Minute
    n = h.mock.requests.length;
    const sharedBefore = n;
    let shared0 = -1;
    for (let at = 3_000; at < 300_000; at += 3_000) {
      clock += 3_000;
      await h.sync.pulseNow!();
      if (at === 9_000 || at % 60_000 === 0) {
        await h.pull();
        if (shared0 < 0) shared0 = sent(sharedBefore, sharedBox).length;
      }
    }
    expect(sent(n, own).map((r) => `${r.method} ${r.path.split("?")[0]}`), "keine Anfrage an das gedrosselte Postfach").toEqual([]);
    expect(shared0, "Firmenpostfach im vollen Abgleich nach 9 s gelesen").toBeGreaterThan(0);
    expect(h.sync.areaPauses?.().find((p) => p.name === "mail")).toMatchObject({ status: 429 });
    expect(h.sync.areaPauses?.().find((p) => p.name === "sharedMailbox")).toBeUndefined();
    expect(lock, "Postfach gesperrt bis Retry-After").toBeGreaterThan(290_000);
    expect(sharedLock, "Firmenpostfach frei").toBe(0);
    expect(logged, "Protokoll nennt das Postfach").toBe(true);

    // nach Ablauf: Puls und Abgleich lesen das Postfach wieder
    clock += 2_000;
    n = h.mock.requests.length;
    await h.sync.pulseNow!();
    await h.pull();
    expect(sent(n, own).length, "nach der Sperre wieder gelesen").toBeGreaterThan(0);
    expect(h.mock.violations).toEqual([]);
  });

  it("Nutzeraktion auf dem gedrosselten Postfach: nicht gesendet, die Warteschlange holt sie nach Ablauf nach", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ user: ME, now: () => clock });
    await h.sync.pulseNow!();
    h.mock.inject({ method: "GET", path: /^\/me\/mailFolders\/inbox\/messages\/delta/, status: 429, retryAfter: 300 });
    await h.sync.pulseNow!();

    const s = h.store.getState();
    const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
    const mail = s.mails.find((m) => m.mailboxId === box && m.graph?.id && !m.isDraft)!;
    const n = h.mock.requests.length;
    clock += 10_000;
    await h.change((d) => setConversationDone(d, mail.conversationId, [box], true));
    expect(h.mock.requests.slice(n).filter((r) => r.method === "PATCH"), "Speichern geht während der Sperre nicht raus").toEqual([]);

    clock += 291_000;
    await h.sync.flush();
    await h.pull();
    expect(h.mock.mailbox(ME).messages.get(mail.graph!.id)!.flag.flagStatus, "nach Ablauf nachgeholt").toBe("complete");
  });
});
