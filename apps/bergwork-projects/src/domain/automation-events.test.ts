// Ereignisse „Mail zugeordnet“ und „Mail eingegangen“ (detectEvents): der schnelle Weg (Vergleich nach Position,
// geänderte Konversationen, Tabelle nur bei Verschiebung) muss genau dasselbe finden wie der einfache Vergleich über
// alle Mails – bei Zuordnen, Gelesen, Entfernen in der Mitte, neuen Mails und Umsortieren. Hintergrund: die
// mitgelieferte Automation „Mailanhänge ablegen“ hört auf mail.assigned, der Vergleich läuft also bei jeder
// Mail-Änderung (großer Mandant: 35 000 Mails, vorher ~16 ms je Änderung).

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "./seed";
import type { MailMessage, State } from "./types";
import { assignConversation } from "./mail";
import { detectEvents } from "./automations";
import { myMailboxIds } from "./selectors";

/** Bisherige Fassung (vor 0.1.16-Zusammenführung) als Referenz */
function reference(prev: State, next: State): { type: string; id: string }[] {
  const out: { type: string; id: string }[] = [];
  const boxes = new Set(myMailboxIds(next));
  const before = new Map(prev.mails.map((m) => [m.id, m] as const));
  for (const m of next.mails) {
    if (m.direction !== "in" || m.isDraft || m.shared || !boxes.has(m.mailboxId)) continue;
    const now = next.conversations[m.conversationId];
    if (!now) continue;
    const old = before.get(m.id);
    if ((old ? prev.conversations[old.conversationId] : undefined) !== now) out.push({ type: "mail.assigned", id: m.id });
  }
  const ids = new Set(prev.mails.map((m) => m.id));
  for (const m of next.mails) if (!ids.has(m.id) && m.direction === "in" && !m.isDraft && !m.shared && boxes.has(m.mailboxId)) out.push({ type: "mail.received", id: m.id });
  return out;
}

const WANTED = new Set(["mail.assigned", "mail.received"] as const);
const sorted = (x: { type: string; id: string }[]) => [...x].sort((a, b) => `${a.type}${a.id}`.localeCompare(`${b.type}${b.id}`));

function base(): State {
  const s = seed();
  s.graph = undefined as never;
  return s;
}
const incoming = (s: State) => s.mails.filter((m) => m.direction === "in" && !m.isDraft && !m.shared && myMailboxIds(s).includes(m.mailboxId));
const unassigned = (s: State) => incoming(s).find((m) => !s.conversations[m.conversationId])!;

function check(prev: State, fn: (d: State) => void) {
  const next = produce(prev, fn);
  const fast = detectEvents(prev, next, WANTED);
  expect(sorted(fast)).toEqual(sorted(reference(prev, next)));
  return fast;
}

describe("detectEvents: Mail zugeordnet / eingegangen", () => {
  it("Konversation zuordnen → jede eingehende Mail darin einmal", () => {
    const s = base();
    const m = unassigned(s);
    const ev = check(s, (d) => assignConversation(d, m.conversationId, d.projects[0]!.id));
    expect(ev.some((e) => e.type === "mail.assigned" && e.id === m.id)).toBe(true);
  });

  it("gelesen/erledigt ändert nichts an der Zuordnung → kein Ereignis", () => {
    const s = base();
    const ev = check(s, (d) => {
      for (const m of d.mails.slice(0, 5)) m.read = !m.read;
    });
    expect(ev).toEqual([]);
  });

  it("Mail in der Mitte entfernt und gleichzeitig zugeordnet (Positionen verschoben)", () => {
    const s = base();
    const m = unassigned(s);
    check(s, (d) => {
      d.mails.splice(Math.floor(d.mails.length / 2), 1);
      assignConversation(d, m.conversationId, d.projects[1]!.id);
    });
  });

  it("neue Mail in einer zugeordneten Konversation → eingegangen und zugeordnet", () => {
    const s = base();
    const assigned = incoming(s).find((m) => s.conversations[m.conversationId])!;
    const ev = check(s, (d) => {
      d.mails.push({ ...(assigned as MailMessage), id: "neu-1", subject: "Neu" });
    });
    expect(ev.map((e) => e.type).sort()).toEqual(["mail.assigned", "mail.received"]);
  });

  it("nur die Zuordnungstabelle ändert sich (Mails bleiben dieselben Objekte, z. B. aus dem Abgleich)", () => {
    const s = base();
    const m = unassigned(s);
    const ev = check(s, (d) => void (d.conversations[m.conversationId] = d.projects[0]!.id));
    expect(ev.some((e) => e.type === "mail.assigned" && e.id === m.id)).toBe(true);
  });

  it("umsortiert, Zuordnung geändert und wieder gelöst", () => {
    const s = base();
    const m = unassigned(s);
    const s1 = produce(s, (d) => assignConversation(d, m.conversationId, d.projects[0]!.id));
    check(s1, (d) => {
      d.mails.reverse();
      assignConversation(d, m.conversationId, d.projects[2]!.id);
    });
    check(s1, (d) => assignConversation(d, m.conversationId, null));
  });
});
