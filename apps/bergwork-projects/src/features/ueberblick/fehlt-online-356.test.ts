// #356 (Folge von #353): Ein Projektordner, der in Microsoft 365 fehlt (Hinweis „Projektordner fehlt“), ist im Überblick
// eine eigene Lage „Fehlt in Microsoft 365“ – nicht „nicht lesbar“, nicht „Alles aktuell“. Unter „Zu beheben“ steht eine
// Zeile mit genau einem Knopf („Erneut versuchen“); ab vier Projektordnern eine Sammelzeile; ist die Hauptablage in
// Microsoft 365 selbst nicht lesbar, zählt ihre Zeile die Projektordner mit (#355: nicht doppelt). Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { aktionen, lage } from "../ablagen/modell";
import type { AblageZustand } from "../ablagen/schnittstelle";
import { kopf, type Dienst, type DienstId, type KopfInput } from "./modell";

const NOW = new Date(2026, 11, 18, 16, 36, 0).getTime();
const MIN = 60_000;
const PC = { lokal: true };
const WEB = { lokal: false };

function ablage(patch: Partial<AblageZustand> = {}): AblageZustand {
  return {
    id: "company",
    art: "company",
    name: "Unternehmen",
    m365: { kind: "sharepoint", site: "Unternehmen", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/sites/Unternehmen/Dokumente", zustand: "ok" },
    lokal: { zustand: "synced", pfad: "D:\\Büro\\Unternehmen" },
    liest: { weg: "local" },
    ...patch,
  };
}
const main = (patch: Partial<AblageZustand> = {}) => ablage({ id: "main", art: "main", name: "Projekte › Dokumente", lokal: { zustand: "notSynced" }, liest: { weg: "online", fix: true }, ...patch });
const projekt = (i: number, patch: Partial<AblageZustand> = {}) => ablage({ id: `root:p${i}`, art: "project", name: `26-${String(i).padStart(3, "0")} Beispielweg ${i}`, projectId: `p${i}`, lokal: { zustand: "synced", pfad: `C:\\Beispiel\\Projekte\\26-${i}` }, ...patch });
const M365 = ablage().m365!;
const fehlt = (i: number, patch: Partial<AblageZustand> = {}) => projekt(i, { m365: { ...M365, path: `Projekte/26-${i}`, zustand: "missing", seit: NOW - 5 * MIN }, liest: { weg: "online" }, ...patch });
const mit = (list: AblageZustand[], env = PC) => list.map((a) => ({ ablage: a, aktionen: aktionen(a, env) }));

const dienst = (id: DienstId): Dienst => ({ id, zustand: "ok", zahl: { n: 1 }, stunden: Array.from({ length: 24 }, () => ({ ok: 3, thr: 0, err: 0 })), fehlerStunde: 0, quellen: [] });
const DIENSTE = (["mail", "calendar", "teams", "planner", "onenote", "files"] as DienstId[]).map(dienst);
const input = (ablagen: AblageZustand[], env = PC): KopfInput => ({ now: NOW, ablagen: mit(ablagen, env), dienste: DIENSTE, team: null, zuletzt: NOW });

describe("Projektordner fehlt in Microsoft 365 (#356)", () => {
  it("eigene Lage vor allen anderen, ein Knopf „Erneut versuchen“, auch ohne lokale Ablagen", () => {
    const a = fehlt(1, { lokal: { zustand: "missing", pfad: "C:\\Beispiel\\Projekte\\26-1", seit: NOW } });
    for (const env of [PC, WEB]) {
      expect(lage(a, env)).toBe("fehltOnline");
      const x = aktionen(a, env);
      expect(x.empfohlen).toBe("erneut");
      // online lesen, neu einlesen: nichts da, was sich lesen ließe
      expect(x.liste).not.toContain("online");
    }
  });

  it("ein Projektordner: Kopf nicht „Alles aktuell“, eine Zeile unter „Zu beheben“ mit einem Knopf", () => {
    const k = kopf(input([main(), projekt(2), fehlt(1), ablage()]));
    expect(k.satz).not.toBe("Alles aktuell");
    expect(k.satz).toBe("Projektordner 26-001 Beispielweg 1 fehlt in Microsoft 365");
    expect(k.unterzeile).toBe("Seit 16:31 · sonst alles aktuell");
    expect(k.stufe).toBe("fehler");
    expect(k.bereiche.find((b) => b.id === "ablagen")).toMatchObject({ stufe: "fehler", wort: "1 zu beheben" });
    expect(k.zuBeheben).toHaveLength(1);
    const p = k.zuBeheben[0]!;
    expect(p).toMatchObject({ id: "ablage:root:p1", lage: "fehltOnline", titel: "Fehlt in Microsoft 365", ton: "bad", anzahl: 1 });
    expect(p.teile).toEqual(["26-001 Beispielweg 1", "Projektordner", "seit 16:31"]);
    expect(p.knopf).toMatchObject({ art: "aktion", id: "erneut" });
    expect(p.knopf?.art === "aktion" && p.knopf.ablage.id).toBe("root:p1");
    // Sprungziel des Hinweises „Im Überblick zeigen“
    expect(p.ablagen).toContain("root:p1");
  });

  it("am Handy dieselbe Zeile", () => {
    const k = kopf(input([main(), fehlt(1)], WEB));
    expect(k.zuBeheben.map((p) => [p.id, p.knopf?.art === "aktion" ? p.knopf.id : null])).toEqual([["ablage:root:p1", "erneut"]]);
  });

  it("ab vier Projektordnern eine Sammelzeile mit einem Knopf für alle", () => {
    const k = kopf(input([main(), fehlt(1), fehlt(2), fehlt(3), fehlt(4), fehlt(5), projekt(6)]));
    expect(k.zuBeheben).toHaveLength(1);
    const p = k.zuBeheben[0]!;
    expect(p).toMatchObject({ id: "gruppe:fehltOnline", anzahl: 5, satz: "5 Projektordner fehlen in Microsoft 365" });
    expect(k.satz).toBe("5 Projektordner fehlen in Microsoft 365");
    expect(p.knopf?.art === "aktion" && [p.knopf.ablage.id, p.knopf.id]).toEqual(["main", "erneut"]);
    expect(p.ablagen).toEqual(["root:p1", "root:p2", "root:p3", "root:p4", "root:p5"]);
  });

  it("Hauptablage in Microsoft 365 nicht lesbar: ihre Zeile zählt die fehlenden Projektordner mit, keine zweite Zeile", () => {
    const m = main({ m365: { ...M365, zustand: "blocked", seit: NOW - 10 * MIN, code: "403" } });
    const k = kopf(input([m, fehlt(1), fehlt(2), projekt(3)]));
    expect(k.zuBeheben.map((p) => p.id)).toEqual(["ablage:main"]);
    const p = k.zuBeheben[0]!;
    expect(p.teile).toContain("2 Projektordner");
    expect(p.ablagen).toEqual(["main", "root:p1", "root:p2"]);
  });

  it("Hauptablage mit anderer Lage (#355, fehlt auf diesem PC) deckt sie nicht: eigene Zeile bleibt", () => {
    const m = main({ lokal: { zustand: "missing", pfad: "C:\\Beispiel\\Projekte", seit: NOW - MIN } });
    const k = kopf(input([m, fehlt(1)]));
    expect(k.zuBeheben.map((p) => p.id)).toEqual(["ablage:root:p1", "ablage:main"]);
  });
});
