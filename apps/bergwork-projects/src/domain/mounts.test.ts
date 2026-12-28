// Ein Knoten je physischem Ort: Einhängepunkte aus den Orten (src-tauri/src/places.rs) und ihre Auflösung.
import { afterEach, describe, expect, it } from "vitest";
import { mountUnder, type RolePlace } from "./mounts";
import { lexicalPlaces, mountsFrom, setMounts } from "../platform/filesync-places";

const P = (id: string, place: string, prefix: string): RolePlace => ({ id, place, prefix });

afterEach(() => setMounts([]));

describe("Einhängepunkte", () => {
  it("verschachtelt: jede Rolle hängt an der nächsten äußeren desselben Orts", () => {
    const m = mountsFrom([P("p1", "x", "26-001 Neubau"), P("company", "x", ""), P("nas", "x", "26-001 Neubau/CAD"), P("other", "y", "")]);
    expect(m).toEqual([
      { outer: "company", rel: "26-001 Neubau", inner: "p1" },
      { outer: "p1", rel: "CAD", inner: "nas" },
    ]);
  });

  it("gleiche Stelle: die zweite (nach ID) zeigt auf die erste; andere Orte und Namenspräfixe hängen nicht ein", () => {
    expect(mountsFrom([P("b", "x", ""), P("a", "x", "")])).toEqual([{ outer: "a", rel: "", inner: "b" }]);
    expect(mountsFrom([P("p1", "x", "P1"), P("p10", "x", "P10")])).toEqual([]);
    expect(mountsFrom([P("p1", "x", ""), P("p2", "y", "")])).toEqual([]);
  });

  it("Pfade unter einem Einhängepunkt gehören der innersten Rolle (ohne Groß-/Kleinschreibung)", () => {
    setMounts(mountsFrom([P("company", "x", ""), P("p1", "x", "26-001 Neubau"), P("nas", "x", "26-001 Neubau/CAD")]));
    expect(mountUnder("company", "26-001 neubau/01_Eingang/plan.pdf")).toEqual({ inner: "p1", rest: "01_Eingang/plan.pdf" });
    expect(mountUnder("company", "26-001 Neubau")).toEqual({ inner: "p1", rest: "" });
    expect(mountUnder("company", "26-001 Neubau/CAD/a.dwg")).toEqual({ inner: "nas", rest: "a.dwg" });
    expect(mountUnder("company", "Vorlagen/x")).toBeNull();
    expect(mountUnder("company", "26-001 Neubau-alt/x")).toBeNull();
  });

  it("ohne Rust: Orte lexikalisch (Windows ohne Groß-/Kleinschreibung, Schrägstriche egal)", () => {
    const places = lexicalPlaces([
      ["company", "Z:\\Ablage"],
      ["p1", "z:/ablage/26-001 Neubau"],
      ["solo", "C:\\Daten"],
    ]);
    expect(mountsFrom(places)).toEqual([{ outer: "company", rel: "26-001 Neubau", inner: "p1" }]);
    expect(mountsFrom(lexicalPlaces([["a", "/srv/A"], ["b", "/srv/a/B"]], false))).toEqual([]);
  });
});
