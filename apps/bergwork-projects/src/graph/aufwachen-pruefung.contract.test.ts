// Nutzerfrage der Wache (28.11.2026, 0.1.55): Eine Mail steht bei „Wird geprüft …“ (Senden ohne klare Antwort), der
// Laptop wird zugeklappt, während die Suche nach der gesendeten Kopie unterwegs ist, und Stunden später wieder
// aufgeklappt. Vertrag: Beim Aufwachen geht die Suche neu raus (#268), und die Prüfung entscheidet mit der Uhr nach der
// Suche – sofort „Gesendet“ (Kopie da) bzw. „Nicht sicher, ob gesendet“ (keine Kopie, Fenster vorbei). Nie ein zweiter
// Versand, nie weiter „Wird geprüft …“. Bis 92b61e5fd entschied sie mit der Uhr vom Anfang der Suche: noch ein Takt
// (bis 30 s) „Wird geprüft …“ obendrauf; in mail-unklar.spec.ts:132 fielen die Uhrsprünge genau in die Suche.

import { afterEach, describe, expect, it } from "vitest";
import type { DraftInput } from "../domain/mail-actions";
import type { State } from "../domain/types";
import { sendMail } from "../domain/mail-actions";
import { antwortEntwurf, eigeneAdressen } from "../features/mail/verlauf/logic";
import { recentLog } from "../platform/applog";
import { noteAlive, resetWake, setWakeClock } from "../platform/wake";
import { harness } from "./testing";

afterEach(() => resetWake());

const KUNDE = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;

const arrived = (h: H, subject: string) => [...(h.mock.mailbox(KUNDE)?.messages.values() ?? [])].filter((m) => m.subject === subject && !m.isDraft);
const sendCalls = (h: H) => h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path));
const mail = (h: H, id: string) => h.store.getState().mails.find((m) => m.id === id)!;

/** Netz: ist es scharf, bleibt die nächste Suche nach der gesendeten Kopie hängen (tote Verbindung), bis abgebrochen */
function net() {
  const st = { armed: false, hung: 0 };
  const wrapFetch = (f: typeof fetch): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (st.armed && (init?.method ?? "GET") === "GET" && /\/messages\?\$filter=/.test(url)) {
        st.armed = false;
        st.hung += 1;
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      }
      return f(input, init);
    }) as typeof fetch;
  return { st, wrapFetch };
}

async function setup(copyAfterMs: number) {
  const uhr = { t: Date.now() };
  const n = net();
  const h = await harness({ now: () => uhr.t, wrapFetch: n.wrapFetch });
  h.mock.gesendetVerzoegern(copyAfterMs, () => uhr.t);
  // Uhr der Aufwach-Erkennung = Uhr des Abgleichs; der Prozess steht im Schlaf (monotone Uhr steht)
  setWakeClock({ wall: () => uhr.t, mono: () => 0 });
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: `Grenzstein ${Math.random().toString(36).slice(2, 7)}`, from: KUNDE });
  await h.pull();
  const s = h.store.getState();
  const original = s.mails.find((m) => m.graph?.id === msg.id)!;
  const boxes = s.mailboxes.filter((b) => b.ownerId === s.me).map((b) => b.id);
  const reply: DraftInput = { ...antwortEntwurf(s, original, "reply", boxes, eigeneAdressen(s, boxes)), html: "<p>Montag früh</p>", body: "Montag früh" };
  return { h, uhr, n, reply };
}

async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 500 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10));
  expect(ok(), what).toBe(true);
}

/** „Wird geprüft …“, dann zuklappen mitten in der Suche, 2 h später aufklappen */
async function lidDuringCheck(h: H, uhr: { t: number }, n: ReturnType<typeof net>) {
  // erste Prüfung ist fällig; ihre Suche bleibt an der toten Verbindung hängen
  uhr.t += 5_000;
  n.st.armed = true;
  const run = h.sync.flush();
  await until(() => n.st.hung === 1, "Suche hängt");
  uhr.t += 2 * 3_600_000;
  expect(noteAlive()).toBeGreaterThan(0);
  await run;
}

describe("Laptop zu mitten in „Wird geprüft …“ (#268, mail-unklar.spec.ts:132)", () => {
  it("keine Kopie: gleich nach dem Aufwachen „Nicht sicher, ob gesendet“ – kein zweiter Versand, nicht weiter „Wird geprüft …“", async () => {
    const { h, uhr, n, reply } = await setup(0);
    // Sendeaufruf läuft in eine Zeitüberschreitung, Exchange hat nicht gesendet
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(mail(h, id).sendUnklar).toBeTruthy();
    await lidDuringCheck(h, uhr, n);
    const m = mail(h, id);
    expect(m.sendError?.unsicher, "„Nicht sicher, ob gesendet“ gleich in diesem Lauf").toBe(true);
    expect(h.sync.queue.ops.filter((o) => o.kind === "mail.send")).toEqual([]);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(0);
    expect(recentLog().some((l) => /\[aufwachen\] aufgewacht nach 7205 s, \d+ laufende Schritte neu angesetzt \(1 Anfragen neu gesendet/.test(l))).toBe(true);
    // später läuft nichts von selbst
    uhr.t += 10 * 60_000;
    await h.sync.flush();
    expect(sendCalls(h)).toHaveLength(1);
  });

  it("Kopie da: gleich nach dem Aufwachen „Gesendet“ – genau eine Zustellung", async () => {
    const { h, uhr, n, reply } = await setup(0);
    // Exchange sendet, die Antwort geht verloren
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await lidDuringCheck(h, uhr, n);
    const m = mail(h, id);
    expect(m.sendUnklar).toBeUndefined();
    expect(m.sendError).toBeUndefined();
    expect(h.sync.queue.ops.filter((o) => o.kind === "mail.send")).toEqual([]);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(1);
  });
});
