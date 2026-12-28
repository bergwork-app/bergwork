// „Datei dazu“ aus dem Explorer: Rollen nach physischem Pfad entdoppelt, erster Blick nur Frisches, danach Vergleich,
// Zustands-ID aus materialize (derselbe Schlüssel wie in der App), Sperre mit Ort in Microsoft 365.
import { beforeEach, describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { IndexItem } from "../../platform/types";
import { __resetExplorer, addedEvents, explorerEvents, FRESH_MS, type ExplorerDeps } from "./explorer";
import { decideHeld, enqueueEvents, heldGroups } from "../../domain/automation-backlog";
import { holdAvalanche } from "./engine";

const NOW = Date.parse("2026-11-21T10:00:00Z");

function deps(files: Record<string, IndexItem[]>, roots: Record<string, string>) {
  const s = seed();
  const project = s.fileRoots.find((r) => r.kind === "project")!;
  s.fileRoots = s.fileRoots.map((r) => (r.id === project.id ? { ...r, storage: { kind: "sharepoint", site: "S", library: "Dokumente", path: "Projekte/P1", url: "https://x.sharepoint.com/sites/S/Dokumente" } } : r));
  const materialized: string[] = [];
  const d: ExplorerDeps = {
    state: () => s,
    rootPath: (id) => roots[id === project.id ? "project" : id] ?? null,
    list: async (rootId, rel) => files[`${rootId === project.id ? "project" : rootId}:${rel}`] ?? [],
    materialize: async (_rootId, items) => {
      materialized.push(...items.map((i) => i.rel));
      return new Map(items.map((i) => [i.rel, `f-${i.name}`]));
    },
    stats: async (rootId, rels) => rels.map((rel) => Object.values(files).flat().find((i) => i.rel === rel && (i.rootId === rootId || (rootId === project.id && i.rootId === project.id))) ?? null),
    automations: () => [{ id: "auto-1", scope: "company" }],
    now: () => NOW,
  };
  return { d, projectId: project.id, materialized };
}

const item = (rootId: string, rel: string, name: string, ageMs: number): IndexItem => ({ rootId, rel: `${rel}/${name}`, name, kind: "file", size: 10, mtimeMs: NOW - ageMs });

describe("Explorer-Auslöser", () => {
  beforeEach(() => __resetExplorer());

  it("dieselbe Datei für Projekt und Unternehmen: einmal, als Projekt; erster Blick nur Frisches", async () => {
    const roots = { "root:company": "Z:\\Ablage", project: "Z:\\Ablage\\P1" };
    const projectId = seed().fileRoots.find((r) => r.kind === "project")!.id;
    const { d, materialized } = deps(
      {
        "project:Eingang": [item(projectId, "Eingang", "scan.pdf", 1000), item(projectId, "Eingang", "alt.pdf", FRESH_MS * 10)],
        "root:company:P1/Eingang": [item("root:company", "P1/Eingang", "scan.pdf", 1000), item("root:company", "P1/Eingang", "alt.pdf", FRESH_MS * 10)],
      },
      roots,
    );
    const ev = await explorerEvents(d, [
      { rootId: "root:company", rel: "P1/Eingang" },
      { rootId: projectId, rel: "Eingang" },
    ]);
    expect(ev.map((e) => e.target)).toEqual([{ kind: "file", id: "f-scan.pdf" }]);
    expect(ev[0]).toMatchObject({ key: "auto-1|file.created|f-scan.pdf", trigger: "file.created" });
    // Sperre mit dem Ort in Microsoft 365 (gleich auf allen Geräten)
    expect(ev[0]!.lock).toContain("https://x.sharepoint.com/sites/S/Dokumente|Projekte/P1/Eingang/scan.pdf");
    expect(materialized).toEqual(["Eingang/scan.pdf"]);
  });

  it("danach zählt der Vergleich: auch eine alte, hineinkopierte Datei ist neu; gelöschte/unveränderte nicht", async () => {
    const files: Record<string, IndexItem[]> = { "root:company:Scans": [item("root:company", "Scans", "a.pdf", FRESH_MS * 10)] };
    const { d } = deps(files, { "root:company": "Z:\\Ablage" });
    expect(await explorerEvents(d, [{ rootId: "root:company", rel: "Scans" }])).toEqual([]);
    files["root:company:Scans"] = [item("root:company", "Scans", "a.pdf", FRESH_MS * 10), item("root:company", "Scans", "kopie-alt.pdf", FRESH_MS * 100)];
    const ev = await explorerEvents(d, [{ rootId: "root:company", rel: "Scans" }]);
    expect(ev.map((e) => e.target.id)).toEqual(["f-kopie-alt.pdf"]);
    expect(await explorerEvents(d, [{ rootId: "root:company", rel: "Scans" }])).toEqual([]);
    // „alles neu“ ohne Änderung: nichts
    expect(await explorerEvents(d, [{ rootId: "root:company", rel: null }])).toEqual([]);
  });

  it("„alles neu“ (Überlauf, Wächterfehler): gegen den zuletzt gesehenen Stand – was dabei entstand, löst aus, gleiche Kennung, nie doppelt", async () => {
    const files: Record<string, IndexItem[]> = {
      "root:company:Scans": [item("root:company", "Scans", "a.pdf", FRESH_MS * 10)],
      "root:company:Scans/2026": [item("root:company", "Scans/2026", "b.pdf", FRESH_MS * 10)],
    };
    const { d } = deps(files, { "root:company": "Z:\\Ablage" });
    await explorerEvents(d, [{ rootId: "root:company", rel: "Scans" }, { rootId: "root:company", rel: "Scans/2026" }]);
    // währenddessen gingen Meldungen verloren (Überlauf); danach nur „alles neu“
    files["root:company:Scans"]!.push(item("root:company", "Scans", "alt-hineinkopiert.pdf", FRESH_MS * 100));
    files["root:company:Scans/2026"]!.push(item("root:company", "Scans/2026", "neu.pdf", 1000));
    const ev = await explorerEvents(d, [{ rootId: "root:company", rel: null }]);
    expect(ev.map((e) => e.key).sort()).toEqual(["auto-1|file.created|f-alt-hineinkopiert.pdf", "auto-1|file.created|f-neu.pdf"]);
    // dieselbe Datei später noch einmal gemeldet (normal oder „alles neu“): kein zweites Ereignis
    expect(await explorerEvents(d, [{ rootId: "root:company", rel: "Scans" }])).toEqual([]);
    expect(await explorerEvents(d, [{ rootId: "root:company", rel: null }])).toEqual([]);
  });

  it("Neustart/Urlaub: hinzugekommene Dateien (auch 500) mit derselben Kennung; ab 50 zurückgehalten bis zur Entscheidung", async () => {
    const rels = Array.from({ length: 500 }, (_, i) => `Urlaub/f${i}.txt`);
    const files: Record<string, IndexItem[]> = { "root:company:Urlaub": rels.map((r) => item("root:company", "Urlaub", r.slice(7), FRESH_MS * 1000)) };
    const { d } = deps(files, { "root:company": "Z:\\Ablage" });
    const events = await addedEvents(d, "root:company", rels);
    expect(events).toHaveLength(500);
    // dieselbe Kennung wie im laufenden Betrieb: eine spätere Ordnermeldung bringt nichts doppelt
    expect(events[0]!.key).toBe("auto-1|file.created|f-f0.txt");
    files["root:company:Urlaub"]!.push(item("root:company", "Urlaub", "danach.txt", 1000));
    const later = await explorerEvents(d, [{ rootId: "root:company", rel: "Urlaub" }]);
    expect(later.map((e) => e.target.id)).toEqual(["f-danach.txt"]);

    // Lawinenschutz: 500 > 50 → zurückgehalten, nichts läuft, bis entschieden ist
    const s = d.state();
    s.automationQueue = [];
    s.automationDone = [];
    enqueueEvents(s, holdAvalanche(events, s));
    const groups = heldGroups(s);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ automationId: "auto-1", count: 500 });
    expect(s.automationQueue!.every((q) => q.held)).toBe(true);
    // nochmal gemeldet (zweiter Neustart vor der Entscheidung): nicht doppelt
    enqueueEvents(s, holdAvalanche(events, s));
    expect(s.automationQueue).toHaveLength(500);
    // „Alle nachholen“: freigegeben, laufen in Reihenfolge
    decideHeld(s, groups[0]!.group, "all");
    expect(s.automationQueue!.some((q) => q.held)).toBe(false);
    // „Überspringen“ merkt sie als erledigt: nie wieder angeboten
    s.automationQueue = [];
    enqueueEvents(s, holdAvalanche(events, s));
    decideHeld(s, heldGroups(s)[0]!.group, "skip");
    expect(s.automationQueue).toEqual([]);
    enqueueEvents(s, holdAvalanche(events, s));
    expect(s.automationQueue).toEqual([]);
    // wenige (bis 50) laufen ohne Rückfrage
    s.automationDone = [];
    enqueueEvents(s, holdAvalanche(events.slice(0, 3), s));
    expect(s.automationQueue!.filter((q) => !q.held)).toHaveLength(3);
  });
});
