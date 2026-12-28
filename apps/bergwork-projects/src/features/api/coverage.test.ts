// Alarm: kann die Oberfläche etwas ändern, das die Schnittstelle nicht kann? (coverage.ts)
import { beforeAll, describe, expect, it } from "vitest";
import { NOT_IN_API } from "./coverage";
import { apiOpsDe, apiOpsEn } from "../../i18n/api-ops";
import { OPS } from "./ops";

const SRC = new URL("../../", import.meta.url).pathname;
/** Node-Dateizugriff ohne @types/node (wie overfitting.test.ts) */
interface Fs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
}
let fs: Fs;
beforeAll(async () => {
  fs = (await import(/* @vite-ignore */ "node:" + "fs")) as unknown as Fs;
});
const join = (...p: string[]) => p.join("/").replace(/\/+/g, "/");
const readFileSync = (f: string, e: "utf8") => fs.readFileSync(f, e);

function files(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((n: string) => {
    const p = join(dir, n);
    return fs.statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

/** Funktionen, die die Oberfläche auf einem Entwurf aufruft: `name(d, …)` / `name(d)` */
function uiWrites(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const ui = [...files(join(SRC, "features")).filter((f) => !f.includes("/features/api/")), ...files(join(SRC, "shell"))];
  for (const f of ui) {
    for (const m of readFileSync(f, "utf8").matchAll(/\b([A-Za-z_]\w*)\(d[,)]/g)) {
      const set = out.get(m[1]!) ?? new Set<string>();
      set.add(f.slice(SRC.length));
      out.set(m[1]!, set);
    }
  }
  return out;
}

const apiSource = () => [join(SRC, "features/api/core.ts"), join(SRC, "features/api/ops.ts"), ...files(join(SRC, "features/api/ops"))].map((f) => readFileSync(f, "utf8")).join("\n");

describe("Schnittstelle deckt die Oberfläche ab", () => {
  it("jede Änderung der Oberfläche ist eine Operation oder hat einen Grund in coverage.ts", () => {
    const api = apiSource();
    const missing = [...uiWrites()].filter(([name]) => !new RegExp(`\\b${name}\\(`).test(api) && !(name in NOT_IN_API)).map(([name, where]) => `${name} (${[...where].join(", ")})`);
    expect(missing, "neue Schreibaktion der Oberfläche ohne Operation – in features/api/ops/<bereich>.ts ergänzen").toEqual([]);
  });

  it("coverage.ts bleibt aktuell: erledigte oder nicht mehr genutzte Einträge entfernen", () => {
    const api = apiSource();
    const writes = uiWrites();
    const stale = Object.keys(NOT_IN_API).filter((name) => !writes.has(name) || (NOT_IN_API[name]!.startsWith("todo") && new RegExp(`\\b${name}\\(`).test(api)));
    expect(stale).toEqual([]);
  });

  it("Texte der Operationen: Englisch wie Deutsch, jede Operation aus ops/ hat Titel und Beschreibung", () => {
    expect(Object.keys(apiOpsEn).sort()).toEqual(Object.keys(apiOpsDe).sort());
    const keys = new Set(Object.keys(apiOpsDe));
    const area = OPS.filter((o) => keys.has(`ops.${o.name}.t`) || keys.has(`ops.${o.name}.d`));
    for (const o of area) expect([o.name, keys.has(`ops.${o.name}.t`), keys.has(`ops.${o.name}.d`)]).toEqual([o.name, true, true]);
  });
});
