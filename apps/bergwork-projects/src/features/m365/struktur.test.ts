// Strukturmodell der Übersicht „Microsoft 365“ (#329) aus den Beispieldaten der App: jeder Zustand (synchronisiert, nur
// online, fehlt lokal, nicht lesbar, gedrosselt), Pausen des Abgleichs, Anfragen je Knoten, viele Projektordner
// zusammengefasst mit Problemen zuerst, Filter je Knoten.
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { FileRoot, Project, State } from "../../domain/types";
import { kennung, type Anfrage, type Zaehler } from "../../graph/anfragen";
import { alleKnoten, bereichDerPause, EINZELN_MAX, passt, struktur, type Knoten, type StrukturInput } from "./struktur";

const NOW = Date.UTC(2026, 11, 17, 10, 30, 0);
const MAIN_DRIVE = "b!hauptablage-drive";
const HOUR = 3_600_000;

function base(): State {
  const s = seed();
  s.setup!.projectsStorage = { ...s.setup!.projectsStorage, driveId: MAIN_DRIVE, itemId: "root-item", crumbs: ["Projekte", "Dokumente"] };
  s.setup!.teamId = "team-1";
  s.graph = { pending: 0, account: { name: "Alex", email: "alex.weber@kerbler-vermessung.example", tenantId: "t" }, lastSync: new Date(NOW - 60_000).toISOString(), calendarAccess: { "u-jana": "edit", "u-lukas": "denied" } };
  return s;
}

function input(s: State, over: Partial<StrukturInput> = {}): StrukturInput {
  return { state: s, now: NOW, native: true, pauses: [], limited: [], synced: new Set(), online: new Set(), missing: new Map(), mainLocal: true, anfragen: [], zaehler: [], ...over };
}

const find = (k: Knoten, id: string) => alleKnoten(k).find((x) => x.id === id)!;
const req = (over: Partial<Anfrage>): Anfrage => ({ at: NOW - 1000, m: "GET", tpl: "/x", area: "mail", s: 200, ms: 50, thr: false, w: false, ...over });

describe("Strukturmodell", () => {
  it("Konto → Postfächer, Kalender, Teams, Planner, OneNote, Ablagen", () => {
    const k = struktur(input(base()));
    expect(k.art).toBe("account");
    expect(k.kinder!.map((x) => x.art)).toEqual(["mailboxes", "calendars", "teams", "planner", "onenote", "storages"]);
    const mb = find(k, "mailboxes").kinder!;
    expect(mb.map((x) => x.art)).toEqual(["mailbox", "companyMailbox"]);
    expect(find(k, "calendars").kinder!.map((x) => x.art)).toEqual(["ownCalendar", "colleagueCalendar", "colleagueCalendar"]);
    expect(find(k, "storages").kinder!.map((x) => x.art)).toContain("mainStorage");
    expect(find(k, "mainStorage").name).toBe("Projekte › Dokumente");
  });

  it("je Ablage: synchronisiert, nur online, fehlt lokal (seit), nicht lesbar (seit), gedrosselt (bis)", () => {
    const s = base();
    const roots = s.fileRoots.filter((r) => r.kind === "project");
    const [sync, online, fehlt, gesperrt, gedrosselt] = roots as [FileRoot, FileRoot, FileRoot, FileRoot, FileRoot];
    const unlesbar = new Date(NOW - 2 * 86_400_000).toISOString();
    gesperrt.graph = { id: "g", extra: { driveId: MAIN_DRIVE, unlesbarSeit: unlesbar } };
    const k = struktur(
      input(s, {
        synced: new Set([sync.id]),
        online: new Set([online.id]),
        missing: new Map([[fehlt.id, NOW - 5 * 60_000]]),
        pauses: [{ name: `files:${gedrosselt.id}`, until: NOW + 90_000, status: 429, fails: 1 }],
      }),
    );
    const z = (r: FileRoot) => find(k, `project:${r.id}`);
    expect(z(sync).zustand).toBe("synced");
    expect(z(online).zustand).toBe("online");
    expect(z(fehlt)).toMatchObject({ zustand: "missing", seit: NOW - 5 * 60_000 });
    expect(z(gesperrt)).toMatchObject({ zustand: "blocked", seit: Date.parse(unlesbar) });
    expect(z(gedrosselt)).toMatchObject({ zustand: "throttled", bis: NOW + 90_000 });
    // Probleme zählen bis oben
    expect(find(k, "mainStorage").probleme).toBe(3);
    expect(k.probleme).toBeGreaterThanOrEqual(3);
  });

  it("im Browser (ohne Desktop) ist jede Ablage nur online; Hauptablage synchronisiert nur mit lokalem Ordner", () => {
    const web = struktur(input(base(), { native: false }));
    expect(find(web, "mainStorage").zustand).toBe("online");
    expect(alleKnoten(web).filter((x) => x.art === "project").every((x) => x.zustand === "online")).toBe(true);
    expect(find(struktur(input(base(), { mainLocal: true })), "mainStorage").zustand).toBe("synced");
    expect(find(struktur(input(base(), { mainLocal: false })), "mainStorage").zustand).toBe("online");
  });

  it("Pausen des Abgleichs: Kollegenkalender 403 nicht lesbar mit Code, Planner gedrosselt bis", () => {
    const k = struktur(
      input(base(), {
        pauses: [
          { name: "calendar:jana.hoffmann@kerbler-vermessung.example", until: NOW + 15 * 60_000, status: 403, code: "ErrorAccessDenied", fails: 2 },
          { name: "planner", until: NOW + 120_000, status: 429, fails: 1 },
        ],
      }),
    );
    expect(find(k, "calendars:u-jana")).toMatchObject({ zustand: "blocked", code: "403 ErrorAccessDenied", bis: NOW + 15 * 60_000 });
    expect(find(k, "calendars:u-lukas").zustand).toBe("blocked");
    expect(find(k, "planner")).toMatchObject({ zustand: "throttled", bis: NOW + 120_000 });
    // abgelaufene Pause zählt nicht
    expect(find(struktur(input(base(), { pauses: [{ name: "planner", until: NOW - 1, status: 429, fails: 1 }] })), "planner").zustand).toBe("ok");
    expect(bereichDerPause("calendar:x@y")).toBe("calendar");
    expect(bereichDerPause("projectFolder:b1")).toBe("projectsDrive");
  });

  it("eben gedrosselt (429 in den Anfragen) ohne Pause; zuletzt gelesen und Leseweg aus den Anfragen", () => {
    const key = `d:${kennung(MAIN_DRIVE)}`;
    const anfragen = [
      req({ at: NOW - 30_000, area: "calendar", key: "me", s: 429, thr: true, ra: 60 }),
      req({ at: NOW - 40_000, area: "projectsDrive", key, tpl: "/drives/{drive}/root/delta", via: "p" }),
      req({ at: NOW - 50_000, area: "projectsDrive", key, tpl: "/drives/{drive}/items/{item}/children", via: "a" }),
    ];
    const k = struktur(input(base(), { anfragen }));
    expect(find(k, "calendars")).toMatchObject({ zustand: "throttled", bis: NOW + 30_000 });
    expect(find(k, "calendars:eigen").zustand).toBe("throttled");
    expect(find(k, "mainStorage")).toMatchObject({ zuletzt: NOW - 40_000, leseweg: "pulse" });
    const k2 = struktur(input(base(), { anfragen: [req({ area: "projectsDrive", key, tpl: "/drives/{drive}/root/delta", via: "a" })] }));
    expect(find(k2, "mainStorage").leseweg).toBe("delta");
  });

  it("Anfragen je Bereich bzw. Ablage: letzte Stunde, 24 h, davon gedrosselt", () => {
    const hour = Math.floor(NOW / HOUR) * HOUR;
    const key = `d:${kennung(MAIN_DRIVE)}`;
    const zaehler: Zaehler[] = [
      { hour, what: "projectsDrive", klasse: "ok", n: 40 },
      { hour, what: "projectsDrive", klasse: "429", n: 7 },
      { hour: hour - 5 * HOUR, what: "projectsDrive", klasse: "ok", n: 100 },
      { hour, what: `k:${key}`, klasse: "ok", n: 30 },
      { hour, what: `k:${key}`, klasse: "429", n: 7 },
      { hour, what: "mail", klasse: "skip", n: 3 },
    ];
    const k = struktur(input(base(), { zaehler }));
    expect(find(k, "storages").last).toEqual({ h: 47, d: 147, thr: 7 });
    expect(find(k, "mainStorage").last).toEqual({ h: 37, d: 37, thr: 7 });
    expect(find(k, "mailboxes").last).toEqual({ h: 0, d: 0, thr: 0 });
  });

  it("200+ Projektordner: Probleme einzeln zuerst, der Rest je Zustand zusammengefasst mit Zahl", () => {
    const s = base();
    const tpl = s.projects[0]!;
    for (let i = 0; i < 230; i += 1) {
      const id = `p-viele-${i}`;
      s.projects.push({ ...tpl, id, name: `Projekt ${i}`, number: "", groupId: undefined, archived: false } as Project);
      s.fileRoots.push({ id: `root:${id}`, kind: "project", projectId: id, label: `Projekt ${i}`, storage: s.setup!.projectsStorage });
    }
    const all = s.fileRoots.filter((r) => r.kind === "project");
    const k = struktur(input(s, { synced: new Set(all.slice(0, 200).map((r) => r.id)), online: new Set(all.slice(200).map((r) => r.id)), missing: new Map([[all[3]!.id, NOW - 1000], [all[150]!.id, NOW - 2000]]) }));
    const top = find(k, "mainStorage").kinder!.filter((x) => x.art !== "group");
    const lead = top.slice(0, 2);
    expect(lead.every((x) => x.zustand === "missing" && x.art === "project")).toBe(true);
    const sammel = top.filter((x) => x.art === "bundle");
    expect(sammel.length).toBeGreaterThanOrEqual(1);
    expect(top.length).toBeLessThanOrEqual(EINZELN_MAX);
    const summe = alleKnoten(find(k, "mainStorage")).filter((x) => x.art === "project").length;
    expect(summe).toBe(all.filter((r) => !s.projects.find((p) => p.id === r.projectId)?.archived).length);
    expect(sammel.find((x) => x.zustand === "synced")!.anzahl).toBeGreaterThan(100);
  });

  it("Filter: Bereich und Kennung", () => {
    expect(passt({ area: "mail", key: "me" }, { area: "mail" })).toBe(true);
    expect(passt({ area: "mail", key: "me" }, { area: "calendar" })).toBe(false);
    expect(passt({ area: "projectsDrive", key: "d:abc" }, { area: ["projectsDrive", "files"], key: "d:abc" })).toBe(true);
    expect(passt({ area: "projectsDrive" }, { key: "d:abc" })).toBe(false);
    expect(passt({ area: "files", key: "d:me" }, {})).toBe(true);
  });

  it("ohne Konto: Konto aus; abgemeldet bzw. Fehler: nicht lesbar", () => {
    const s = base();
    delete s.graph;
    expect(struktur(input(s)).zustand).toBe("off");
    const t = base();
    t.graph!.paused = "auth";
    expect(struktur(input(t)).zustand).toBe("blocked");
  });
});
