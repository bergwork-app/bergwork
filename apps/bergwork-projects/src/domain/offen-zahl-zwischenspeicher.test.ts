// Zahl am Projekt und Gruppe unter „Meine“ (#267, Rückmeldung 27.11.2026: die Zahl der offenen Punkte am Projekt fehlt): Die Selektoren merken sich Ergebnisse je Datenstand (selectors.ts `remember`,
// Mail-Index mit schrittweiser Fortschreibung, versteckte Kopien). Fehlt in einem Schlüssel eine Eingabe, bliebe eine
// Zahl stehen, bis sich etwas anderes ändert. Hier: viele Änderungen wie vom Abgleich im echten Store, nach jeder die
// gemerkten Werte gegen eine frische Rechnung auf einer Kopie (nichts gemerkt).

import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { State } from "./types";

const store = await import("../store/store");
const sel = await import("./selectors");

function view(s: State): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of s.projects) {
    for (const c of ["personal", "company"] as const) {
      const o = sel.openCountOf(s, p.id, c);
      out[`${c}|${p.id}`] = `${o.tasks}/${o.mails}/${o.waiting}/${o.events}`;
    }
    const why = sel.personalWhy(s, p.id);
    out[`meine|${p.id}`] = `${why.group}:${why.why}`;
  }
  return out;
}

let seed = 7;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % n;
};
const pick = <T,>(xs: readonly T[]) => xs[rnd(xs.length)]!;

const OPS: [string, (d: State) => void][] = [
  ["mail.done", (d) => {
    const m = pick(d.mails);
    m.done = !m.done;
  }],
  ["konversation.projekt", (d) => void (d.conversations[pick(d.mails).conversationId] = pick(d.projects).id)],
  ["konversation.frei", (d) => void delete d.conversations[pick(d.mails).conversationId]],
  ["aufgabe.status", (d) => {
    const t = pick(d.tasks);
    const bs = d.buckets.filter((b) => b.projectId === t.projectId);
    if (bs.length) t.bucketId = pick(bs).id;
  }],
  ["aufgabe.zuständig", (d) => void (pick(d.tasks).assigneeIds = rnd(2) ? [d.me] : [pick(d.people).id])],
  ["aufgabe.erledigt", (d) => {
    const t = pick(d.tasks);
    t.completedAt = t.completedAt ? undefined : new Date().toISOString();
  }],
  ["status.handlungsfähig", (d) => {
    const b = pick(d.buckets);
    b.actionable = b.actionable === false ? undefined : false;
  }],
  ["personen.neu", (d) => void (d.people = JSON.parse(JSON.stringify(d.people)) as State["people"])],
  ["projekt.team", (d) => {
    const p = pick(d.projects);
    p.memberIds = p.memberIds.includes(d.me) ? p.memberIds.filter((x) => x !== d.me) : [...p.memberIds, d.me];
  }],
  ["projekt.leitung", (d) => void (pick(d.projects).ownerId = rnd(2) ? d.me : pick(d.people).id)],
  ["mail.eigenerPunkt", (d) => {
    const m = pick(d.mails);
    m.item = m.item === "own" ? undefined : "own";
  }],
  ["mail.neu", (d) => {
    const m = JSON.parse(JSON.stringify(pick(d.mails))) as State["mails"][number];
    Object.assign(m, { id: `neu${rnd(1e9)}`, done: false, direction: "in", isDraft: false });
    d.mails.push(m);
  }],
  ["mail.alt", (d) => void (pick(d.mails).date = rnd(2) ? "2020-01-01T00:00:00Z" : new Date().toISOString())],
  ["mail.vonMir", (d) => void (pick(d.mails).from = { name: "", email: rnd(2) ? d.people.find((x) => x.id === d.me)!.email : "fremd@example.org" })],
  ["beginn", (d) => {
    const all = (d.personalSetup ??= {}) as Record<string, { since?: string }>;
    (all[d.me] ??= {}).since = rnd(2) ? new Date().toISOString() : "2020-01-01T00:00:00Z";
  }],
  ["kopie.geteilt", (d) => {
    const m = pick(d.mails.filter((x) => !x.shared));
    const pid = d.conversations[m.conversationId];
    if (!pid) return;
    const copy = JSON.parse(JSON.stringify(m)) as State["mails"][number];
    d.mails.push({ ...copy, id: `kopie${rnd(1e9)}`, mailboxId: `share:${pid}`, shared: { projectId: pid, by: pick(d.people).id, sourceMailId: rnd(2) ? m.id : "weg", at: new Date().toISOString() } });
  }],
];

describe("Zahl am Projekt: Zwischenspeicher = frische Rechnung", () => {
  it("nach 300 Änderungen wie vom Abgleich stimmen Zahl und „Meine“-Gruppe jedes Projekts mit einer frischen Rechnung", async () => {
    await store.startDemo();
    const bad: string[] = [];
    const trail: string[] = [];
    let applied = 0;
    for (let i = 0; i < 300 && bad.length < 10; i++) {
      const [name, fn] = pick(OPS);
      trail.push(name);
      const before = store.getState();
      store.applyExternal((d) => void fn(d));
      if (store.getState() === before) continue;
      applied += 1;
      const s = store.getState();
      const shown = view(s);
      const fresh = view(JSON.parse(JSON.stringify(s)) as State);
      for (const k of Object.keys(fresh)) if (shown[k] !== fresh[k]) bad.push(`${i} ${trail.slice(-3).join(">")} ${k}: gemerkt ${shown[k]}, frisch ${fresh[k]}`);
    }
    expect(applied).toBeGreaterThan(200);
    expect(bad).toEqual([]);
  }, 60_000);
});
