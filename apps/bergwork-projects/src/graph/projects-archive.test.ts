import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import type { GraphSnapshot } from "./pull";
import type { State } from "../domain/types";

import { projektordnerPruefen } from "./projektordner-pruefen";
import type { GraphTransport } from "./types";

/** Leseanfrage auf die Ordner-ID (graph/projektordner-pruefen.ts): `status` für jeden Ordner */
const ordnerAntwort = (status: number) => ({ request: async () => ({ status, headers: {}, body: status === 200 ? { id: "x" } : null }) }) as unknown as GraphTransport;
const pruefen = (s: State, status: number) => projektordnerPruefen(ordnerAntwort(status), s, (fn) => fn(s));

// Audit Projekte D (20.11.2026): Projekte wanderten von selbst ins Archiv, sobald ihr Ordner nicht direkt in der
// gerade gelesenen Hauptablage lag (Wechsel der Hauptablage, andere Bibliothek, tieferer Ordner)
const snap = (folderId: string, folders: { id: string; name: string }[], metas: Record<string, unknown> = {}): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: { driveId: "drv", folderId, folders: folders.map((f) => ({ ...f, folder: {} })), metas },
  }) as unknown as GraphSnapshot;

function withProject(parentId?: string): State {
  const s = emptyState();
  s.setup = undefined;
  s.projects.push({ id: "p1", name: "Brücke", number: "26-001", graph: { id: "meta1", extra: { folderId: "f1", driveId: "drv", ...(parentId ? { parentId } : {}) } } } as unknown as State["projects"][number]);
  return s;
}

describe("Projekte nicht von selbst archivieren", () => {
  it("Ordner fehlt im eigenen Elternordner, liegt aber noch woanders → archivieren", async () => {
    const s = withProject("root-a");
    applySnapshot(s, snap("root-a", []));
    // nicht still beim Lesen (#357): erst die Leseanfrage auf den Ordner entscheidet
    expect([s.projects[0]!.archived ?? false, !!s.projects[0]!.vanishedAt]).toEqual([false, true]);
    await pruefen(s, 200);
    expect(s.projects[0]!.archived).toBe(true);
  });
  it("Ordner fehlt im eigenen Elternordner und ist in Microsoft 365 gelöscht → bleibt aktiv mit „gelöscht“ (#357)", async () => {
    const s = withProject("root-a");
    applySnapshot(s, snap("root-a", []));
    await pruefen(s, 404);
    expect(s.projects[0]!.archived ?? false).toBe(false);
    expect(s.projects[0]!.ordnerGeloeschtAt).toBeTruthy();
  });
  it("Ordner fehlt, Prüfung nicht möglich (offline) → bleibt ungeprüft, nichts archiviert", async () => {
    const s = withProject("root-a");
    applySnapshot(s, snap("root-a", []));
    await pruefen(s, 0);
    expect([s.projects[0]!.archived ?? false, s.projects[0]!.ordnerGeloeschtAt]).toEqual([false, undefined]);
  });
  it("andere Hauptablage gelesen → bleibt", () => {
    const s = withProject("root-a");
    applySnapshot(s, snap("root-b", [{ id: "x", name: "Anderes" }]));
    expect(s.projects[0]!.archived).toBeFalsy();
  });
  it("Lage unbekannt (älterer Stand, andere Bibliothek) → bleibt", () => {
    const s = withProject();
    applySnapshot(s, snap("root-a", []));
    expect(s.projects[0]!.archived).toBeFalsy();
  });
});

// Audit Projekte P2 (20.11.2026): Nummernvorschlag ohne gelesene Hauptablage kann doppelt sein → erst nach dem Lesen „sicher“
describe("Nummern erst nach gelesener Hauptablage sicher", () => {
  it("vor dem Lesen unsicher, danach bekannt", async () => {
    const { numbersKnown } = await import("../domain/numbering");
    const s = withProject("root-a");
    s.graph = { pending: 0 };
    expect(numbersKnown(s)).toBe(false);
    applySnapshot(s, snap("root-a", [{ id: "f1", name: "Brücke" }]));
    expect(numbersKnown(s)).toBe(true);
  });
});
