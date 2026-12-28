import { describe, expect, it } from "vitest";
import { BERICHT_LEBENSZEICHEN_MS, BERICHT_MIN_ABSTAND_MS, berichtFaellig, berichtSig, parseBericht, type GeraeteBericht } from "./geraete-bericht";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function bericht(p: Partial<GeraeteBericht> & { geraet: string }): GeraeteBericht {
  return { format: 1, person: { aad: `aad-${p.geraet}`, name: p.geraet }, seen: iso(NOW - 60_000), drossel: false, ausweich24h: 0, angelegt: { n24h: 0 }, ablagen: [{ id: "main", art: "main", lokal: "sync", liest: "lokal" }], ...p };
}

describe("Gerätebericht: Datei", () => {
  it("liest nur die bekannte Bauart; Kaputtes fällt einzeln weg", () => {
    expect(parseBericht(null)).toBeNull();
    expect(parseBericht({ format: 2, geraet: "g", person: { aad: "a" }, seen: iso(NOW) })).toBeNull();
    expect(parseBericht({ format: 1, geraet: "g", person: { aad: "a" }, seen: "gestern" })).toBeNull();
    const b = parseBericht({ format: 1, geraet: "g", person: { aad: "a", name: "Anna" }, seen: iso(NOW), drossel: true, ausweich24h: 3, angelegt: { n24h: 2, zuletzt: iso(NOW) }, ablagen: [{ id: "main", art: "main", lokal: "passt nicht", liest: "online", vergleich: { lokal: 3, online: 9, gross: true } }, { id: "x", art: "main", lokal: "irgendwas", liest: "lokal" }, "kaputt", { id: "y", art: "project", lokal: null, liest: "online", ausweich: -1 }] })!;
    expect(b.ablagen.map((a) => a.id)).toEqual(["main", "y"]);
    expect(b.ablagen[0]!.vergleich).toEqual({ lokal: 3, online: 9, gross: true });
    expect(b.ablagen[1]!.ausweich).toBeUndefined();
    expect(b).toMatchObject({ drossel: true, ausweich24h: 3, angelegt: { n24h: 2 } });
  });

  it("schreibt nur bei Änderung, höchstens alle 30 min, sonst einmal am Tag", () => {
    const b = bericht({ geraet: "g" });
    const sig = berichtSig(b);
    expect(berichtFaellig(null, sig, NOW)).toBe(true);
    expect(berichtFaellig({ sig, at: NOW }, sig, NOW + 60 * 60_000)).toBe(false);
    expect(berichtFaellig({ sig, at: NOW }, sig, NOW + BERICHT_LEBENSZEICHEN_MS)).toBe(true);
    expect(berichtFaellig({ sig, at: NOW }, "anders", NOW + BERICHT_MIN_ABSTAND_MS - 1)).toBe(false);
    expect(berichtFaellig({ sig, at: NOW }, "anders", NOW + BERICHT_MIN_ABSTAND_MS)).toBe(true);
    // Reihenfolge der Ablagen egal
    const c = { ...b, ablagen: [...b.ablagen, { id: "a", art: "project" as const, lokal: "sync" as const, liest: "lokal" as const }] };
    expect(berichtSig(c)).toBe(berichtSig({ ...c, ablagen: [...c.ablagen].reverse() }));
  });
});
