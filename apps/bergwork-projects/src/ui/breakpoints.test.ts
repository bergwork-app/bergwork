// #320: ein Umbruch für die Handy-Darstellung (packages/ui-bergwork/schliff/breakpoints.ts) statt fester Breiten in
// CSS und TypeScript. Desktop (Maus) erst unter 560 px, Touch wie bisher bis 760 px.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PHONE_MEDIA, RAIL_MEDIA, expandMedia } from "@bergwork/schliff/breakpoints";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : [p];
  });

describe("Umbrüche (#320)", () => {
  it("Handy: Touch bis 760 px, Desktop bis 559 px; Symbolleiste bis 1023 px", () => {
    expect(PHONE_MEDIA).toBe("(max-width: 760px) and (pointer: coarse), (max-width: 559px)");
    expect(RAIL_MEDIA).toBe("(max-width: 1023px)");
  });
  it("@media (--phone) wird ausgeschrieben, auch in Verbindung und Liste", () => {
    expect(expandMedia("(--phone)")).toBe(PHONE_MEDIA);
    expect(expandMedia("(--phone) and (pointer: coarse)")).toBe("(max-width: 760px) and (pointer: coarse) and (pointer: coarse), (max-width: 559px) and (pointer: coarse)");
    expect(expandMedia("(--rail), print")).toBe("(max-width: 1023px), print");
    expect(expandMedia("(prefers-reduced-motion: reduce)")).toBe("(prefers-reduced-motion: reduce)");
    expect(() => expandMedia("(--handy)")).toThrow();
    expect(() => expandMedia("not (--phone)")).toThrow();
  });
  it("keine feste Handy-Breite mehr in CSS und Code", () => {
    const roots = [join(__dirname, ".."), join(__dirname, "../../../../packages/ui-bergwork/schliff")];
    const hits: string[] = [];
    for (const root of roots)
      for (const f of walk(root)) {
        if (!/\.(css|tsx?)$/.test(f) || f.endsWith(".test.ts") || f.endsWith("breakpoints.ts")) continue;
        const text = readFileSync(f, "utf8");
        // @media mit 760/761 px bzw. matchMedia mit fester Breite – Container-Abfragen (@container) sind Inhaltsbreiten
        for (const m of text.matchAll(/@media[^{]*\b76[01]px|matchMedia\(\s*["'`][^"'`]*\b76[01]px/g)) hits.push(`${f}: ${m[0]}`);
      }
    expect(hits).toEqual([]);
  });
});
