// Zusammenführen der Firmen-Einrichtung je Einstellung (Prüfung Übernahme 21.11.2026)
import { describe, expect, it } from "vitest";
import { describeChanges, mergeSetupDoc } from "./setup-merge";

const tpl = (id: string, name: string) => ({ id, name });
const base = { format: 1, company: { name: "Kerbler" }, setup: { numberScheme: "", projectDepth: 0, steward: { id: "u-f", name: "Florian", via: "setup" }, history: [{ at: "2026-11-20", action: "created", by: { id: "u-f" } }], automations: [{ id: "a1", manifest: { name: "Eins" } }] }, templates: [tpl("t1", "Leer"), tpl("t2", "Neubau")] };
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("mergeSetupDoc", () => {
  it("Übernahme gewinnt: Verwalter + Protokoll eingesetzt, Änderungen des bisherigen Verwalters bleiben", () => {
    const remote = clone(base);
    remote.setup.numberScheme = "JJ-###";
    const local = clone(base);
    local.setup.steward = { id: "u-m", name: "Martin", via: "takeover" };
    local.setup.history.push({ at: "2026-11-21", action: "takeover", by: { id: "u-m" } });
    const { doc, dropped } = mergeSetupDoc({ remote, local, base: { setup: base.setup }, fields: { setup: local.setup }, takeover: true });
    const setup = doc.setup as typeof base.setup;
    expect(setup.steward).toMatchObject({ id: "u-m", via: "takeover" });
    expect(setup.numberScheme).toBe("JJ-###");
    expect(setup.history.map((h) => h.action)).toEqual(["created", "takeover"]);
    expect(dropped.items).toEqual([]);
  });

  it("Vorlagen und Automationen je ID; gleiche Vorlage von beiden geändert → frühere Fassung bleibt, Hinweis", () => {
    const remote = clone(base);
    remote.templates[0] = tpl("t1", "Leer (Florian)");
    const local = clone(base);
    local.templates[0] = tpl("t1", "Leer (Martin)");
    local.templates[1] = tpl("t2", "Neubau groß");
    local.templates.push(tpl("t3", "Brücke"));
    local.setup.automations = [{ id: "a1", manifest: { name: "Eins" } }, { id: "a2", manifest: { name: "Zwei" } }];
    const { doc, dropped } = mergeSetupDoc({ remote, local, base: { templates: base.templates, setup: base.setup }, fields: { templates: local.templates, setup: local.setup }, takeover: false });
    expect((doc.templates as { name: string }[]).map((x) => x.name)).toEqual(["Leer (Florian)", "Neubau groß", "Brücke"]);
    expect(((doc.setup as typeof base.setup).automations ?? []).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(dropped.items).toEqual(["Vorlage „Leer (Martin)“"]);
  });

  it("describeChanges: Alltagsnamen statt Schlüssel, Werte für „Anzeigen/Kopieren“", () => {
    const next = { ...clone(base.setup), numberScheme: "ZZ-###", modules: { time: false } };
    const out = describeChanges({ setup: base.setup }, { setup: next });
    expect(out.items).toEqual(["Projektnummern", "Module"]);
    expect(out.detail).toContain("Projektnummern: ZZ-###");
  });
});
