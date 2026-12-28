// #180 Strg K: alle Treffer erreichbar – je Gruppe die ersten (seit #246: 5) und „Alle n“, Filter mit Tab
import { describe, expect, it } from "vitest";
import { PER_KIND, countLabel, foldGroups, nextFilter } from "./paletteGroups";
import type { SearchKind } from "../domain/search";

const rows = (group: string, kind: SearchKind, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${kind}${i}`, group, kind }));

describe("#180 Gruppen in Strg K", () => {
  it("#246: je Gruppe die ersten 5, dahinter „Alle n“ mit der Art; kleine Gruppen unverändert", () => {
    expect(PER_KIND).toBe(5);
    const list = [{ id: "a-new", group: "Befehle" }, ...rows("Aufgaben", "task", 9), ...rows("Dateien", "file", 3), ...rows("In Dateiinhalten", "file", 12)];
    const { rows: out, overflow } = foldGroups(list);
    expect(out.filter((r) => "id" in r && r.group === "Aufgaben")).toHaveLength(5);
    expect(out[6]).toEqual({ more: "task", group: "Aufgaben" });
    expect(out.filter((r) => "id" in r && r.group === "Dateien")).toHaveLength(3);
    expect(out.at(-1)).toEqual({ more: "file", group: "In Dateiinhalten" });
    expect(out[0]).toEqual({ id: "a-new", group: "Befehle" });
    expect(overflow).toEqual(["task", "file"]);
  });

  it("genau 5 Treffer: kein „Alle n“; Zuletzt-Einträge zählen nicht", () => {
    expect(foldGroups(rows("Mails", "mail", 5)).rows).toHaveLength(5);
    const recent = Array.from({ length: 10 }, (_, i) => ({ id: `recent:${i}`, group: "Zuletzt", kind: "file" as const }));
    expect(foldGroups(recent).rows).toHaveLength(10);
  });

  it("Tab wechselt reihum durch die Arten, Umschalt+Tab zurück; Anzahl am Deckel mit +", () => {
    const kinds: SearchKind[] = ["project", "file", "mail"];
    expect(nextFilter(null, kinds)).toBe("project");
    expect(nextFilter("mail", kinds)).toBeNull();
    expect(nextFilter(null, kinds, true)).toBe("mail");
    expect(nextFilter("project", kinds, true)).toBeNull();
    expect(countLabel(137)).toBe("137");
    expect(countLabel(200)).toBe("200+");
  });
});
