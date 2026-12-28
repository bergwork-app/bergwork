import { describe, expect, it } from "vitest";
import type { MailMessage, State } from "./types";
import { alignedChanges, mailIndex, markStateCommitted } from "./indexes";

// Schrittweise fortgeschriebener Mail-Index (Mail lesen, erledigen, zuordnen, archivieren, neue Mail) muss genau dem
// frisch gebauten entsprechen – Gruppen, Reihenfolge wie im Zustand, erster Eintrag je ID.

const mail = (i: number, over: Partial<MailMessage> = {}): MailMessage =>
  ({ id: `m${i}`, conversationId: `c${i % 17}`, folderId: `f${i % 5}`, mailboxId: `b${i % 3}`, date: "", read: false, ...over }) as MailMessage;

function group(mails: readonly MailMessage[], key: (m: MailMessage) => string | undefined) {
  const out = new Map<string, string[]>();
  for (const m of mails) {
    const k = key(m);
    if (k === undefined) continue;
    out.set(k, [...(out.get(k) ?? []), m.id]);
  }
  return out;
}
const ids = (map: Map<string, MailMessage[]>) => new Map([...map].map(([k, v]) => [k, v.map((m) => m.id)]));

function check(s: State) {
  const ix = mailIndex(s)!;
  expect(ids(ix.byConversation)).toEqual(group(s.mails, (m) => m.conversationId));
  expect(ids(ix.byFolder)).toEqual(group(s.mails, (m) => m.folderId));
  expect(ids(ix.byMailbox)).toEqual(group(s.mails, (m) => m.mailboxId));
  expect(ids(ix.byProject)).toEqual(group(s.mails, (m) => s.conversations[m.conversationId]));
  for (const m of s.mails) expect(ix.byId.get(m.id)).toBe(s.mails.find((x) => x.id === m.id));
  expect(ix.byId.size).toBe(new Set(s.mails.map((m) => m.id)).size);
  // Einträge sind die Objekte des Zustands
  for (const list of ix.byConversation.values()) for (const m of list) expect(s.mails.includes(m)).toBe(true);
}

function commit(mails: MailMessage[], conversations: Record<string, string>): State {
  const s = { mails, conversations } as unknown as State;
  markStateCommitted(s);
  return s;
}

describe("Mail-Index schrittweise", () => {
  it("erkennt gleich angeordnete Änderungen", () => {
    const a = [mail(1), mail(2), mail(3)];
    const b = [a[0]!, mail(2, { read: true }), a[2]!, mail(4)];
    expect(alignedChanges(a, b)!.map((c) => [c.at, c.old?.id, c.next?.id])).toEqual([[1, "m2", "m2"], [3, undefined, "m4"]]);
    expect(alignedChanges(a, [a[1]!, a[0]!, a[2]!])).toBeNull();
  });

  it("entspricht nach vielen zufälligen Änderungen dem frisch gebauten Index", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    let next = 200;
    let mails = Array.from({ length: 150 }, (_, i) => mail(i));
    let conv: Record<string, string> = { c1: "p1", c2: "p2", c3: "p1" };
    let s = commit(mails, conv);
    check(s);
    for (let step = 0; step < 300; step += 1) {
      mails = mails.slice();
      const op = rnd(7);
      if (op === 0) mails.push(mail((next += 1), { conversationId: `c${rnd(20)}` }));
      else if (op === 1 && mails.length > 10) mails.pop();
      else if (op === 2) {
        // Konversation zuordnen bzw. lösen
        conv = { ...conv };
        const c = `c${rnd(20)}`;
        if (conv[c] && rnd(2)) delete conv[c];
        else conv[c] = `p${rnd(4)}`;
      } else if (op === 3) {
        // mittendrin entfernen (nicht gleich angeordnet: wird neu gebaut)
        mails.splice(rnd(mails.length), 1);
      } else {
        // an Ort und Stelle ändern: Ordner, Postfach, gelesen, Konversation
        const i = rnd(mails.length);
        const m = mails[i]!;
        mails[i] = op === 4 ? { ...m, folderId: `f${rnd(6)}` } : op === 5 ? { ...m, read: !m.read, mailboxId: `b${rnd(4)}` } : { ...m, conversationId: `c${rnd(20)}` };
      }
      s = commit(mails, conv);
      // nur manchmal abfragen: auch Fortschreiben über nicht gebaute Teile hinweg
      if (rnd(3)) check(s);
    }
    check(s);
  });
});

describe("Zeitindex", () => {
  it("findet dieselben Intervalle wie der Vergleich über alle, in Listenreihenfolge", async () => {
    const { intervalsBetween } = await import("./indexes");
    let seed = 3;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    const base = Date.UTC(2026, 0, 1);
    const iso = (ms: number) => new Date(ms).toISOString();
    const activities = Array.from({ length: 800 }, (_, i) => {
      const start = base + rnd(60 * 24) * 60_000 * 30;
      const kind = rnd(20);
      return { id: `a${i}`, start: kind === 0 ? "kaputt" : iso(start), end: kind === 1 ? undefined : kind === 2 ? "kaputt" : iso(start + (1 + rnd(kind === 3 ? 5000 : 600)) * 60_000) };
    });
    const s = { activities, work: [] } as unknown as State;
    markStateCommitted(s);
    const ms = (x: string) => new Date(x).getTime();
    for (let q = 0; q < 200; q += 1) {
      const from = base + rnd(60 * 24) * 60_000 * 30;
      const to = from + rnd(10) * 86_400_000 + 1;
      const now = base + rnd(60 * 24) * 60_000 * 30;
      const want = activities.filter((a) => ms(a.start) < to && (a.end ? ms(a.end) : now) > from).map((a) => a.id);
      expect(intervalsBetween<(typeof activities)[number]>(s, "activities", from, to, now)!.map((a) => a.id)).toEqual(want);
    }
  });
});
