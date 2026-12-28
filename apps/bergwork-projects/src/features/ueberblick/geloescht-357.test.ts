// #357: Projektordner in Microsoft 365 gelöscht – dieselbe Lage wie #356 („Fehlt in Microsoft 365“), aber als „gelöscht“
// erkennbar und mit den drei Auswegen: „Wiederherstellen“ (empfohlen, nichts geht verloren), „Neu anlegen“,
// „Archivieren“. Eine Zeile unter „Zu beheben“, ein Knopf. Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { aktionen, lage } from "../ablagen/modell";
import type { AblageZustand } from "../ablagen/schnittstelle";
import { kopf, type Dienst, type DienstId, type KopfInput } from "./modell";

const NOW = new Date(2026, 11, 18, 16, 36, 0).getTime();
const MIN = 60_000;
const PC = { lokal: true };
const WEB = { lokal: false };
const M365 = { kind: "sharepoint" as const, site: "Unternehmen", library: "Dokumente", path: "Projekte/26-1", webUrl: "https://contoso.sharepoint.com/sites/Unternehmen/Dokumente/Projekte/26-1", zustand: "ok" as const };
const projekt = (patch: Partial<AblageZustand> = {}): AblageZustand => ({ id: "root:p1", art: "project", name: "26-001 Beispielweg 1", projectId: "p1", m365: M365, lokal: { zustand: "synced", pfad: "C:\\Beispiel\\Projekte\\26-1" }, liest: { weg: "local" }, ...patch });
// Ordner gelöscht: lokal fehlt er auch (OneDrive nimmt ihn weg)
const geloescht = () => projekt({ m365: { ...M365, zustand: "missing", seit: NOW - 5 * MIN, geloescht: true }, lokal: { zustand: "missing", pfad: "C:\\Beispiel\\Projekte\\26-1", seit: NOW } });
const main = (): AblageZustand => ({ id: "main", art: "main", name: "Projekte › Dokumente", m365: { ...M365, path: "Projekte" }, lokal: { zustand: "notSynced" }, liest: { weg: "online", fix: true } });

const dienst = (id: DienstId): Dienst => ({ id, zustand: "ok", zahl: { n: 1 }, stunden: Array.from({ length: 24 }, () => ({ ok: 3, thr: 0, err: 0 })), fehlerStunde: 0, quellen: [] });
const DIENSTE = (["mail", "calendar", "teams", "planner", "onenote", "files"] as DienstId[]).map(dienst);
const input = (ablagen: AblageZustand[], env = PC): KopfInput => ({ now: NOW, ablagen: ablagen.map((a) => ({ ablage: a, aktionen: aktionen(a, env) })), dienste: DIENSTE, team: null, zuletzt: NOW });

describe("Projektordner in Microsoft 365 gelöscht (#357)", () => {
  it("Lage „Fehlt in Microsoft 365“, Auswege Wiederherstellen / Neu anlegen / Archivieren, auch am Handy", () => {
    for (const env of [PC, WEB]) {
      expect(lage(geloescht(), env)).toBe("fehltOnline");
      expect(aktionen(geloescht(), env)).toEqual({ lage: "fehltOnline", liste: ["papierkorb", "neuAnlegen", "archivieren"], empfohlen: "papierkorb" });
    }
    // nie angelegt (#353/#356): bleibt bei „Erneut versuchen“
    const nie = projekt({ m365: { ...M365, zustand: "missing", seit: NOW - 5 * MIN } });
    expect(aktionen(nie, PC).empfohlen).toBe("erneut");
    expect(aktionen(nie, PC).liste).not.toContain("neuAnlegen");
  });

  it("eine Zeile unter „Zu beheben“, Kopf nennt „gelöscht“, ein Knopf „Wiederherstellen“", () => {
    const k = kopf(input([main(), geloescht()]));
    expect(k.satz).toBe("Projektordner 26-001 Beispielweg 1 in Microsoft 365 gelöscht");
    expect(k.stufe).toBe("fehler");
    expect(k.zuBeheben).toHaveLength(1);
    const p = k.zuBeheben[0]!;
    expect(p).toMatchObject({ id: "ablage:root:p1", lage: "fehltOnline", titel: "Fehlt in Microsoft 365", ton: "bad", anzahl: 1 });
    expect(p.teile).toEqual(["26-001 Beispielweg 1", "Projektordner", "gelöscht", "seit 16:31"]);
    expect(p.knopf).toMatchObject({ art: "aktion", id: "papierkorb" });
    // nicht zusätzlich „Ordner fehlt auf diesem PC“
    expect(k.zuBeheben.filter((x) => x.lage === "ordnerFehlt")).toEqual([]);
  });
});
