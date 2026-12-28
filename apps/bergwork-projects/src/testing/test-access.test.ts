// #254: Prüfungen im Browser holen Module der App über den Testzugang (module-loader.ts), nie über Quelldateien des
// Entwicklungsservers – die gibt es im gebauten Stand nicht, die Prüfung liefe dort nicht (docs/RELEASE.md §9).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { load } from "./module-loader";

const testsDir = path.resolve(__dirname, "../../tests");
const files = fs.readdirSync(testsDir).filter((f) => f.endsWith(".ts"));

describe("Testzugang über die App (#254)", () => {
  it("keine Prüfung lädt Quelldateien im Browser (`/projects/src/…`, `${location.pathname}src/…`)", () => {
    const hits: string[] = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(testsDir, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        if (/import\(\s*["'`][^"'`]*\/projects\/src\/|import\([^)]*location\.pathname\}src\//.test(line)) hits.push(`${f}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it("jedes in Prüfungen genannte Modul kennt der Testzugang", async () => {
    const names = new Set<string>();
    for (const f of files) for (const m of fs.readFileSync(path.join(testsDir, f), "utf8").matchAll(/__bergworkMod\("([^"]+)"\)/g)) names.add(m[1]!);
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) await expect(load(name).then(() => "ok"), name).resolves.toBe("ok");
    await expect(load("gibt/es/nicht")).rejects.toThrow(/unbekannt/);
  });
});
