// Draft-Helfer: prüfen an Rohwerten (keine Proxys für unberührte Einträge), Treffer bleiben bearbeitbar.

import { describe, expect, it } from "vitest";
import { isDraft } from "immer";
import { produce } from "../store/patches";
import { findIn, rawItems, where } from "./draft";

describe("Entwurfslisten", () => {
  const base = { items: Array.from({ length: 1000 }, (_, i) => ({ id: `i${i}`, n: i, sub: { k: i } })) };

  it("liest Rohwerte ohne neue Proxys und ändert nur die Treffer", () => {
    // (kein `expect` auf Entwürfen: die Prüfbibliothek würde sie durchlaufen)
    const seen = { rawIsList: true, untouched: true, touched: false };
    const { next } = produce(base, (d) => {
      d.items[3]!.n = -3; // schon angefasst: bleibt Entwurf
      const raw = rawItems(d.items);
      seen.rawIsList = raw === d.items;
      seen.untouched = isDraft(raw[5]);
      seen.touched = isDraft(raw[3]);
      for (const x of where(d.items, (x) => x.n % 250 === 0)) x.n += 1000;
      findIn(d.items, (x) => x.id === "i7")!.sub.k = -7;
      d.items = rawItems(d.items).filter((x) => x.id !== "i9");
    });
    expect(seen).toEqual({ rawIsList: false, untouched: false, touched: true });
    expect(next.items.length).toBe(999);
    expect(next.items[3]!.n).toBe(-3);
    expect(next.items.filter((x) => x.n >= 1000).map((x) => x.id)).toEqual(["i0", "i250", "i500", "i750"]);
    expect(next.items.find((x) => x.id === "i7")!.sub.k).toBe(-7);
    // unberührte Einträge geteilt, Ausgangsstand unverändert
    expect(next.items[1]).toBe(base.items[1]);
    expect(base.items[7]!.sub.k).toBe(7);
    expect(next.items.some((x) => isDraft(x))).toBe(false);
  });

  it("verhält sich außerhalb von Entwürfen wie filter/find", () => {
    expect(rawItems(base.items)).toBe(base.items);
    expect(where(base.items, (x) => x.n < 2)).toEqual(base.items.slice(0, 2));
    expect(findIn(base.items, (x) => x.id === "i2")).toBe(base.items[2]);
  });
});
