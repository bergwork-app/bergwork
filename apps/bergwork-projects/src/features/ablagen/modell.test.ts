// #335: Lage, passende Aktionen und genau eine Empfehlung je Lage aus Nutzersicht (Tabelle in
// interne Notiz ablagen-ansicht-335). Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { aktionen, lage, zuBeheben, zusammenfassen } from "./modell";
import type { AblageZustand } from "./schnittstelle";

const PC = { lokal: true };
const WEB = { lokal: false };

function ablage(patch: Partial<AblageZustand> = {}): AblageZustand {
  return {
    id: "root:p1",
    art: "project",
    name: "26-001 Beispielstraße",
    m365: { kind: "sharepoint", site: "Projekte", library: "Dokumente", path: "Projekte/26-001 Beispielstraße", webUrl: "https://contoso.sharepoint.com/sites/Projekte/Dokumente/Projekte/26-001", zustand: "ok" },
    lokal: { zustand: "synced", pfad: "C:\\Users\\muster\\Contoso\\Projekte - Dokumente\\26-001 Beispielstraße" },
    liest: { weg: "local" },
    ...patch,
  };
}

describe("Lagen aus Nutzersicht", () => {
  it("alles gut: synchronisiert, liest lokal – keine Empfehlung, online lesen möglich", () => {
    const x = aktionen(ablage(), PC);
    expect(x.lage).toBe("ok");
    expect(x.empfohlen).toBeNull();
    expect(x.liste).toEqual(["einlesen", "online", "zuordnen"]);
  });

  it("„Dateien fehlen in Bergwork“: lokal fehlen Einträge, die online da sind → online lesen", () => {
    const x = aktionen(ablage({ vergleich: { lokal: 120, online: 134, gross: true, at: 1 } }), PC);
    expect(x.lage).toBe("lokalUngleich");
    expect(x.empfohlen).toBe("online");
  });

  it("liest online, lokal liegt mehr (OneDrive lädt nicht hoch) → lokal lesen", () => {
    const x = aktionen(ablage({ liest: { weg: "online", fest: "online" }, vergleich: { lokal: 40, online: 12, gross: true, at: 1 } }), PC);
    expect(x.lage).toBe("lokalUngleich");
    expect(x.empfohlen).toBe("lokal");
  });

  it("Abweichung, die beim Leseweg nichts vorenthält bzw. klein ist, ist keine Lage", () => {
    expect(lage(ablage({ vergleich: { lokal: 40, online: 12, gross: true, at: 1 } }), PC)).toBe("ok");
    expect(lage(ablage({ vergleich: { lokal: 120, online: 122, gross: false, at: 1 } }), PC)).toBe("ok");
  });

  it("Hauptablage: Leseweg gilt je Projektordner, dort kein Umschalten", () => {
    const x = aktionen(ablage({ art: "main", liest: { weg: "local", fix: true } }), PC);
    expect(x.liste).toEqual(["einlesen", "zuordnen"]);
  });

  it("„Bergwork legt Ordner falsch an“: lokaler Ordner gehört zu einer anderen Bibliothek → online lesen, Sync daneben", () => {
    const x = aktionen(ablage({ lokal: { zustand: "mismatch", pfad: "C:\\Users\\muster\\OneDrive\\Projekte", bildetAb: "OneDrive › Projekte" } }), PC);
    expect(x.lage).toBe("falscherOrt");
    expect(x.empfohlen).toBe("online");
    expect(x.liste).toContain("sync");
    expect(x.liste).toContain("zuordnen");
    // lokal lesen wird nicht angeboten: der Ordner passt nicht
    expect(x.liste).not.toContain("lokal");
  });

  it("„OneDrive synchronisiert die falsche Bibliothek“, Bergwork liest schon online → Sync-Link", () => {
    const x = aktionen(ablage({ lokal: { zustand: "mismatch", pfad: "D:\\Sync\\Andere" }, liest: { weg: "online", fest: "online" } }), PC);
    expect(x.lage).toBe("falscherOrt");
    expect(x.empfohlen).toBe("sync");
  });

  it("„nur eine Verknüpfung“ → In OneDrive synchronisieren", () => {
    const x = aktionen(ablage({ art: "main", lokal: { zustand: "shortcut", pfad: "C:\\Users\\muster\\OneDrive - Contoso\\Projekte - Dokumente" } }), PC);
    expect(x.lage).toBe("verknuepft");
    expect(x.empfohlen).toBe("sync");
  });

  it("„anderes Konto“ → online lesen; Sync-Link bietet das richtige Konto an", () => {
    const x = aktionen(ablage({ lokal: { zustand: "otherAccount", pfad: "C:\\Users\\muster\\Fremd\\Projekte", konto: "alt@example.com" } }), PC);
    expect(x.lage).toBe("anderesKonto");
    expect(x.empfohlen).toBe("online");
    expect(x.liste).toContain("sync");
  });

  it("„Ordner umbenannt“ (lokal fehlt) → Ordner zuordnen …", () => {
    const x = aktionen(ablage({ lokal: { zustand: "missing", pfad: "C:\\Projekte\\26-001 Beispielstraße", seit: 5 } }), PC);
    expect(x.lage).toBe("ordnerFehlt");
    expect(x.empfohlen).toBe("zuordnen");
    expect(x.liste).toEqual(["einlesen", "online", "zuordnen"]);
  });

  it("„nur online“ (hier nicht synchronisiert) ist kein Problem: keine Empfehlung, Sync und Zuordnen möglich", () => {
    const x = aktionen(ablage({ lokal: { zustand: "notSynced" }, liest: { weg: "online" } }), PC);
    expect(x.lage).toBe("nurOnline");
    expect(x.empfohlen).toBeNull();
    expect(x.liste).toEqual(["einlesen", "zuordnen", "sync"]);
  });

  it("„gedrosselt“: liest online, lokal da → lokal lesen; liest lokal → nichts zu tun", () => {
    const thr = { kind: "sharepoint" as const, site: "Projekte", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/x", zustand: "throttled" as const, bis: 99 };
    const online = aktionen(ablage({ m365: thr, liest: { weg: "online", fest: "online" } }), PC);
    expect(online.lage).toBe("gedrosselt");
    expect(online.empfohlen).toBe("lokal");
    const local = aktionen(ablage({ m365: thr }), PC);
    expect(local.lage).toBe("gedrosselt");
    expect(local.empfohlen).toBeNull();
  });

  it("„nicht lesbar“: lokal lesbar → lokal lesen, sonst im Browser öffnen", () => {
    const blocked = { kind: "sharepoint" as const, site: "Projekte", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/x", zustand: "blocked" as const, code: "403", seit: 1 };
    expect(aktionen(ablage({ m365: blocked, liest: { weg: "online", fest: "online" } }), PC).empfohlen).toBe("lokal");
    const ohne = aktionen(ablage({ m365: blocked, lokal: { zustand: "notSynced" }, liest: { weg: "online" } }), PC);
    expect(ohne.lage).toBe("nichtLesbar");
    expect(ohne.empfohlen).toBe("browser");
  });
});

describe("Web und Handy: nur Microsoft 365", () => {
  it("nichts Lokales: nur neu einlesen, lokale Zustände zählen nicht", () => {
    const x = aktionen(ablage({ lokal: null, liest: { weg: "online" } }), WEB);
    expect(x.lage).toBe("ok");
    expect(x.liste).toEqual(["einlesen"]);
    // auch ein gemeldeter lokaler Zustand wird im Web nicht gezeigt
    expect(lage(ablage({ lokal: { zustand: "missing" }, liest: { weg: "online" } }), WEB)).toBe("ok");
  });

  it("gedrosselt bzw. nicht lesbar bleiben sichtbar", () => {
    const m = { kind: "sharepoint" as const, site: "Projekte", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/x" };
    expect(aktionen(ablage({ m365: { ...m, zustand: "throttled" }, lokal: null, liest: { weg: "online" } }), WEB)).toMatchObject({ lage: "gedrosselt", empfohlen: null });
    expect(aktionen(ablage({ m365: { ...m, zustand: "blocked" }, lokal: null, liest: { weg: "online" } }), WEB)).toMatchObject({ lage: "nichtLesbar", empfohlen: "browser" });
  });
});

describe("Reihenfolge und Zusammenfassung", () => {
  it("„Zu beheben“: schlechteste Lage zuerst, Hauptablage vor Projektordnern; ok und nur online fehlen", () => {
    const list = [
      ablage({ id: "a", name: "B", lokal: { zustand: "shortcut" } }),
      ablage({ id: "b", name: "A", lokal: { zustand: "missing" } }),
      ablage({ id: "c", name: "Hauptablage", art: "main", lokal: { zustand: "missing" } }),
      ablage({ id: "d", name: "C" }),
      ablage({ id: "e", name: "D", lokal: { zustand: "notSynced" }, liest: { weg: "online" } }),
    ];
    expect(zuBeheben(list, PC).map((x) => x.ablage.id)).toEqual(["c", "b", "a"]);
  });

  it("Projektordner: Zahl je Lage, Probleme einzeln", () => {
    const list = [ablage({ id: "1" }), ablage({ id: "2" }), ablage({ id: "3", name: "Z", lokal: { zustand: "missing" } }), ablage({ id: "4", lokal: { zustand: "notSynced" }, liest: { weg: "online" } })];
    const z = zusammenfassen(list, PC);
    expect(Object.fromEntries(z.anzahl)).toEqual({ ok: 2, ordnerFehlt: 1, nurOnline: 1 });
    expect(z.probleme.map((p) => p.ablage.id)).toEqual(["3"]);
  });
});

describe("Hauptablage neu eingehängt (#355)", () => {
  const haupt = (lokal: AblageZustand["lokal"]) => ablage({ id: "main", art: "main", name: "Projekte › Dokumente", m365: { kind: "sharepoint", site: "Projekte", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/sites/Projekte/Dokumente", zustand: "ok" }, lokal, liest: { weg: "online", fix: true } });

  it("früher hier synchronisiert, OneDrive führt sie nicht mehr: „Ordner fehlt“ mit „In OneDrive synchronisieren“", () => {
    const x = aktionen(haupt({ zustand: "notSynced", pfad: "C:\\Users\\muster\\Contoso\\Projekte - Dokumente", seit: 1 }), PC);
    expect(x.lage).toBe("ordnerFehlt");
    expect(x.empfohlen).toBe("sync");
    expect(zuBeheben([haupt({ zustand: "notSynced", seit: 1 })], PC).map((z) => z.aktionen.empfohlen)).toEqual(["sync"]);
  });

  it("nie hier synchronisiert: nur online, nichts zu beheben", () => {
    expect(aktionen(haupt({ zustand: "notSynced" }), PC).lage).toBe("nurOnline");
    expect(zuBeheben([haupt({ zustand: "notSynced" })], PC)).toEqual([]);
  });

  it("Ordner der Hauptablage gelöscht (Eintrag besteht): „Ordner fehlt“ mit „Ordner zuordnen …“", () => {
    const x = aktionen(haupt({ zustand: "missing", pfad: "C:\\P", seit: 1 }), PC);
    expect([x.lage, x.empfohlen]).toEqual(["ordnerFehlt", "zuordnen"]);
  });
});
