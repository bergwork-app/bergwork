// #234: graph/exec.ts nach Bereichen aufgeteilt (Mail, Termine, Dateien/Ablage, Planner, Teams); die Bereichsmodule
// lädt der Kern erst beim ersten Auftrag dieser Art (`handlerFor`), damit der Abgleich-Chunk klein bleibt.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AREA_OF, HANDLERS as kern, handlerFor, type ExecContext } from "./exec";

const dir = join(__dirname);
const AREAS = ["mail", "termine", "dateien", "planner", "teams"] as const;

describe("graph/exec nach Bereichen (#234)", () => {
  it("jede Auftragsart hat genau einen Handler, in dem Modul, das AREA_OF nennt", async () => {
    const mods = Object.fromEntries(await Promise.all(AREAS.map(async (a) => [a, (await import(`./exec-${a}.ts`)).HANDLERS as Record<string, unknown>] as const)));
    for (const [kind, area] of Object.entries(AREA_OF)) {
      const owners = [...(kind in (kern as object) ? ["kern"] : []), ...AREAS.filter((a) => kind in mods[a]!)];
      expect(owners, kind).toEqual([area]);
      expect(typeof (await handlerFor(kind as keyof typeof AREA_OF)), kind).toBe("function");
    }
    // keine Handler ohne Eintrag in AREA_OF
    for (const a of AREAS) for (const kind of Object.keys(mods[a]!)) expect(AREA_OF[kind as keyof typeof AREA_OF], kind).toBe(a);
  });

  it("der Kern und der übrige Code laden Bereichsmodule nur dynamisch (sonst lägen sie wieder im Abgleich-Chunk)", () => {
    const statisch = /^\s*import\s[^;]*from\s+"\.\/exec-(mail|termine|dateien|planner|teams)"/m;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".ts") || f.endsWith(".test.ts")) continue;
      const text = readFileSync(join(dir, f), "utf8");
      if (f.startsWith("exec-")) continue;
      expect(statisch.test(text), f).toBe(false);
    }
    // Bereiche untereinander nur über den Lader (handlerFor), nie direkt
    for (const a of AREAS) expect(statisch.test(readFileSync(join(dir, `exec-${a}.ts`), "utf8")), `exec-${a}.ts`).toBe(false);
  });

  it("Bereichsmodul nicht ladbar: Auftrag später erneut, nicht verworfen", async () => {
    vi.resetModules();
    vi.doMock("./exec-teams", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { executeOp: frisch } = await import("./exec");
    const r = await frisch({ key: "chat.rename:c1", kind: "chat.rename", ref: "c1" } as never, {} as ExecContext);
    expect(r.status).toBe("retry");
    vi.doUnmock("./exec-teams");
    vi.resetModules();
  });

  it("Handler, die andere Arten aufrufen, gehen über den Lader", () => {
    for (const f of ["exec.ts", ...AREAS.map((a) => `exec-${a}.ts`)]) expect(/\bHANDLERS\["/.test(readFileSync(join(dir, f), "utf8")), f).toBe(false);
  });
});

