import { describe, expect, it } from "vitest";
import { accountPrefs } from "../../domain/account-prefs";
import { getTaskFilter, setTaskFilter } from "./filterStore";

describe("Aufgabenfilter je Gerät und Ansicht", () => {
  it("gilt nur für seine Ansicht, nicht übers Konto; ein älterer Kontowert (0.1.19) gilt nicht mehr und bleibt stehen", () => {
    accountPrefs().set("tasks:filter:company", { people: ["u-lukas"] });
    expect(getTaskFilter("company")).toBeUndefined();
    setTaskFilter("company", { people: ["u-jana"], due: "all", colors: [] });
    expect(getTaskFilter("company")).toEqual({ people: ["u-jana"], due: "all", colors: [] });
    expect(getTaskFilter("personal")).toBeUndefined();
    expect(getTaskFilter("project")).toBeUndefined();
    // Kontowert unverändert (nichts überschrieben), aber ohne Wirkung
    expect(accountPrefs().get("tasks:filter:company")).toEqual({ people: ["u-lukas"] });
    // derselbe Stand liefert dasselbe Objekt (kein Neuzeichnen ohne Änderung)
    expect(getTaskFilter("company")).toBe(getTaskFilter("company"));
  });
});
