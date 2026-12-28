// #335: Zustand aus #334 → Ansicht „Ablagen“, je Lage aus Nutzersicht ein Fall. Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { aus334, lokalZustand, type Z334 } from "./aus334";
import { aktionen } from "./modell";
import type { AblageZustand } from "./schnittstelle";

const PFAD = "C:\\Users\\muster\\Contoso\\Projekte - Dokumente\\26-001 Beispielstraße";
const lokal = (patch: Partial<Z334["lokal"]> = {}): Z334["lokal"] => ({ pfad: PFAD, vorhanden: true, sync: "sync", passt: true, gewaehlt: false, ...patch });

function z(patch: Partial<Z334> = {}): Z334 {
  return { ablage: "root:p1", m365: { pfad: "Projekte/26-001", bibliothek: "Dokumente" }, lokal: lokal(), leseweg: { weg: "lokal", warum: "lokaler Ordner" }, vergleich: null, ...patch };
}

describe("lokaler Zustand aus #334", () => {
  it.each<[string, Partial<Z334["lokal"]>, string]>([
    ["synchronisiert", {}, "synced"],
    ["Ordner umbenannt (fehlt)", { vorhanden: false, grund: "Ordner fehlt" }, "missing"],
    ["nur Verknüpfung", { sync: "verknüpfung" }, "shortcut"],
    ["Verknüpfung zeigt woanders hin", { sync: "verknüpfung", passt: false, grund: "Verknüpfung zeigt woanders hin" }, "mismatch"],
    ["falsche Bibliothek", { passt: false, grund: "andere Bibliothek" }, "mismatch"],
    ["anderes Konto", { sync: "anderes Konto", passt: false, grund: "anderes Konto" }, "otherAccount"],
    ["nicht synchronisiert (nur online)", { pfad: null, vorhanden: null, sync: "keiner", passt: null }, "notSynced"],
    ["eigener Ordner (Netzlaufwerk)", { sync: "keiner", passt: null, gewaehlt: true }, "chosen"],
  ])("%s", (_name, patch, want) => {
    expect(lokalZustand(lokal(patch))).toBe(want);
  });
});

describe("Leseweg und Vergleich", () => {
  it("online gestellt ist fest, lokaler Ordner automatisch", () => {
    expect(aus334(z({ leseweg: { weg: "online", warum: "online gestellt" } }), true).liest).toEqual({ weg: "online", fest: "online" });
    expect(aus334(z(), true).liest).toEqual({ weg: "local" });
  });

  it("Vergleich als Summen; „Dateien fehlen in Bergwork“ → online lesen empfohlen", () => {
    const view = aus334(z({ vergleich: { at: 5, lokal: { ordner: 2, dateien: 1, darunter: 0 }, online: { ordner: 12, dateien: 4, darunter: 230 }, gross: true } }), true);
    expect(view.vergleich).toEqual({ lokal: 3, online: 246, gross: true, at: 5 });
    const a: AblageZustand = { id: "root:p1", art: "project", name: "26-001", m365: { kind: "sharepoint", site: "Projekte", library: "Dokumente", path: "Projekte/26-001", webUrl: "https://contoso.sharepoint.com/x", zustand: "ok" }, ...view };
    expect(aktionen(a, { lokal: true })).toMatchObject({ lage: "lokalUngleich", empfohlen: "online" });
  });

  it("Web/Handy: kein lokaler Teil", () => {
    expect(aus334(z({ leseweg: { weg: "online", warum: "kein Abgleich" } }), false).lokal).toBeNull();
  });
});
