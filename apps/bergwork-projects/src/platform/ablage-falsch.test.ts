// Rückmeldung 24.11.2026 (Martin: SharePoint-Ordner heißt lokal „VBP“, bei Rückmeldung: „Vermessungsbüro Muster“): Bis 0.1.21 galt
// jeder Sync-Eintrag als ganze Bibliothek. Bei einem Unterordner-Sync bzw. einer Verknüpfung legte die App Projektordner
// unter `MountPoint\Extern\Projekte\<Projekt>` an, und was dort abgelegt wurde, lud OneDrive an eine Stelle in
// SharePoint, die sonst niemand synchronisiert. Jetzt erkennt die App solche Ordner (nur mit Inhalt), bietet sie mit
// Herkunft an („Im Explorer zeigen“, „Verschieben“) und verschiebt nur auf Klick: nie still, nie überschreiben, nichts
// löschen. Anonymisiert (Firma „Kerbler“), Platte simuliert.

import { beforeEach, describe, expect, it } from "vitest";
import { misplacedCandidates, type ScopeProbe } from "../domain/sync-scope";
import { findMisplaced, planMisplacedMoves, reportMisplaced, resetScopeCache } from "./sync-scopes";
import { getHinweise, resetHinweise } from "./hinweise";
import { seed } from "../domain/seed";
import type { State, StorageLocation } from "../domain/types";
import type { ScanEntry, SyncRoot } from "./types";

const LIB = "https://kerbler.sharepoint.com/sites/KerblerVermessung/Freigegebene%20Dokumente";
const MAIN: StorageLocation = { kind: "sharepoint", site: "Kerbler Vermessung", library: "Dokumente", path: "Extern/Projekte", url: LIB, driveId: "d1", itemId: "i-main" };
const PROJECTS = ["26-001 Neubau Uferweg", "26-002 Teilung Bergstraße"];
const probes: ScopeProbe[] = [{ url: LIB, path: MAIN.path, library: "Dokumente" }, ...PROJECTS.map((n) => ({ url: LIB, path: `Extern/Projekte/${n}`, library: "Dokumente" }))];

/** Teil-Sync von „Extern/Projekte“, lokal abgekürzt („VBP“) */
const MOUNT = "C:\\Users\\m\\VBP\\Kerbler - Projekte";

function state(): State {
  const s = seed();
  s.setup = { ...(s.setup ?? ({} as NonNullable<State["setup"]>)), projectsStorage: MAIN };
  s.fileRoots = PROJECTS.map((n, i) => ({ id: `root:p${i}`, kind: "project" as const, label: n, projectId: `p${i}`, storage: { ...MAIN, path: `Extern/Projekte/${n}`, itemId: undefined }, graph: { id: `g${i}` } }));
  return s;
}

const disk = (filled: string[]) => async (paths: string[]) => paths.map((p) => (filled.some((f) => f.toLowerCase() === p.toLowerCase()) ? 2 : 0));
const entry = (rel: string, kind: ScanEntry["kind"] = "file"): ScanEntry => ({ rel, kind, size: 1, mtimeMs: 1, birthtimeMs: 1 });

beforeEach(() => {
  resetHinweise();
  resetScopeCache();
});

describe("Falsch angelegte Projektordner (bis 0.1.21)", () => {
  it("Teil-Sync: Kandidat ist MountPoint\\Extern\\Projekte\\<Projekt>, Ziel MountPoint\\<Projekt>", () => {
    const list = misplacedCandidates([{ url: LIB, path: MOUNT, scope: "Extern/Projekte" }], probes);
    expect(list).toEqual(PROJECTS.map((n) => ({ wrong: `${MOUNT}\\Extern\\Projekte\\${n}`, right: `${MOUNT}\\${n}` })));
  });

  it("ganze Bibliothek bzw. unklarer Bereich: nichts (kein falscher Ort möglich bzw. nicht belegt)", () => {
    expect(misplacedCandidates([{ url: LIB, path: MOUNT, scope: "" }], probes)).toEqual([]);
    expect(misplacedCandidates([{ url: LIB, path: MOUNT, scope: null }], probes)).toEqual([]);
    expect(misplacedCandidates([{ url: LIB, path: MOUNT }], probes)).toEqual([]);
  });

  it("nur Ordner mit Inhalt werden gemeldet, mit Herkunft und zwei Auswegen", async () => {
    const roots: SyncRoot[] = [{ kind: "sharepoint", label: "VBP", path: MOUNT, url: LIB, scope: "Extern/Projekte" }];
    const found = await findMisplaced(roots, state(), disk([`${MOUNT}\\Extern\\Projekte\\${PROJECTS[1]}`]));
    expect(found).toEqual([{ wrong: `${MOUNT}\\Extern\\Projekte\\${PROJECTS[1]}`, right: `${MOUNT}\\${PROJECTS[1]}` }]);
    let moved: unknown = null;
    reportMisplaced(found, { reveal: () => undefined, move: (l) => (moved = l) });
    const h = getHinweise().find((x) => x.key === "ablage:falsch")!;
    expect(h.was).toMatch(/1 Projektordner/);
    expect(h.warum).toContain("0.1.21");
    expect(h.aktionen?.map((a) => ("label" in a ? a.label : a.id))).toEqual(["Im Explorer zeigen", "Verschieben"]);
    // nur auf Klick
    expect(moved).toBeNull();
    const move = h.aktionen![1]!;
    if ("run" in move && move.run) void move.run();
    expect(moved).toEqual(found);
    // nichts mehr da: Hinweis erledigt
    reportMisplaced([], { reveal: () => undefined, move: () => undefined });
    expect(getHinweise().find((x) => x.key === "ablage:falsch")).toBeUndefined();
  });

  it("Verschieben: direkte Einträge wandern, gleichnamige bleiben liegen, nie löschen", () => {
    const base = MOUNT;
    const wrong = `${MOUNT}\\Extern\\Projekte\\${PROJECTS[0]}`;
    const right = `${MOUNT}\\${PROJECTS[0]}`;
    const { ops, kept } = planMisplacedMoves(
      [
        {
          wrong,
          right,
          base,
          from: [entry(`Extern/Projekte/${PROJECTS[0]}/Lageplan.pdf`), entry(`Extern/Projekte/${PROJECTS[0]}/Fotos`, "folder"), entry(`Extern/Projekte/${PROJECTS[0]}/Notiz.txt`)],
          to: [entry(`${PROJECTS[0]}/notiz.TXT`), entry(`${PROJECTS[0]}/01_Eingang`, "folder")],
        },
      ],
      "\\",
    );
    expect(ops).toEqual([
      { op: "move", from: `${wrong}\\Lageplan.pdf`, to: `${right}\\Lageplan.pdf` },
      { op: "move", from: `${wrong}\\Fotos`, to: `${right}\\Fotos` },
    ]);
    expect(kept).toBe(1);
    expect(ops.some((o) => o.op === "trash" || o.op === "purge")).toBe(false);
  });

  it("nicht lesbarer falscher Ordner: nichts tun", () => {
    expect(planMisplacedMoves([{ wrong: "C:\\a\\x", right: "C:\\a\\y", base: "C:\\a", from: null, to: [] }], "\\")).toEqual({ ops: [], kept: 0 });
  });
});
