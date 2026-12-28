// Verwaltung der Einrichtung nach Florians Antworten (21.11.2026): Mitverwalter und Weitergeben, Verwalter-Konto
// gelöscht, Rollenverlust (bleibt Verwalter, anderen Chefs „übernehmen“), Globaler Admin über `wids`,
// „Einzusortieren“ nach Vorlagen-Recht, „freigegeben von …“ bei Firmen-Automationen.

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "./seed";
import type { AutomationDef } from "./automations";
import { approvalOf } from "./automations";
import type { State, StorageLocation } from "./types";
import { canEditStewards, canTakeOver, chooseAnchor, handOver, setCoSteward, stewardLostRole, takeOver, takeoverOffer } from "./einrichtung";
import { canManageCompany, hasRight } from "./onboarding";
import { canMarkIntake } from "./intake";

const at = new Date("2026-11-20T10:00:00Z");
const lib: StorageLocation = { kind: "sharepoint", site: "Lindner", library: "Dokumente", path: "Projekte", url: "https://musterbuero.sharepoint.com/sites/Lindner/Dokumente", driveId: "b!drive", itemId: "item-1" };
const asUser = (s: State, id: string) => produce(s, (d) => void (d.me = id));
const person = (s: State) => s.people.find((p) => p.id === s.me);
const manages = (s: State, id: string) => canManageCompany(person(asUser(s, id)), asUser(s, id));
/** Jana (ohne Chef-Rolle) richtet ein */
const byJana = () => produce(asUser(seed(), "u-jana"), (d) => chooseAnchor(d, lib, { id: "team-1", name: "Lindner" }, at));

describe("Mitverwalter und Weitergeben", () => {
  it("Verwalter benennt Mitverwalter: der darf ändern, aber keine weiteren benennen; Chef darf benennen", () => {
    let s = byJana();
    s = produce(s, (d) => void setCoSteward(d, "u-lukas", true, at));
    expect(s.setup!.coStewards!.map((x) => x.id)).toEqual(["u-lukas"]);
    expect(s.setup!.history!.at(-1)).toMatchObject({ action: "co-added", whom: { id: "u-lukas" } });
    expect(manages(s, "u-lukas")).toBe(true);
    expect(canEditStewards(asUser(s, "u-lukas"))).toBe(false);
    expect(produce(asUser(s, "u-lukas"), (d) => void setCoSteward(d, "u-alex", true)).setup!.coStewards!.length).toBe(1);
    // nach der Übernahme benennt der Chef
    let alex = produce(asUser(s, "u-alex"), (d) => void takeOver(d));
    expect(canEditStewards(alex)).toBe(true);
    alex = produce(alex, (d) => void setCoSteward(d, "u-jana", true));
    expect(manages(alex, "u-jana")).toBe(true);
    alex = produce(alex, (d) => void setCoSteward(d, "u-lukas", false));
    expect(manages(alex, "u-lukas")).toBe(false);
  });

  it("Verwalter gibt weiter: neue Person verwaltet, alter nicht mehr; Chef kann übernehmen (ohne Banner)", () => {
    let alex = produce(asUser(byJana(), "u-alex"), (d) => void takeOver(d));
    // Chef gibt an Jana weiter (z. B. „Martin übernimmt formal, Florian pflegt weiter“)
    alex = produce(alex, (d) => void handOver(d, "u-jana", at));
    expect(alex.setup!.steward).toMatchObject({ id: "u-jana", via: "handover" });
    expect(alex.setup!.history!.at(-1)).toMatchObject({ action: "handover", from: { id: "u-alex" }, whom: { id: "u-jana" } });
    expect(manages(alex, "u-jana")).toBe(true);
    // Alex hat die Chef-Rolle: darf weiter ändern und jederzeit zurückholen – aber kein Banner (bewusst weitergegeben)
    expect(manages(alex, "u-alex")).toBe(true);
    expect(canTakeOver(alex)).toBe(true);
    expect(takeoverOffer(alex)).toBeNull();
    expect(manages(alex, "u-lukas")).toBe(false);
    // nur der Verwalter selbst gibt weiter
    expect(produce(asUser(alex, "u-lukas"), (d) => void handOver(d, "u-lukas")).setup!.steward!.id).toBe("u-jana");
  });
});

describe("Verwalter weg, Rolle verloren, Globaler Admin", () => {
  it("Konto des Verwalters gelöscht und keine Chef-Rolle erkennbar: jeder darf übernehmen", () => {
    let s = produce(byJana(), (d) => {
      for (const p of d.people) p.msRoles = [];
      d.graph = { pending: 0 };
    });
    expect(canTakeOver(asUser(s, "u-lukas"))).toBe(false);
    s = produce(s, (d) => void (d.graph!.stewardDeleted = d.setup!.steward!.email));
    expect(canTakeOver(asUser(s, "u-lukas"))).toBe(true);
    expect(takeoverOffer(asUser(s, "u-lukas"))?.gone).toBe(true);
    // gibt es eine Chef-Rolle, nur sie
    const withChef = produce(s, (d) => void (d.people.find((p) => p.id === "u-alex")!.msRoles = ["team-owner"]));
    expect(canTakeOver(asUser(withChef, "u-lukas"))).toBe(false);
    expect(canTakeOver(asUser(withChef, "u-alex"))).toBe(true);
  });

  it("Verwalter verliert die Chef-Rolle: bleibt Verwalter, angezeigt; anderen Chefs wird „übernehmen“ angeboten", () => {
    let s = produce(asUser(byJana(), "u-alex"), (d) => void takeOver(d));
    expect(s.setup!.steward).toMatchObject({ id: "u-alex", role: "team-owner" });
    s = produce(s, (d) => {
      d.people.find((p) => p.id === "u-alex")!.msRoles = ["team-member"];
      d.graph = { pending: 0, teamRolesAt: at.toISOString() };
    });
    expect(stewardLostRole(s)).toBe(true);
    expect(manages(s, "u-alex")).toBe(true);
    const tobias = asUser(s, "u-tobias");
    expect(canTakeOver(tobias)).toBe(true);
    expect(takeoverOffer(tobias)?.lostRole).toBe(true);
    expect(canTakeOver(asUser(s, "u-lukas"))).toBe(false);
    // ohne gelesene Teamrollen lässt es sich für andere nicht prüfen – nichts behaupten
    const unknown = produce(s, (d) => void (d.graph = { pending: 0 }));
    expect(stewardLostRole(asUser(unknown, "u-tobias"))).toBe(false);
  });

  it("Globaler Admin (aus `wids`) zählt als Chef-Rolle, auch ohne Team-Rolle", () => {
    const s = produce(byJana(), (d) => {
      for (const p of d.people) p.msRoles = p.id === "u-lukas" ? ["global-admin"] : ["team-member"];
    });
    expect(canTakeOver(asUser(s, "u-lukas"))).toBe(true);
    const taken = produce(asUser(s, "u-lukas"), (d) => void takeOver(d));
    expect(taken.setup!.steward).toMatchObject({ id: "u-lukas", role: "global-admin" });
  });
});

describe("Einzusortieren und Freigaben", () => {
  it("Firmenordner als „Einzusortieren“ markieren darf, wer Vorlagen ändern darf", () => {
    const s = byJana();
    const companyRoot = s.fileRoots.find((r) => r.kind === "company")!;
    expect(canMarkIntake(s, { rootId: companyRoot.id })).toBe(hasRight(s, "editTemplates"));
    expect(canMarkIntake(s, { rootId: companyRoot.id })).toBe(true);
    expect(canMarkIntake(asUser(s, "u-lukas"), { rootId: companyRoot.id })).toBe(false);
    const allowed = produce(s, (d) => {
      d.setup!.editTemplates = "selected";
      d.setup!.editTemplatesIds = ["u-lukas"];
    });
    expect(canMarkIntake(asUser(allowed, "u-lukas"), { rootId: companyRoot.id })).toBe(true);
  });

  it("Freigabe eines früheren Verwalters bleibt, Anzeige „freigegeben von …“ mit Hinweis", () => {
    const def = { id: "a1", code: "", manifest: { name: "Eins" }, enabled: true, createdBy: "u-jana", createdAt: at.toISOString(), updatedAt: at.toISOString(), approved: { by: "u-jana", at: at.toISOString(), hash: "h" } } as unknown as AutomationDef;
    const s = byJana();
    expect(approvalOf(s, def)).toMatchObject({ name: s.people.find((p) => p.id === "u-jana")!.name, former: false });
    const after = produce(asUser(s, "u-alex"), (d) => void takeOver(d));
    expect(approvalOf(after, def)?.former).toBe(true);
    // Abnahme 0.1.16: „früher“ heißt „dürfte heute nicht mehr freigeben“ – wer das Vorlagen-Recht hat, ohne je
    // verwaltet zu haben, ist nicht „früher“; Projekt-Automation eines Projektmitglieds auch nicht
    const lukasDef = { ...def, approved: { by: "u-lukas", at: at.toISOString(), hash: "h" } } as AutomationDef;
    const allowed = produce(after, (d) => {
      d.setup!.editTemplates = "selected";
      d.setup!.editTemplatesIds = ["u-lukas"];
    });
    expect(approvalOf(allowed, lukasDef, { scope: "company" })?.former).toBe(false);
    expect(approvalOf(after, lukasDef, { scope: "company" })?.former).toBe(true);
    const project = allowed.projects.find((p) => p.memberIds.includes("u-lukas") || p.ownerId === "u-lukas");
    if (project) expect(approvalOf(after, lukasDef, { scope: "project", ownerId: project.id })?.former).toBe(false);
  });
});
