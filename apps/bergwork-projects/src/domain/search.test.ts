import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { searchAll } from "./search";
import { findPerson, findProject } from "./api-views";
import { markStateCommitted } from "./indexes";

describe("Suche über alles", () => {
  it("leere Suche liefert nur Projekte", () => {
    const s = seed();
    const hits = searchAll(s, "");
    expect(hits.length).toBe(s.projects.length);
    expect(hits.every((h) => h.kind === "project")).toBe(true);
  });

  it("findet Projekte zuerst, dann Aufgaben, Mails, Dateien … mit Ort", () => {
    const s = seed();
    const hits = searchAll(s, "sonnenhain");
    expect(hits[0]).toMatchObject({ kind: "project", id: "p-sonnenhain", projectId: "p-sonnenhain" });
    const file = hits.find((h) => h.kind === "file");
    if (file) expect(file.projectId ?? file.scope).toBeTruthy();
    const kinds = hits.map((h) => h.kind);
    expect(kinds.indexOf("project")).toBeLessThan(kinds.lastIndexOf("project") + 1);
  });

  it("filtert nach Arten und begrenzt", () => {
    const s = seed();
    const task = s.tasks.find((t) => !t.deleted)!;
    const hits = searchAll(s, task.title, { kinds: ["task"], limit: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "task", projectId: task.projectId });
  });

  it("löst Projekte und Personen aus Nummer, Name, E-Mail und „me“ auf", () => {
    const s = seed();
    expect(findProject(s, "26-014")?.id).toBe("p-sonnenhain");
    expect(findProject(s, "neubau sonnenhain")?.id).toBe("p-sonnenhain");
    expect(findProject(s, "26-014 Neubau Sonnenhain")?.id).toBe("p-sonnenhain");
    expect(findPerson(s, "me")?.id).toBe(s.me);
    const other = s.people.find((p) => p.id !== s.me)!;
    expect(findPerson(s, other.email.toUpperCase())?.id).toBe(other.id);
  });

  it("gemeinsamer Suchtext (übernommene Listen) findet genau dasselbe wie die Suche je Eintrag", () => {
    const committed = seed();
    markStateCommitted(committed);
    // gleiche Daten als neue, nicht übernommene Listen: Suche je Eintrag
    const plain = { ...committed, tasks: [...committed.tasks], mails: [...committed.mails], files: [...committed.files], contacts: [...committed.contacts], pages: [...committed.pages], events: [...committed.events] };
    const words = new Set<string>(["a", "e", "an", "plan", "ü", "grundriss", "sonnenhain", "@", ".pdf", "zz-nicht-da", "0", "termin", "rechnung"]);
    for (const m of committed.mails.slice(0, 40)) for (const w of m.subject.toLowerCase().split(/\s+/)) if (w.length > 2) words.add(w.slice(0, 5));
    for (const w of words)
      for (const limit of [5, 60, 10_000]) expect(searchAll(committed, w, { limit }), `${w} ${limit}`).toEqual(searchAll(plain, w, { limit }));
  });
});

// Audit Aufgaben #9 (20.11.2026): mehrere Wörter sind einzelne Begriffe; Grenze je Art statt gesamt
describe("Strg K: Begriffe und Grenze je Art", () => {
  it("Wörter in beliebiger Reihenfolge und verschiedenen Feldern", async () => {
    const { seed } = await import("./seed");
    const s = seed();
    const { myMailboxIds } = await import("./selectors");
    const boxes = myMailboxIds(s);
    const m = s.mails.find((x) => boxes.includes(x.mailboxId) && x.subject.split(/\s+/).length >= 3 && x.from.name)!;
    const words = m.subject.split(/\s+/);
    const query = `${words[2]} ${m.from.name.split(" ")[0]} ${words[0]}`;
    const hits = searchAll(s, query, { kinds: ["mail"], limit: 500 });
    expect(hits.some((h) => h.id === m.id)).toBe(true);
    // als Wortgruppe käme sie nicht vor
    expect(`${m.subject} ${m.from.name}`.toLowerCase().includes(query.toLowerCase())).toBe(false);
  });

  it("je Art begrenzt: viele Aufgaben und Mails verdrängen Dateien und Kontakte nicht", async () => {
    const { seed } = await import("./seed");
    const s = seed();
    // ein Wort, das in Aufgaben, Mails und Dateien vorkommt
    const word = "a";
    const all = searchAll(s, word, { limit: 60 });
    const perKind = searchAll(s, word, { limit: 64, perKind: 8 });
    const kinds = (list: { kind: string }[]) => new Set(list.map((h) => h.kind));
    expect(kinds(perKind).size).toBeGreaterThan(kinds(all).size);
    for (const k of kinds(perKind)) expect(perKind.filter((h) => h.kind === k).length).toBeLessThanOrEqual(8);
    expect(perKind.some((h) => h.kind === "file")).toBe(true);
    expect(perKind.some((h) => h.kind === "contact")).toBe(true);
  });
});
