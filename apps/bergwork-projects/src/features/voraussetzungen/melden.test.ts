// Voraussetzungen als gemeinsame Hinweise: erscheinen, wenn es klemmt, zählen nicht bei jedem Zustandswechsel hoch,
// erneuern sich bei Änderung und verschwinden von selbst.

import { afterEach, describe, expect, it } from "vitest";
import { getHinweise, resetHinweise } from "../../platform/hinweise";
import { emptyState } from "../../graph/map";
import { defaultSetup } from "../../domain/workspace";
import type { State } from "../../domain/types";
import { meldePrereqs } from "./melden";

afterEach(() => resetHinweise());

function martin(over: (s: State) => void = () => undefined): State {
  const s = emptyState();
  s.me = "p-mo";
  s.people = [{ id: "p-mo", name: "Martin", initials: "MO", email: "martin@firma.de", title: "", graph: { id: "aad-mo" } }];
  s.setup = { ...defaultSetup(s), teamId: "team-1" };
  s.graph = { pending: 0, account: { name: "Martin", email: "martin@firma.de", tenantId: "t", userId: "aad-mo" }, joinedTeams: [] };
  over(s);
  return s;
}

describe("Voraussetzungen als Hinweise", () => {
  it("nicht im Firmenteam: ein Hinweis mit einem Knopf, Wiederholung zählt nicht hoch, Änderung erneuert, erfüllt → weg", () => {
    meldePrereqs(martin());
    meldePrereqs(martin());
    const [h] = getHinweise();
    expect(getHinweise()).toHaveLength(1);
    expect(h).toMatchObject({ key: "vor:notInTeam:team-1", bereich: "einrichtung", wer: "teambesitzer", anzahl: 1 });
    expect(h!.aktionen).toHaveLength(1);
    meldePrereqs(martin((s) => (s.graph!.teamRequest = { teamId: "team-1", at: "2026-11-23T20:00:00Z", notified: true })));
    expect(getHinweise()[0]!.anzahl).toBe(1);
    meldePrereqs(martin((s) => (s.graph!.joinedTeams = [{ id: "team-1", name: "VBP" }])));
    expect(getHinweise()).toEqual([]);
  });

  it("Normalfall (im Team, nichts wartet): nichts", () => {
    meldePrereqs(martin((s) => (s.graph!.joinedTeams = [{ id: "team-1", name: "VBP" }])));
    expect(getHinweise()).toEqual([]);
  });
});

describe("Freigabe nur dort, wo sie gebraucht wird", () => {
  it("„Aufnehmen“ ohne Schreibrecht: zweiter Ausweg „Direkt aus berg:work erlauben“; mit Schreibrecht nicht", async () => {
    const { prereqHinweis } = await import("./texte");
    const p = { id: "memberMissing:a", kind: "memberMissing" as const, activity: true, name: "Martin" };
    expect(prereqHinweis({ ...p, write: false }).aktionen!.map((a) => a.label)).toEqual(["Aufnehmen", "Direkt aus berg:work erlauben"]);
    expect(prereqHinweis({ ...p, write: true }).aktionen!.map((a) => a.label)).toEqual(["Aufnehmen"]);
  });
});
