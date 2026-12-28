import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { createPage, listNumber, notebooksFor, pagesOf, pageText, searchPages } from "./notes";
import type { Block } from "./types";

describe("Notizbücher je Kontext", () => {
  it("persönlich: eigenes + Unternehmen, Unternehmen: + Projekte, Projekt: nur Projektnotizbuch", () => {
    const s = seed();
    expect(notebooksFor(s, "personal", null).map((n) => n.id)).toEqual(["nb-alex", "nb-company"]);
    const company = notebooksFor(s, "company", null);
    expect(company[0]!.id).toBe("nb-company");
    expect(company.filter((n) => n.scope === "project").length).toBeGreaterThan(2);
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    expect(notebooksFor(s, "personal", "p-sonnenhain").map((n) => n.id)).toEqual([p.notebookId]);
  });
});

describe("OneNote-Betrachter", () => {
  it("legt eine neue Seite am Ende des Abschnitts an", () => {
    const s = seed();
    const before = pagesOf(s, "sec-co-1").length;
    const page = createPage(s, "sec-co-1", "  Urlaubsplanung ");
    const list = pagesOf(s, "sec-co-1");
    expect(list.length).toBe(before + 1);
    expect(list.at(-1)!.id).toBe(page.id);
    expect(page.title).toBe("Urlaubsplanung");
    expect(page.blocks).toEqual([]);
    expect(page.updatedBy).toBe(s.me);
  });

  it("sucht in Titel und Inhalt, auch in eingeklappten Bereichen", () => {
    const s = seed();
    const hits = searchPages(s, ["nb-company"], "akkus");
    expect(hits[0]!.page.id).toBe("pg-co-1");
    expect(hits[0]!.snippet).toMatch(/Akkus/);
    expect(searchPages(s, ["nb-company"], "   ")).toEqual([]);
  });

  it("nummeriert Listen fortlaufend", () => {
    const b = (type: Block["type"]): Block => ({ id: type, type, text: "" });
    const list = [b("number"), b("number"), b("p"), b("number")];
    expect([0, 1, 3].map((i) => listNumber(list, i))).toEqual([1, 2, 1]);
  });

  it("Suche findet Text in Tabellen und frei gesetzten Blöcken (#290)", () => {
    const text = pageText([
      { id: "a", type: "box", text: "", children: [{ id: "b", type: "p", text: "oben" }] },
      { id: "c", type: "table", text: "", table: { borders: true, rows: [[{ blocks: [{ id: "d", type: "p", text: "in der Zelle" }] }]] } },
    ]);
    expect(text).toBe("oben\nin der Zelle");
  });
});
