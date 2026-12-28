// Stempeluhr-Leiste verschwand nach dem Update auf 0.1.19 (Rückmeldung 23.11.2026: unten fehlt die Leiste mit der
// Arbeitszeit). Ursache: Wer noch keine persönliche Einrichtung hatte (Stempeluhr = Standard
// an), bekam sie von Downloads, Einzusortieren, „Nur für mich“, Überordnern, Automationen, Verhalten, erstem Start …
// still angelegt – mit `timeTracking: false`. Hier: Florians Lage, die eine Anlege-Stelle, die Reparatur alter Stände,
// zwei Geräte mit verschiedenen Fassungen (einstellungen.json Format 2) und die übrigen Felder beim Anlegen.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { State } from "./types";
import { needsTimeClockRestore, personalSetupOf, restoreTimeClock, setTimeTracking, timeTrackingEnabled, updatePersonalSetup } from "./onboarding";
import { ensurePersonalSetup } from "./personal-setup";
import { setDownloadsCountMode, setDownloadsFolder } from "./downloads-edit";
import { setPrivate } from "./mail-share";
import { addProjectFolder } from "./project-bases";
import { setTabHidden } from "./modules";
import { setOldMailMonths, setPersonalBehavior, PRE_START_MAILS_SETTLED } from "./behavior";
import { saveAutomation } from "./automations";
import { includedMailboxIds, toggleMailbox } from "./onboarding-setup";
import { beginFirstRun } from "./firstrun";
import { startWaiting } from "./einrichtung";
import { setPinned } from "./pins";
import { applyPersonalDoc, personalToDoc, type PersonalDoc } from "../graph/docs";

/** Stand wie bei Florian unter 0.1.18: keine eigene persönliche Einrichtung, Stempeluhr (Standard) sichtbar */
function ohneEinrichtung(): State {
  const s = seed();
  delete s.personalSetup![s.me];
  return s;
}

/** Wege, die eine fehlende persönliche Einrichtung anlegen (bis 0.1.19 je mit eigenen Werten) */
const WEGE: [string, (s: State) => void][] = [
  ["Downloads-Ordner erkannt (Start am Desktop)", (s) => void setDownloadsFolder(s, { path: "C:\\Users\\florian\\Downloads", deviceId: "dev-pc", label: "Downloads", auto: true })],
  ["Downloads zählen umgestellt", (s) => setDownloadsCountMode(s, "all")],
  ["Konversation nur für mich", (s) => setPrivate(s, "conv-1", true, s.me)],
  ["eigener Projekt-Überordner", (s) => void addProjectFolder(s, { storage: { kind: "onedrive", site: "OneDrive", library: "Dokumente", url: "https://firma-my.sharepoint.com/personal/florian", path: "Eigene Projekte" } })],
  ["Reiter ausgeblendet", (s) => setTabHidden(s, "contacts", true)],
  ["persönliches Verhalten", (s) => setPersonalBehavior(s, PRE_START_MAILS_SETTLED, false)],
  ["Frist für alte Mails", (s) => setOldMailMonths(s, 3, "personal")],
  ["eigene Automation", (s) => saveAutomation(s, "personal", { id: "a-eigen", manifest: { id: "a-eigen", name: "Eigene", version: 1 }, code: "", enabled: true } as never)],
  ["erster Start (Einrichtung erneut geöffnet)", (s) => void beginFirstRun(s, "member")],
  ["Warten auf die Firmen-Einrichtung", (s) => startWaiting(s)],
  ["Projekt angeheftet", (s) => setPinned(s, s.projects[0]!.id, true)],
];

describe("Stempeluhr-Leiste bleibt (0.1.18 → 0.1.19-Wege)", () => {
  it("Florians Lage: ohne Einrichtung sichtbar, Downloads-Erkennung beim Start legt sie an – Leiste bleibt", () => {
    const s = ohneEinrichtung();
    expect(timeTrackingEnabled(s)).toBe(true);
    setDownloadsFolder(s, { path: "C:\\Users\\florian\\Downloads", deviceId: "dev-pc", label: "Downloads", auto: true });
    expect(s.personalSetup![s.me]).toBeDefined();
    // bis 0.1.19: false (still angelegt mit `timeTracking: false`)
    expect(timeTrackingEnabled(s)).toBe(true);
  });

  it.each(WEGE)("%s: Stempeluhr bleibt an, eigener Kalender und Postfächer wie vorher", (_name, weg) => {
    const s = ohneEinrichtung();
    const mailboxesBefore = includedMailboxIds(s);
    weg(s);
    expect(s.personalSetup![s.me], "Weg legt die Einrichtung an").toBeDefined();
    expect(timeTrackingEnabled(s)).toBe(true);
    expect(s.personalSetup![s.me]!.timeTracking).toBeUndefined();
    expect(personalSetupOf(s).calendarIds).toContain(s.me);
    expect(includedMailboxIds(s)).toEqual(mailboxesBefore);
    // gespeichert, nicht nur gelesen: eigenes und Firmenpostfach (bis 0.1.19 bei Downloads/Überordner `[]`)
    expect(s.personalSetup![s.me]!.mailboxIds).toEqual(expect.arrayContaining(["mb-alex", "mb-info"]));
    expect(needsTimeClockRestore(s)).toBe(false);
  });

  it("eine Anlege-Stelle: Standardwerte = Werte ohne Einrichtung", () => {
    const s = ohneEinrichtung();
    const without = personalSetupOf(s);
    const created = ensurePersonalSetup(s);
    expect(created).toEqual(without);
    expect(ensurePersonalSetup(s)).toBe(created);
    expect("timeTracking" in created).toBe(false);
    expect(created.mailboxIds).toEqual(["mb-alex", "mb-info"]);
    expect(created.calendarIds).toEqual([s.me]);
    expect(created.oneDriveConfirmed).toBe(false);
  });

  it("bewusste Wahl wird gespeichert und gilt; das Modul „Stempeluhr“ aus schlägt alles", () => {
    const s = ohneEinrichtung();
    setTimeTracking(s, false, new Date("2026-11-23T10:00:00Z"));
    expect(timeTrackingEnabled(s)).toBe(false);
    expect(s.personalSetup![s.me]!.timeClock).toEqual({ on: false, at: "2026-11-23T10:00:00.000Z" });
    // Spiegel für 0.1.19 und älter
    expect(s.personalSetup![s.me]!.timeTracking).toBe(false);
    // andere Änderungen danach überstimmen die Wahl nicht
    updatePersonalSetup(s, { areaCount: "all" });
    setDownloadsCountMode(s, "all");
    expect(timeTrackingEnabled(s)).toBe(false);
    setTimeTracking(s, true);
    expect(timeTrackingEnabled(s)).toBe(true);
    s.setup!.modules = { time: false };
    expect(timeTrackingEnabled(s)).toBe(false);
  });
});

describe("Reparatur alter Stände", () => {
  /** Stand nach 0.1.19: still angelegt mit `timeTracking: false`, keine bewusste Wahl */
  function kaputt(): State {
    const s = ohneEinrichtung();
    s.personalSetup![s.me] = { oneDriveConfirmed: false, mailboxIds: [], calendarIds: [s.me], timeTracking: false, downloads: { from: "2026-11-23T08:00:00Z" } };
    return s;
  }

  it("altes `timeTracking: false` ohne Wahl: Leiste wieder an, einmal melden, „Ausblenden“ schaltet bewusst aus", () => {
    const s = kaputt();
    expect(timeTrackingEnabled(s)).toBe(true);
    expect(needsTimeClockRestore(s)).toBe(true);
    restoreTimeClock(s, new Date("2026-11-23T12:00:00Z"));
    expect(needsTimeClockRestore(s)).toBe(false);
    expect(s.personalSetup![s.me]!.timeClock).toEqual({ on: true, at: "2026-11-23T12:00:00.000Z" });
    // Spiegel: ältere Geräte (0.1.19) lesen `timeTracking` und zeigen die Leiste auch
    expect(s.personalSetup![s.me]!.timeTracking).toBe(true);
    // „Ausblenden“ im Hinweis
    setTimeTracking(s, false);
    expect(timeTrackingEnabled(s)).toBe(false);
    expect(needsTimeClockRestore(s)).toBe(false);
    // kein zweites Mal
    restoreTimeClock(s);
    expect(timeTrackingEnabled(s)).toBe(false);
  });

  it("bewusst ausgeschaltet (mit Wahl) bleibt aus, ohne Hinweis", () => {
    const s = ohneEinrichtung();
    setTimeTracking(s, false);
    expect(needsTimeClockRestore(s)).toBe(false);
    restoreTimeClock(s);
    expect(timeTrackingEnabled(s)).toBe(false);
  });

  it("altes `mailboxIds: []` (Downloads, Überordner bis 0.1.19): Firmenpostfach wieder einbezogen", () => {
    const s = kaputt();
    expect(s.personalSetup![s.me]!.mailboxIds).toEqual([]);
    expect(includedMailboxIds(s)).toEqual(["mb-alex", "mb-info"]);
  });

  it("Firmenpostfach bewusst abgewählt bleibt abgewählt – auch ausgehend von einem alten `[]`", () => {
    const s = kaputt();
    toggleMailbox(s, "mb-info", false);
    expect(s.personalSetup![s.me]!.mailboxIds).toEqual(["mb-alex"]);
    expect(includedMailboxIds(s)).toEqual(["mb-alex"]);
    toggleMailbox(s, "mb-info", true);
    expect(includedMailboxIds(s).sort()).toEqual(["mb-alex", "mb-info"]);
    // eine gespeicherte Wahl ist nie leer (eigenes Postfach immer dabei)
    toggleMailbox(s, "mb-alex", false);
    expect(s.personalSetup![s.me]!.mailboxIds.length).toBeGreaterThan(0);
  });

  it("Modul „Stempeluhr“ im Unternehmen aus: kein Hinweis", () => {
    const s = kaputt();
    s.setup!.modules = { time: false };
    expect(needsTimeClockRestore(s)).toBe(false);
  });
});

describe("zwei Geräte, verschiedene Fassungen (einstellungen.json Format 2)", () => {
  /** einstellungen.json wie von einem anderen Gerät geschrieben, auf diesem Gerät angewandt */
  const viaDatei = (from: State, to: State) => applyPersonalDoc(to, JSON.parse(JSON.stringify(personalToDoc(from))) as PersonalDoc);

  it("0.1.19-Gerät hat still `false` geschrieben: dieses Gerät zeigt die Leiste und meldet einmal", () => {
    const alt = ohneEinrichtung();
    alt.personalSetup![alt.me] = { oneDriveConfirmed: false, mailboxIds: [], calendarIds: [alt.me], timeTracking: false };
    const neu = ohneEinrichtung();
    viaDatei(alt, neu);
    expect(timeTrackingEnabled(neu)).toBe(true);
    expect(needsTimeClockRestore(neu)).toBe(true);
  });

  it("Wahl auf dem einen Gerät gilt auf dem anderen; ein 0.1.19-Gerät, das danach still `false` schreibt, überstimmt sie nicht", () => {
    const pc = ohneEinrichtung();
    setTimeTracking(pc, true);
    const laptop = ohneEinrichtung();
    viaDatei(pc, laptop);
    expect(timeTrackingEnabled(laptop)).toBe(true);
    expect(needsTimeClockRestore(laptop)).toBe(false);
    // 0.1.19 kennt `timeClock` nicht, behält den Schlüssel aber (Format 2 je Feld) und setzt nur `timeTracking`
    const doc = personalToDoc(pc);
    doc["setup.timeTracking"] = false;
    applyPersonalDoc(laptop, doc);
    expect(timeTrackingEnabled(laptop)).toBe(true);
    // bewusst aus am PC: kommt am Laptop an
    setTimeTracking(pc, false);
    viaDatei(pc, laptop);
    expect(timeTrackingEnabled(laptop)).toBe(false);
  });

  it("0.1.19 liest den Spiegel: nach der Reparatur `timeTracking: true` in der Datei", () => {
    const s = ohneEinrichtung();
    s.personalSetup![s.me] = { oneDriveConfirmed: false, mailboxIds: [], calendarIds: [s.me], timeTracking: false };
    restoreTimeClock(s);
    const doc = personalToDoc(s);
    expect(doc["setup.timeTracking"]).toBe(true);
    expect(doc["setup.timeClock"]).toMatchObject({ on: true });
  });
});
