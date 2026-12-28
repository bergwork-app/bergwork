// #278 (Rückmeldung 30.11.2026: die Schrift ist zu groß): die Notizen-Ansicht nutzte dieselben
// Klassennamen wie die Liste der Glocke (`.nt-title` = Seitentitel) – war sie einmal geladen, erbte die Glocke deren
// Schrift. Jede Klasse aus shell/notices.css gehört nur ihr.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
const OWN = join(__dirname, "notices.css");

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? cssFiles(p) : p.endsWith(".css") ? [p] : [];
  });
}

/** Klassen in Selektoren (ohne Zustände wie `is-gone`, gemeinsame `app-*` und die Themenklassen `hc-theme-*` an der Wurzel) */
const classes = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.([a-z][\w-]*)(?=[^{}]*\{)/g)].map((m) => m[1]!).filter((c) => !/^(is|has|app|ui|hc-theme)-/.test(c)));

describe("Glocke: eigene Klassennamen", () => {
  it("keine Klasse aus notices.css wird woanders gestaltet", () => {
    const own = classes(readFileSync(OWN, "utf8"));
    expect(own.size).toBeGreaterThan(5);
    const clashes: string[] = [];
    for (const f of cssFiles(SRC)) {
      if (f === OWN) continue;
      for (const c of classes(readFileSync(f, "utf8"))) if (own.has(c)) clashes.push(`${c} in ${f.slice(SRC.length + 1)}`);
    }
    expect(clashes).toEqual([]);
  });
});
