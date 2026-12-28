// Einrichtung als Anker (ABLAUF.md 20.11.2026): Verwalter und Übernahme durch die Chef-Rolle, Beitreten/Warten,
// Firmenpostfach (Postfach / Verteiler / keines, Vorschläge nur aus echten Daten), Übernahme der Ordner mit
// Bezeichnung = Ordnername, Pfad der Hauptablage auf diesem PC, Texte in beiden Sprachen.

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seedFirstStart } from "./seed-onboarding";
import { seed } from "./seed";
import type { State, StorageLocation } from "./types";
import { adoptFolders, adoptedProjectId, canTakeOver, excludeFolderProject, chooseAnchor, joinReady, localPathOn, mailboxSuggestions, setCompanyMailbox, setTeam, startWaiting, stopWaiting, takeOver, takeoverOffer, teamOf } from "./einrichtung";
import { canManageCompany, ensureSetup } from "./onboarding";
import { FIRST_RUN_STEPS, beginFirstRun, firstRunOf, reopenAsMember } from "./firstrun";
import { detectFolders } from "./workspace";
import { adoptMainFolder } from "./folder-projects";
import { einrichtungDe, einrichtungEn } from "../i18n/einrichtung";

const at = new Date("2026-11-20T10:00:00Z");
const lib: StorageLocation = { kind: "sharepoint", site: "Lindner", library: "Dokumente", path: "Extern/Projekte", url: "https://musterbuero.sharepoint.com/sites/Lindner/Freigegebene Dokumente", driveId: "b!drive", itemId: "item-1", crumbs: ["Lindner", "Dokumente", "Extern", "Projekte"] };
const asUser = (s: State, id: string) => produce(s, (d) => void (d.me = id));
const person = (s: State) => s.people.find((p) => p.id === s.me);

describe("Verwalter und Übernahme (Rückmeldung 20.11.: von Mitarbeiter übernehmen)", () => {
  it("wer zuerst einrichtet, verwaltet; andere (auch mit Chef-Rolle) nur lesen, bis übernommen wird", () => {
    // Jana (ohne Chef-Rolle) richtet ein
    let s = asUser(seed(), "u-jana");
    s = produce(s, (d) => chooseAnchor(d, lib, { id: "team-1", name: "Lindner" }, at));
    expect(s.setup!.origin).toMatchObject({ id: "u-jana", at: at.toISOString() });
    expect(s.setup!.steward).toMatchObject({ id: "u-jana", via: "setup" });
    expect(s.setup!.projectsStorage).toMatchObject({ driveId: "b!drive", itemId: "item-1" });
    expect(teamOf(s)).toMatchObject({ id: "team-1", source: "storage" });
    expect(canManageCompany(person(s), s)).toBe(true);
    // Alex (Team-Besitzer) darf erst nach der Übernahme ändern
    let alex = asUser(s, "u-alex");
    expect(canManageCompany(person(alex), alex)).toBe(false);
    expect(canTakeOver(alex)).toBe(true);
    expect(takeoverOffer(alex)?.by).toBe(s.people.find((p) => p.id === "u-jana")!.name);
    // Lukas (Mitglied) darf weder ändern noch übernehmen
    const lukas = asUser(s, "u-lukas");
    expect(canManageCompany(person(lukas), lukas)).toBe(false);
    expect(canTakeOver(lukas)).toBe(false);
    // Übernahme: Alex verwaltet, alles bleibt, Protokoll
    alex = produce(alex, (d) => void takeOver(d, new Date("2026-11-21T09:00:00Z")));
    expect(alex.setup!.steward).toMatchObject({ id: "u-alex", via: "takeover" });
    expect(alex.setup!.history!.map((h) => h.action)).toEqual(["created", "takeover"]);
    expect(alex.setup!.history!.at(-1)!.from!.id).toBe("u-jana");
    expect(alex.setup!.projectsStorage.itemId).toBe("item-1");
    expect(canManageCompany(person(alex), alex)).toBe(true);
    expect(canTakeOver(alex)).toBe(false);
    // danach: Jana nicht mehr, Tobias (Globaler Admin + Besitzer) schon
    expect(canManageCompany(person(asUser(alex, "u-jana")), asUser(alex, "u-jana"))).toBe(false);
    expect(canManageCompany(person(asUser(alex, "u-tobias")), asUser(alex, "u-tobias"))).toBe(true);
    // erneutes Einrichten an anderem Ort ändert den Ursprung nicht
    const again = produce(alex, (d) => chooseAnchor(d, { ...lib, itemId: "item-2" }, null, new Date("2026-12-01T00:00:00Z")));
    expect(again.setup!.origin!.at).toBe(at.toISOString());
  });

  it("ohne Verwalter (älterer Stand): Beispieldaten nach Rolle, echter Betrieb – jeder darf einrichten, bis jemand verwaltet", () => {
    const s = seed();
    expect(canManageCompany(person(s), s)).toBe(true);
    expect(canManageCompany(person(asUser(s, "u-lukas")), asUser(s, "u-lukas"))).toBe(false);
    // echter Betrieb (Florians Büro mit Einrichtung aus 0.1.10): Lukas darf einrichten und wird Verwalter
    const real = produce(asUser(s, "u-lukas"), (d) => void (d.graph = { pending: 0, account: { name: "Lukas", email: "lukas@x.example", tenantId: "t" } }));
    expect(canManageCompany(person(real), real)).toBe(true);
    const stamped = produce(real, (d) => chooseAnchor(d, lib));
    expect(stamped.setup!.steward!.id).toBe("u-lukas");
    expect(canManageCompany(person(asUser(stamped, "u-jana")), asUser(stamped, "u-jana"))).toBe(false);
    expect(canTakeOver(asUser(stamped, "u-alex"))).toBe(true);
    let t = produce(s, (d) => setTeam(d, { id: "gewählt", name: "Büro" }));
    t = produce(t, (d) => chooseAnchor(d, lib, { id: "aus-ablage", name: "Lindner" }));
    expect(teamOf(t)).toMatchObject({ id: "gewählt", source: "chosen" });
    t = produce(t, (d) => setTeam(d, null));
    expect(teamOf(t).source).toBe("none");
  });
});

describe("Beitreten und Warten", () => {
  it("„Persönliches schon einrichten“ wartet; ist die Firma da, bietet der Banner das Beitreten an", () => {
    let s = produce(seedFirstStart("neu"), (d) => void beginFirstRun(d, "member", at));
    s = produce(s, (d) => startWaiting(d, at));
    expect(joinReady(s)).toBeNull();
    // Einrichtung kommt über den Abgleich (eingerichtet von Jonas)
    s = produce(s, (d) => {
      ensureSetup(d).origin = { id: "u-jonas", name: "Jonas Lindner", email: "jonas@lindner.example", at: at.toISOString() };
    });
    expect(joinReady(s)).toMatchObject({ by: "Jonas Lindner", at: at.toISOString() });
    s = produce(s, (d) => {
      stopWaiting(d);
      reopenAsMember(d);
    });
    expect(joinReady(s)).toBeNull();
    expect(firstRunOf(s)).toMatchObject({ path: "member", step: "role" });
    expect(firstRunOf(s)!.doneAt).toBeUndefined();
  });

  it("ersten Start übersprungen, als es noch keine Einrichtung gab: sobald ein Kollege eingerichtet hat, kommt der Banner (Rückmeldung 23.11.)", () => {
    // Martin: nichts gefunden → als „einrichten“ erkannt, übersprungen
    let s = produce(seedFirstStart("neu"), (d) => {
      beginFirstRun(d, "owner", at);
      d.personalSetup![d.me]!.firstRun!.skippedAt = at.toISOString();
    });
    expect(joinReady(s)).toBeNull();
    // der Abgleich findet Florians Einrichtung
    s = produce(s, (d) => {
      ensureSetup(d).origin = { id: "u-florian", name: "Florian", email: "florian@buero.example", at: at.toISOString() };
      d.graph = { pending: 0, ...d.graph, docs: { ...(d.graph?.docs ?? {}), setup: { id: "e1" } } };
    });
    expect(joinReady(s)).toMatchObject({ by: "Florian" });
    // beitreten: Mitarbeiter-Pfad, kein Banner mehr
    s = produce(s, (d) => reopenAsMember(d));
    expect(joinReady(s)).toBeNull();
    // selbst eingerichtet: kein Banner
    const own = produce(seedFirstStart("neu"), (d) => {
      beginFirstRun(d, "owner", at);
      d.personalSetup![d.me]!.firstRun!.doneAt = at.toISOString();
      chooseAnchor(d, lib, null, at);
      d.graph = { pending: 0, ...d.graph, docs: { ...(d.graph?.docs ?? {}), setup: { id: "e1" } } };
    });
    expect(joinReady(own)).toBeNull();
  });

  it("Schritte: wer einrichtet, durchläuft Ablage → Projekte → Firmenpostfach → Team; wer beitritt, nur Persönlich und diesen PC", () => {
    expect(FIRST_RUN_STEPS.owner.slice(0, 5)).toEqual(["role", "storage", "import", "mailbox", "team"]);
    expect(FIRST_RUN_STEPS.owner).toContain("device");
    expect(FIRST_RUN_STEPS.member).toEqual(["role", "personal", "device", "summary"]);
  });
});

describe("Firmenpostfach", () => {
  it("Postfach, Verteiler oder keines; nie das eigene Postfach", () => {
    let s = seed();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    expect(produce(s, (d) => void expect(setCompanyMailbox(d, { kind: "mailbox", address: own.address })).toBe(false))).toBeTruthy();
    s = produce(s, (d) => void setCompanyMailbox(d, { kind: "mailbox", address: "Buero@Kerbler.example", probe: "forbidden" }, at));
    expect(s.setup!.companyMailbox).toMatchObject({ kind: "mailbox", address: "buero@kerbler.example", probe: "forbidden" });
    expect(s.mailboxes.find((m) => m.id === s.company.sharedMailboxId)?.address).toBe("buero@kerbler.example");
    s = produce(s, (d) => void setCompanyMailbox(d, { kind: "list", address: "info@kerbler.example", probe: "notFound" }, at));
    expect(s.setup!.companyMailbox!.kind).toBe("list");
    expect(s.company.sharedMailboxId).toBe("");
    s = produce(s, (d) => void setCompanyMailbox(d, { kind: "none" }, at));
    expect(s.setup!.companyMailbox!.kind).toBe("none");
    expect(produce(s, (d) => void expect(setCompanyMailbox(d, { kind: "mailbox", address: "kein-at" })).toBe(false))).toBeTruthy();
  });

  it("Vorschläge nur aus echten Daten: gelesene Firmenpostfächer und Sammeladressen der Firma aus eingegangenen Mails", () => {
    const s = produce(seed(), (d) => {
      const domain = d.company.domain;
      const box = d.mailboxes.find((m) => m.kind === "personal" && m.ownerId === d.me)!;
      for (let i = 0; i < 3; i += 1) d.mails.push({ ...d.mails.find((m) => m.direction === "in")!, id: `m-info-${i}`, mailboxId: box.id, to: [{ name: "Info", email: `info@${domain}` }], cc: [] });
    });
    const list = mailboxSuggestions(s);
    expect(list.find((x) => x.source === "known")).toBeTruthy();
    const info = list.find((x) => x.address === `info@${s.company.domain}`);
    // info@ ist im Beispiel schon als Firmenpostfach gelesen – sonst käme es aus den Mails
    expect(info).toBeTruthy();
    // Personen werden nie vorgeschlagen
    expect(list.some((x) => s.people.some((p) => p.email.toLowerCase() === x.address))).toBe(false);
  });
});

describe("Projekte übernehmen", () => {
  it("Bezeichnung = Ordnername 1:1, Nummer leer, feste ID aus dem Ordner; automatisch erst nach der Einrichtung", () => {
    let s = produce(seedFirstStart("neu"), (d) => void beginFirstRun(d, "owner", at));
    const found = detectFolders(s);
    expect(found.length).toBeGreaterThan(2);
    const pick = found.slice(0, 2);
    s = produce(s, (d) => void adoptFolders(d, pick.map((f) => ({ candidateId: f.candidate.id, templateId: null })), at));
    for (const f of pick) {
      const p = s.projects.find((x) => x.id === adoptedProjectId(f.candidate.id))!;
      expect(p.name).toBe(f.candidate.name);
      expect(p.number).toBe("");
      // leicht: keine Microsoft-365-Objekte je Ordner
      expect(p.teamsChannelId ?? "").toBe("");
      expect(p.notebookId ?? "").toBe("");
    }
    // zweimal übernehmen erzeugt nichts Doppeltes
    const before = s.projects.length;
    s = produce(s, (d) => void adoptFolders(d, pick.map((f) => ({ candidateId: f.candidate.id })), at));
    expect(s.projects.length).toBe(before);
  });

  it("„Kein Projekt“ blendet einen unberührten Ordner aus und merkt ihn; bearbeitete Projekte bleiben", () => {
    let s = produce(seedFirstStart("neu"), (d) => void beginFirstRun(d, "owner", at));
    const base = s.setup?.projectsStorage ?? { kind: "sharepoint" as const, site: "x", library: "y", path: "", url: "https://x.example/sites/x/y" };
    s = produce(s, (d) => {
      adoptMainFolder(d, base, { projectId: "pf-1", name: "Archiv alt" });
      adoptMainFolder(d, base, { projectId: "pf-2", name: "Neubau Meier" });
    });
    expect(s.projects.find((p) => p.id === "pf-1")!.folderOnly).toBe(true);
    s = produce(s, (d) => void expect(excludeFolderProject(d, "pf-1", at)).toBe(true));
    expect(s.projects.some((p) => p.id === "pf-1")).toBe(false);
    expect(s.fileRoots.some((r) => r.projectId === "pf-1")).toBe(false);
    expect(s.folderCandidates!.find((c) => c.name === "Archiv alt")!.ignored).toBe(true);
    // im Projekt gearbeitet (Aufgabe): nicht still ausblenden
    s = produce(s, (d) => void d.tasks.push({ ...d.tasks[0]!, id: "t-x", projectId: "pf-2" }));
    s = produce(s, (d) => void expect(excludeFolderProject(d, "pf-2", at)).toBe(false));
    expect(s.projects.some((p) => p.id === "pf-2")).toBe(true);
  });
});

describe("Dieser PC", () => {
  it("synchronisierte Bibliothek → lokaler Pfad mit Unterordnern; nicht synchronisiert → null; Netzlaufwerk = Pfad", () => {
    const roots = [{ kind: "sharepoint" as const, label: "Lindner - Dokumente", path: "C:\\Users\\m\\Lindner\\Lindner - Dokumente", url: "https://musterbuero.sharepoint.com/sites/Lindner/Freigegebene%20Dokumente" }];
    expect(localPathOn(lib, roots, true)).toBe("C:\\Users\\m\\Lindner\\Lindner - Dokumente\\Extern\\Projekte");
    expect(localPathOn({ ...lib, url: "https://musterbuero.sharepoint.com/sites/Andere/Dokumente" }, roots, true)).toBeNull();
    expect(localPathOn({ kind: "network", site: "nas", library: "projekte", path: "2026", url: "\\\\nas\\projekte" }, [], true)).toBe("\\\\nas\\projekte\\2026");
  });
});

describe("Texte", () => {
  it("Englisch hat dieselben Schlüssel und Platzhalter", () => {
    const de = einrichtungDe as Record<string, unknown>;
    const en = einrichtungEn as Record<string, unknown>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    const holes = (x: unknown) => JSON.stringify(x).match(/\{[a-zA-Z]+\}/g)?.sort().join() ?? "";
    for (const k of Object.keys(de)) expect(`${k}: ${holes(en[k])}`).toBe(`${k}: ${holes(de[k])}`);
  });
});
