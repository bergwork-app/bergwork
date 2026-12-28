// #356: Freigabe der Außenwirkung gilt genau für eine Aktion – Eintrag, Art, Personen; der nächste Abgleich nimmt sie.
import { afterEach, describe, expect, it } from "vitest";
import { aussenFreigeben, deckenFreigaben, FREIGABE_MS, nimmAussenFreigaben, vergissAussenFreigaben } from "./aussen-freigabe";

afterEach(() => vergissAussenFreigaben());
const A = { art: "assign", email: "a@contoso.example", ref: "u-a" };
const B = { art: "assign", email: "b@contoso.example", ref: "u-b" };

describe("Freigabe der Außenwirkung (#356)", () => {
  it("an Aufgabe, Art und Person gebunden", () => {
    aussenFreigeben("t1", { art: "assign", an: ["u-a"] });
    const frei = nimmAussenFreigaben();
    expect(deckenFreigaben(frei, ["t1"], [A])).toBe(true);
    expect(deckenFreigaben(frei, ["t1"], [B])).toBe(false);
    expect(deckenFreigaben(frei, ["t1"], [A, B])).toBe(false);
    expect(deckenFreigaben(frei, ["t2"], [A])).toBe(false);
    expect(deckenFreigaben(frei, ["t1"], [{ ...A, art: "invite" }])).toBe(false);
  });

  it("einmalig: der nächste Abgleich nimmt alle, benutzt oder nicht", () => {
    aussenFreigeben("t1", { art: "assign", an: ["u-a"] });
    expect(deckenFreigaben(nimmAussenFreigaben(), ["t1"], [A])).toBe(true);
    expect(deckenFreigaben(nimmAussenFreigaben(), ["t1"], [A])).toBe(false);
  });

  it("mehrere Personen derselben Aktion; ohne Bindung (Knopf mit sichtbaren Empfängern) alles dieser Änderung", () => {
    aussenFreigeben("t1", { art: "assign", an: ["u-a"] });
    aussenFreigeben("t1", { art: "assign", an: ["u-b"] });
    aussenFreigeben("ev1");
    const frei = nimmAussenFreigaben();
    expect(deckenFreigaben(frei, ["t1"], [A, B])).toBe(true);
    expect(deckenFreigaben(frei, ["ev1"], [{ art: "invite", email: "x@kunde.example" }])).toBe(true);
  });

  it("zu alt: zählt nicht", () => {
    aussenFreigeben("t1", { art: "assign", an: ["u-a"] });
    expect(deckenFreigaben(nimmAussenFreigaben(Date.now() + FREIGABE_MS), ["t1"], [A])).toBe(false);
  });
});
