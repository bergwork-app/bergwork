// #331: Größen der Merklisten höchstens stündlich ins Protokoll (nur Namen und Anzahlen)
import { afterEach, describe, expect, it } from "vitest";
import { GROESSEN_MS, groessen, groessenProtokoll, groessenZuruecksetzen, meldeGroesse } from "./groessen";
import { onAppLog } from "./applog";

afterEach(() => groessenZuruecksetzen());

describe("Größen im Protokoll", () => {
  it("angemeldete Größen sortiert, scheiternde Quelle als ?, Abmelden entfernt", () => {
    const off = [meldeGroesse("zz.test", () => 3), meldeGroesse("aa.test", () => 7), meldeGroesse("mm.kaputt", () => { throw new Error("x"); })];
    const text = groessen();
    expect(text.indexOf("aa.test 7")).toBeLessThan(text.indexOf("zz.test 3"));
    expect(text).toContain("mm.kaputt ?");
    for (const f of off) f();
    expect(groessen()).not.toContain(".test");
    expect(groessen()).not.toContain("mm.kaputt");
  });

  it("erste Zeile sofort, danach höchstens einmal je Stunde", () => {
    const lines: string[] = [];
    const offLog = onAppLog((_level, text) => void (text.startsWith("[speicher] Größen") && lines.push(text)));
    const off = meldeGroesse("aa.test", () => 5);
    const t0 = 1_000_000;
    expect(groessenProtokoll(t0, { "zustand.mails": 916 })).toBe(true);
    expect(groessenProtokoll(t0 + 60_000)).toBe(false);
    expect(groessenProtokoll(t0 + GROESSEN_MS)).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("aa.test 5");
    expect(lines[0]).toContain("zustand.mails 916");
    off();
    offLog();
  });
});
