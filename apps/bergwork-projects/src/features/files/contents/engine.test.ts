import { describe, expect, it } from "vitest";
import type { FileRoot, State } from "../../../domain/types";
import { kql, searchDrives, summarySpot } from "../../../graph/search";
import type { GraphRequest, GraphResponse, GraphTransport } from "../../../graph/types";
import { sucheDe, sucheEn } from "../../../i18n/suche";
import { mapToRoot, merge, needlesOf, nodeAt, scopeUrls, stateHits, textSpots, type ContentHit } from "./engine";
import { contextLines } from "./FindBar";

const root = (id: string, url: string): { root: FileRoot; url: string } => ({ root: { id, kind: "project", label: id } as FileRoot, url });

describe("Inhaltssuche – Fundstellen", () => {
  it("findet Zeilen mit Markierung, Zahlen am Stück und Komma = Punkt", () => {
    const text = "Punkt;Rechtswert;Hochwert\n1001;4468211,32;5333120.88\n1002;4468230.10;5333101.45";
    const r = textSpots(text, needlesOf("4468211.32"))!;
    expect(r.total).toBe(1);
    expect(r.spots[0]).toEqual({ line: 2, parts: ["1001;", "4468211,32", ";5333120.88"] });
    // Wortanfang beim Tippen, Umlaute egal
    expect(textSpots("Die Pläne liegen bei", needlesOf("plane"))!.spots[0]!.parts[1]).toBe("Pläne");
    // alle Wörter müssen vorkommen
    expect(textSpots(text, needlesOf("4468211 fehlt"))).toBeNull();
  });

  it("kürzt lange Zeilen um den Treffer", () => {
    const line = `${"a ".repeat(80)}Ziel${" b".repeat(150)}`;
    const spot = textSpots(line, needlesOf("ziel"))!.spots[0]!;
    expect(spot.parts[0]!.startsWith("…")).toBe(true);
    expect(spot.parts.at(-1)!.endsWith("…")).toBe(true);
    expect(spot.parts[1]).toBe("Ziel");
  });

  it("sucht im Zustand nur Textinhalte der gewählten Ablagen", () => {
    const s = {
      files: [
        { id: "f1", rootId: "r1", parentId: "d1", name: "notiz.txt", kind: "file", content: { type: "text", text: "Kopf\nGrenzstein Nord" } },
        { id: "d1", rootId: "r1", parentId: null, name: "Ordner", kind: "folder" },
        { id: "f2", rootId: "r2", parentId: null, name: "andere.txt", kind: "file", content: { type: "text", text: "Grenzstein" } },
        { id: "f3", rootId: "r1", parentId: null, name: "weg.txt", kind: "file", trashedAt: "2026-01-01", content: { type: "text", text: "Grenzstein" } },
      ],
    } as unknown as State;
    const hits = stateHits(s, "grenzstein", ["r1"]);
    expect(hits.map((h) => [h.key, h.spots[0]!.line])).toEqual([["r1|Ordner/notiz.txt", 2]]);
    expect(stateHits(s, "grenzstein", ["r1"], { rootId: "r1", folderId: "d9", rel: "x" })).toEqual([]);
    expect(nodeAt(s, "r1", "ordner/NOTIZ.txt")?.id).toBe("f1");
  });
});

describe("Inhaltssuche – Microsoft 365", () => {
  it("liest den Ausschnitt mit <c0>-Markierung", () => {
    expect(summarySpot("…der <c0>Grenzstein</c0> am &amp; Nordrand<ddd/>")).toEqual({ parts: ["…der ", "Grenzstein", " am & Nordrand…"] });
    expect(summarySpot("  ")).toBeNull();
  });

  it("baut KQL mit Ordnerfilter", () => {
    expect(kql('Grenz"stein', [])).toBe("Grenz stein");
    expect(kql("Grenzstein", ["https://x/sites/a/Docs/P1", "https://x/sites/b"])).toBe('Grenzstein (path:"https://x/sites/a/Docs/P1" OR path:"https://x/sites/b")');
  });

  it("filtert innere Ablagen aus dem Bereich und ordnet Treffer der innersten Ablage zu", () => {
    expect(scopeUrls(["https://x/s/Docs/Projekte/P1", "https://x/s/Docs/Projekte", "https://x/other"])).toEqual(["https://x/other", "https://x/s/Docs/Projekte"]);
    const roots = [root("company", "https://x/s/Docs/Projekte"), root("p1", "https://x/s/Docs/Projekte/26-001 Neubau")];
    expect(mapToRoot(roots, "https://x/s/Docs/Projekte/26-001%20Neubau/01_Eingang/Plan.pdf")).toEqual({ rootId: "p1", rel: "01_Eingang/Plan.pdf" });
    expect(mapToRoot(roots, "https://x/s/Docs/Projekte/liste.xlsx")).toEqual({ rootId: "company", rel: "liste.xlsx" });
    expect(mapToRoot(roots, "https://y/irgendwo.pdf")).toBeNull();
  });

  it("fragt /search/query und liefert Treffer mit Ausschnitt", async () => {
    const seen: GraphRequest[] = [];
    const t: GraphTransport = {
      request: async <T,>(req: GraphRequest): Promise<GraphResponse<T>> => {
        seen.push(req);
        const body = {
          value: [{ hitsContainers: [{ total: 1, moreResultsAvailable: false, hits: [{ summary: "<c0>Grenzstein</c0> Nord", resource: { id: "i1", name: "Plan.pdf", webUrl: "https://x/Plan.pdf", parentReference: { driveId: "d1" } } }] }] }],
        };
        return { status: 200, headers: {}, body: body as T };
      },
    };
    const r = await searchDrives(t, "Grenzstein", ["https://x"]);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.path).toBe("/search/query");
    expect(r.hits).toEqual([{ driveId: "d1", itemId: "i1", name: "Plan.pdf", webUrl: "https://x/Plan.pdf", modified: undefined, size: undefined, spots: [{ parts: ["", "Grenzstein", " Nord"] }] }]);
  });

  it("lokaler Treffer gewinnt, Microsoft 365 ergänzt", () => {
    const hit = (key: string, source: ContentHit["source"]): ContentHit => ({ key, name: key, source, ocr: false, unit: "none", spots: [], more: 0 });
    expect(merge([hit("p1|a.pdf", "local")], [hit("P1|A.pdf", "m365"), hit("m365:https://x/b.pdf", "m365")]).map((h) => [h.key, h.source])).toEqual([
      ["p1|a.pdf", "local"],
      ["m365:https://x/b.pdf", "m365"],
    ]);
  });
});

describe("Inhaltssuche – Vorschau und Texte", () => {
  it("zeigt Zeilen um die Fundstelle mit Markierung", () => {
    const lines = contextLines("eins\nzwei Grenzstein drei\nvier", 2, ["Grenzstein"]);
    expect(lines).toEqual([
      { line: 1, parts: ["eins"] },
      { line: 2, parts: ["zwei ", "Grenzstein", " drei"] },
      { line: 3, parts: ["vier"] },
    ]);
  });

  it("hat dieselben Schlüssel auf Deutsch und Englisch", () => {
    expect(Object.keys(sucheEn).sort()).toEqual(Object.keys(sucheDe).sort());
  });
});
