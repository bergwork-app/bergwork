// Voraussetzungen und personen.json ohne Netz: Zusammenführen je Eintrag, unbekannte Felder, wann geschrieben wird,
// was wer sieht (interne Notiz voraussetzungen).

import { afterEach, describe, expect, it } from "vitest";
import { deviceStale, newestApp, oldestApp, parsePersonen, patchPersonen, setOwnDevice, SEEN_REFRESH_MS } from "./personen";
import { prerequisites, teamSummary } from "./voraussetzungen";
import { setAppVersion } from "./doc-format";
import { emptyState } from "../graph/map";
import { defaultSetup } from "./workspace";
import type { Person, State } from "./types";

afterEach(() => setAppVersion(""));

const NOW = Date.parse("2026-11-23T20:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("personen.json", () => {
  it("liest nur Format 1, behält unbekannte Felder (Datei und Eintrag), verwirft kaputte Geräte", () => {
    expect(parsePersonen({ format: 2, people: {} })).toBeNull();
    expect(parsePersonen(null)).toBeNull();
    const doc = parsePersonen({ format: 1, minApp: "0.1.20", zukunft: 1, people: { a: { name: "A", neu: true, devices: { g1: { seen: iso(NOW), app: "0.1.20" }, kaputt: 3 }, request: { kind: "anders" } } } })!;
    expect(doc.zukunft).toBe(1);
    expect(doc.people.a).toMatchObject({ name: "A", neu: true });
    expect(Object.keys(doc.people.a!.devices!)).toEqual(["g1"]);
    expect(doc.people.a!.request).toBeUndefined();
  });

  it("ändert nur den eigenen Eintrag, lässt fremde und unbekannte stehen; minApp nie herab; nichts geändert → nichts schreiben", () => {
    const remote = parsePersonen({ format: 1, minApp: "0.1.25", x: "y", people: { b: { name: "B", devices: { g9: { seen: iso(NOW), app: "0.1.25" } } } } })!;
    const next = patchPersonen(remote, "a", (e) => setOwnDevice(e, { name: "A", email: "A@Firma.de" }, { id: "g1", app: "0.1.20", synced: true }, iso(NOW)))!;
    expect(next.minApp).toBe("0.1.25");
    expect(next.x).toBe("y");
    expect(next.people.b).toEqual(remote.people.b);
    expect(next.people.a).toMatchObject({ name: "A", email: "a@firma.de", devices: { g1: { app: "0.1.20", synced: true } } });
    expect(patchPersonen(next, "a", () => undefined)).toBeNull();
  });

  it("Geräte-Eintrag nur bei Änderung bzw. nach 6 h; ohne Sync-Angabe (Handy) kein Dauerschreiben", () => {
    const entry = {};
    setOwnDevice(entry, {}, { id: "g1", app: "0.1.20" }, iso(NOW));
    expect(deviceStale(entry, { id: "g1", app: "0.1.20" }, NOW + 1000)).toBe(false);
    expect(deviceStale(entry, { id: "g1", app: "0.1.21" }, NOW + 1000)).toBe(true);
    expect(deviceStale(entry, { id: "g1", app: "0.1.20", synced: true }, NOW + 1000)).toBe(true);
    expect(deviceStale(entry, { id: "g1", app: "0.1.20" }, NOW + SEEN_REFRESH_MS + 1)).toBe(true);
    // war synchronisiert, jetzt unbekannt: einmal schreiben, dann Ruhe
    setOwnDevice(entry, {}, { id: "g1", app: "0.1.20", synced: true }, iso(NOW));
    setOwnDevice(entry, {}, { id: "g1", app: "0.1.20" }, iso(NOW));
    expect(deviceStale(entry, { id: "g1", app: "0.1.20" }, NOW + 1000)).toBe(false);
  });

  it("neueste und älteste Fassung über die Geräte (alte Geräte nach 30 Tagen nicht mehr)", () => {
    const e = { devices: { pc: { app: "0.1.20", seen: iso(NOW) }, laptop: { app: "0.1.21", seen: iso(NOW) }, alt: { app: "0.1.15", seen: iso(NOW - 40 * 86_400_000) } } };
    expect(newestApp(e)).toBe("0.1.21");
    expect(oldestApp(e, NOW)).toBe("0.1.20");
  });
});

// ---------------------------------------------------------------- Wer sieht was

const person = (id: string, aad: string, name: string, roles: Person["msRoles"] = []): Person => ({ id, name, initials: name.slice(0, 2), email: `${name.toLowerCase()}@firma.de`, title: "", graph: { id: aad }, msRoles: roles });

function office(over: (s: State) => void = () => undefined): State {
  const s = emptyState();
  s.signedIn = true;
  s.me = "p-flo";
  s.people = [person("p-flo", "aad-flo", "Florian", ["team-owner"]), person("p-mo", "aad-mo", "Martin")];
  s.setup = { ...defaultSetup(s), teamId: "team-1", steward: { id: "p-flo", name: "Florian", email: "florian@firma.de", aad: "aad-flo", since: iso(NOW), via: "setup" } };
  s.graph = { pending: 0, account: { name: "Florian", email: "florian@firma.de", tenantId: "t", userId: "aad-flo" }, joinedTeams: [{ id: "team-1", name: "VBP" }], teamRolesAt: iso(NOW), joined: { ids: ["aad-flo", "aad-mo"], at: iso(NOW) } };
  over(s);
  return s;
}

describe("prerequisites", () => {
  it("stimmt alles: nichts (bis auf die ruhige Team-Übersicht)", () => {
    const s = office((x) => (x.people[1]!.msRoles = ["team-member"]));
    expect(prerequisites(s, NOW).filter((p) => p.activity)).toEqual([]);
    expect(teamSummary(s)).toMatchObject({ team: "VBP", owners: 1, allIn: true });
  });

  it("Martin verbunden, aber nicht im Team: Florian (Besitzer) sieht es in der Aktivitätsanzeige", () => {
    const list = prerequisites(office(), NOW);
    expect(list.find((p) => p.kind === "memberMissing")).toMatchObject({ aad: "aad-mo", name: "Martin", activity: true });
    expect(list.find((p) => p.kind === "ownerSingle")?.activity).toBe(false);
  });

  it("Martin' Seite: nicht im Team (Team nicht unter seinen Teams) – er sieht es, aber keine Zeilen für andere", () => {
    const s = office((x) => {
      x.me = "p-mo";
      x.graph!.account = { name: "Martin", email: "martin@firma.de", tenantId: "t", userId: "aad-mo" };
      x.graph!.joinedTeams = [];
      x.graph!.waits = { member: 2 };
    });
    const list = prerequisites(s, NOW);
    expect(list.map((p) => p.kind)).toEqual(["notInTeam"]);
    expect(list[0]).toMatchObject({ team: "", count: 2 });
  });

  it("ohne lesbare Teammitglieder: nur wer selbst angefragt hat, und „Teammitglieder unbekannt“ (ruhig)", () => {
    const s = office((x) => {
      delete x.graph!.teamRolesAt;
      x.graph!.personen = { at: iso(NOW), people: { "aad-mo": { name: "Martin", request: { kind: "team", teamId: "team-1", at: iso(NOW) } } } };
    });
    const list = prerequisites(s, NOW);
    expect(list.find((p) => p.kind === "memberMissing")).toMatchObject({ aad: "aad-mo", requested: iso(NOW) });
    expect(list.find((p) => p.kind === "teamUnknown")?.activity).toBe(false);
  });

  it("Fassungen: der Neuere sieht die ältere (Erinnern), der Ältere die neuere (Aktualisieren); ohne Eintrag nur ruhig", () => {
    setAppVersion("0.1.21");
    const older = prerequisites(office((x) => (x.graph!.personen = { at: iso(NOW), people: { "aad-mo": { devices: { g: { app: "0.1.20", seen: iso(NOW) } } } } })), NOW);
    expect(older.find((p) => p.kind === "olderApp")).toMatchObject({ app: "0.1.20", activity: true });
    const unknown = prerequisites(office(), NOW);
    expect(unknown.find((p) => p.kind === "olderApp")).toMatchObject({ app: "", activity: false });
    setAppVersion("0.1.20");
    const newer = prerequisites(office((x) => (x.graph!.personen = { at: iso(NOW), people: { "aad-mo": { name: "Martin", devices: { g: { app: "0.1.22", seen: iso(NOW) } } } } })), NOW);
    expect(newer.find((p) => p.kind === "newerApp")).toMatchObject({ app: "0.1.22", activity: true });
  });

  it("wartende Aufträge ohne Firmenteam: „Team wählen“; Abmelden/Demo: nichts", () => {
    expect(prerequisites(office((x) => (x.graph!.waits = { team: 3 })), NOW).find((p) => p.kind === "noTeam")).toMatchObject({ count: 3, activity: true });
    expect(prerequisites(office((x) => (x.signedIn = false)), NOW)).toEqual([]);
  });
});

describe("0.1.21", () => {
  it("eigenes Gerät nicht synchronisiert, Hauptablage gesperrt, Kalender nicht freigegeben: je eine Zeile; Netzlaufwerk nie", () => {
    const list = prerequisites(office((x) => {
      x.graph!.thisDevice = { synced: false };
      x.graph!.storageDenied = iso(NOW);
      x.graph!.calendarAccess = { "p-mo": "denied" };
    }), NOW);
    // eine Ursache, ein Hinweis (#368): die Lage meldet der Dateiabgleich (`ablage:lokal`), nicht die Voraussetzung
    expect(list.find((p) => p.kind === "selfNotSynced")?.activity).toBe(false);
    expect(list.find((p) => p.kind === "noStorageAccess")?.activity).toBe(true);
    expect(list.find((p) => p.kind === "calendarDenied")).toMatchObject({ people: ["p-mo"], name: "Martin" });
    const net = office((x) => {
      x.graph!.thisDevice = { synced: false };
      x.setup!.projectsStorage = { ...x.setup!.projectsStorage, kind: "network" };
    });
    expect(prerequisites(net, NOW).map((p) => p.kind)).not.toContain("selfNotSynced");
  });

  it("Kollege kommt an Pläne nicht (personen.json): der Besitzer sieht es mit Zahl", () => {
    const s = office((x) => {
      x.people[1]!.msRoles = ["team-member"];
      x.graph!.personen = { at: iso(NOW), people: { "aad-mo": { name: "Martin", blocked: { plans: ["plan-a", "plan-b"], at: iso(NOW) } } } };
    });
    expect(prerequisites(s, NOW).find((p) => p.kind === "planBlocked")).toMatchObject({ count: 2, plans: ["plan-a", "plan-b"], activity: true });
  });
});
