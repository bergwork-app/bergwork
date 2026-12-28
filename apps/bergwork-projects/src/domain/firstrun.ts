// Erster Start: Pfad erkennen (Unternehmen einrichten / beitreten / lokal / Beispieldaten), Schritte mit Fortschritt
// (jeder überspringbar, nichts Pflicht), Abschluss; dazu Rundgang (Kapitel) und einmalige Kontext-Tipps.
// Gespeichert je Person in `personalSetup[me].firstRun` – nach einem Neustart geht es dort weiter.
// Erklärtexte nehmen die Werte des Unternehmens (gewählte Vorlage), nie feste Namen.

import type { FirstRun, ID, ModuleId, State } from "./types";
import { beginnFesthalten } from "./beginn";
import { confirmOneDrive, ensureSetup, personalSetupOf, timeTrackingEnabled, updatePersonalSetup } from "./onboarding";
import { companySetup, storageLabel } from "./workspace";
import { moduleOn } from "./modules";
import { companyWorkflow } from "./status";
import { sharesProjectMails } from "./mail-share";
import { nextNumber, numberSchemeOf } from "./numbering";

export type FirstRunPath = FirstRun["path"];

/** Schritte je Pfad (Willkommen und Anmeldung liegen davor auf der Anmeldeseite) */
/**
 * Schritte je Pfad (ABLAUF.md 20.11.2026): wer einrichtet – Hauptablage, Projekte übernehmen, Firmenpostfach, Team &
 * Rechte, Vorlage, Programme, Persönlich, Dieser PC; wer dazukommt – nur Persönlich und Dieser PC.
 */
export const FIRST_RUN_STEPS: Record<FirstRunPath, string[]> = {
  owner: ["role", "storage", "import", "mailbox", "team", "preset", "modules", "personal", "device", "summary"],
  member: ["role", "personal", "device", "summary"],
  local: ["role", "preset", "modules", "personal", "summary"],
  demo: [],
};

export const firstRunOf = (s: State, userId: ID = s.me): FirstRun | undefined => s.personalSetup?.[userId]?.firstRun;

/** Gibt es für dieses Unternehmen schon eine Bergwork-Einrichtung (Einrichtungsdatei in Microsoft 365 bzw. abgeschlossen)? */
export const companyExists = (s: Pick<State, "setup" | "graph">) => !!s.setup?.completedAt || !!s.graph?.docs?.setup;

/** Pfad nach der Anmeldung: wer zuerst kommt, richtet ein; gibt es die Einrichtung schon, tritt man bei */
export function detectPath(s: State, local: boolean): FirstRunPath {
  if (local) return "local";
  return companyExists(s) ? "member" : "owner";
}

/** Onboarding beginnen bzw. fortsetzen (ein offener Durchlauf bleibt, wie er war) */
export function beginFirstRun(s: State, path: FirstRunPath, now = new Date()): FirstRun {
  const cur = firstRunOf(s);
  if (cur && !cur.doneAt && !cur.skippedAt && cur.path !== "demo") return cur;
  // Wer die persönliche Einrichtung schon abgeschlossen hat (anderes Gerät), sieht nur das Rundgang-Angebot
  const done = !!personalSetupOf(s).completedAt && path !== "demo";
  const next: FirstRun = {
    path,
    step: FIRST_RUN_STEPS[path][0] ?? "",
    startedAt: now.toISOString(),
    ...(done ? { doneAt: now.toISOString() } : {}),
    tour: cur?.tour ?? { seen: [] },
    tips: cur?.tips ?? { seen: [] },
  };
  updatePersonalSetup(s, { firstRun: next });
  // Beginn mit berg:work gleich mit dem Start der Einrichtung, Zeitpunkt des ersten Abgleichs (#412, domain/beginn.ts)
  beginnFesthalten(s, s.graph?.personalFirstRead);
  // OneDrive als „Meine Dateien“ ist Standard (abwählbar); lokal ist der OneDrive-Ordner schon die eigene Ablage
  if (!done && (path === "owner" || path === "member")) confirmOneDrive(s);
  return next;
}

function patch(s: State, p: Partial<FirstRun>) {
  const cur = firstRunOf(s);
  if (!cur) return;
  updatePersonalSetup(s, { firstRun: { ...cur, ...p } });
}

/** Pfad wechseln (Schritt „Rolle“: doch beitreten statt einrichten) */
export function setFirstRunPath(s: State, path: FirstRunPath) {
  patch(s, { path, step: FIRST_RUN_STEPS[path][0] ?? "" });
}

export function goToStep(s: State, step: string) {
  patch(s, { step });
}

export const stepIndex = (fr: FirstRun) => Math.max(0, FIRST_RUN_STEPS[fr.path].indexOf(fr.step));

/** Nächster Schritt; `skip` merkt ihn als übersprungen (Zusammenfassung zeigt „offen“) */
export function nextStep(s: State, skip = false) {
  const fr = firstRunOf(s);
  if (!fr) return;
  const steps = FIRST_RUN_STEPS[fr.path];
  const i = stepIndex(fr);
  const skipped = skip ? Array.from(new Set([...(fr.skipped ?? []), fr.step])) : (fr.skipped ?? []).filter((x) => x !== fr.step);
  patch(s, { step: steps[Math.min(i + 1, steps.length - 1)]!, skipped });
}

export function prevStep(s: State) {
  const fr = firstRunOf(s);
  if (!fr) return;
  const steps = FIRST_RUN_STEPS[fr.path];
  patch(s, { step: steps[Math.max(stepIndex(fr) - 1, 0)]! });
}

export function setPresetChoice(s: State, presetId: string | undefined) {
  patch(s, { presetId });
}

/** Fertig: Einrichtung gilt als abgeschlossen (Unternehmen nur im Chef-Pfad) – ohne Admin-Zustimmung als Bedingung */
export function finishFirstRun(s: State, now = new Date()) {
  const fr = firstRunOf(s);
  if (!fr) return;
  if (fr.path === "owner" || fr.path === "local") {
    const setup = ensureSetup(s);
    setup.completedAt ??= now.toISOString();
    setup.completedBy ??= s.me;
  }
  // persönliche Einrichtung abgeschlossen – die Wahl der Schritte (z. B. OneDrive aus) bleibt
  updatePersonalSetup(s, { completedAt: now.toISOString() });
  patch(s, { doneAt: now.toISOString(), step: "summary" });
}

/**
 * Banner „… hat berg:work eingerichtet – beitreten“ bzw. „Firmenordner wählen“: Einrichtung beim Schritt „Start“ des
 * Mitarbeiter-Pfads wieder öffnen (Persönliches bleibt, wie es ist)
 */
export function reopenAsMember(s: State, now = new Date()) {
  const cur = firstRunOf(s);
  updatePersonalSetup(s, { firstRun: { ...(cur ?? { startedAt: now.toISOString(), tour: { seen: [] }, tips: { seen: [] } }), path: "member", step: "role", doneAt: undefined, skippedAt: undefined } });
}

/**
 * Kontomenü „Einrichtung erneut öffnen“: Durchlauf beim Schritt „Start“ mit dem passenden Pfad (eingerichtet → beitreten
 * bzw. als Verwalter einrichten). Alle Entscheidungen bleiben, jeder Schritt ist einzeln anspringbar.
 */
export function reopenFirstRun(s: State, now = new Date()) {
  const cur = firstRunOf(s);
  const path: FirstRunPath = cur?.path === "local" ? "local" : detectPath(s, false);
  updatePersonalSetup(s, { firstRun: { ...(cur ?? { startedAt: now.toISOString(), tour: { seen: [] }, tips: { seen: [] } }), path, step: "role", doneAt: undefined, skippedAt: undefined } });
}

/** „Später einrichten“: alles bleibt auf den Standardwerten, Einstellungen jederzeit erreichbar */
export function skipFirstRun(s: State, now = new Date()) {
  patch(s, { skippedAt: now.toISOString() });
}

/** Onboarding auf dem Bildschirm (nicht für Beispieldaten-Rundgang) */
export function needsFirstRun(s: State): boolean {
  const fr = firstRunOf(s);
  return !!fr && fr.path !== "demo" && !fr.doneAt && !fr.skippedAt;
}

/** Onboarding-Ebene laden (Einrichtung, Rundgang-Angebot oder Kontext-Tipps) – ohne Durchlauf nie */
export function onboardingLayerActive(s: State): boolean {
  const fr = firstRunOf(s);
  if (!fr) return false;
  return needsFirstRun(s) || tourOffered(s) || tipsActive(s);
}

// ---------------------------------------------------------------- Rundgang

export interface TourChapter {
  id: string;
  /** nur, wenn das Modul genutzt wird */
  module?: ModuleId;
}

export const TOUR: TourChapter[] = [
  { id: "projects" },
  { id: "intake" },
  { id: "work", module: "tasks" },
  { id: "drag" },
  { id: "commands" },
  { id: "sharedMail" },
  { id: "time", module: "time" },
  { id: "templates" },
];

/** Kapitel für dieses Unternehmen (abgeschaltete Module fehlen) */
export function tourChapters(s: State): TourChapter[] {
  return TOUR.filter((c) => {
    if (c.id === "time") return timeTrackingEnabled(s);
    if (c.id === "sharedMail") return sharesProjectMails(s);
    return !c.module || moduleOn(s, c.module);
  });
}

/** Angebot „Rundgang ansehen?“ nach dem Onboarding bzw. beim Start mit Beispieldaten */
export function tourOffered(s: State): boolean {
  const fr = firstRunOf(s);
  if (!fr || needsFirstRun(s)) return false;
  return (!!fr.doneAt || !!fr.skippedAt || fr.path === "demo") && !fr.tour?.doneAt && !fr.tour?.skippedAt && !fr.tour?.chapter;
}

export function openTourChapter(s: State, id: string) {
  const fr = firstRunOf(s);
  if (!fr) return;
  const tour = fr.tour ?? { seen: [] };
  patch(s, { tour: { ...tour, chapter: id, seen: Array.from(new Set([...tour.seen, id])) } });
}

export function finishTour(s: State, now = new Date()) {
  const fr = firstRunOf(s);
  if (!fr) return;
  patch(s, { tour: { ...(fr.tour ?? { seen: [] }), doneAt: now.toISOString() } });
}

export function skipTour(s: State, now = new Date()) {
  const fr = firstRunOf(s);
  if (!fr) return;
  patch(s, { tour: { ...(fr.tour ?? { seen: [] }), skippedAt: now.toISOString() } });
}

/** Rundgang später wieder aufrufen (Hilfe › Rundgang): legt einen Durchlauf an, falls es keinen gibt */
export function ensureTourRecord(s: State, now = new Date()) {
  if (!firstRunOf(s)) updatePersonalSetup(s, { firstRun: { path: "demo", step: "", startedAt: now.toISOString(), doneAt: now.toISOString(), tour: { seen: [] }, tips: { seen: [], off: true } } });
}

// ---------------------------------------------------------------- Kontext-Tipps

export interface TipDef {
  id: string;
  /** Reiter, auf dem der Tipp erscheint (`*` = überall) */
  tab: string;
  /** Bereich: persönlich, Unternehmen, Projekt */
  scope?: "personal" | "company" | "project";
  /** CSS-Selektor des Elements, an dem der Tipp steht */
  anchor: string;
}

export const TIPS: TipDef[] = [
  { id: "intakeCount", tab: "*", anchor: ".area-row" },
  { id: "assignMail", tab: "mail", scope: "personal", anchor: ".ml-assign" },
  { id: "projectTabs", tab: "*", scope: "project", anchor: ".tabs [role='tab'][aria-selected='true']" },
  { id: "commandPalette", tab: "*", anchor: ".titlebar-search" },
];

export function tipsActive(s: State): boolean {
  const fr = firstRunOf(s);
  return !!fr && (!!fr.doneAt || !!fr.skippedAt) && !fr.tips?.off && !needsFirstRun(s) && TIPS.some((x) => !fr.tips?.seen.includes(x.id));
}

/** Nächster offener Tipp für den aktuellen Ort */
export function pendingTips(s: State, place: { tab: string; scope: "personal" | "company" | "project" }): TipDef[] {
  const fr = firstRunOf(s);
  if (!fr || !tipsActive(s)) return [];
  return TIPS.filter((x) => !fr.tips?.seen.includes(x.id) && (x.tab === "*" || x.tab === place.tab) && (!x.scope || x.scope === place.scope));
}

export function markTipSeen(s: State, id: string) {
  const fr = firstRunOf(s);
  if (!fr) return;
  const tips = fr.tips ?? { seen: [] };
  patch(s, { tips: { ...tips, seen: Array.from(new Set([...tips.seen, id])) } });
}

export function setTipsOff(s: State, off: boolean) {
  const fr = firstRunOf(s);
  if (!fr) return;
  patch(s, { tips: { ...(fr.tips ?? { seen: [] }), off, ...(off ? {} : { seen: [] }) } });
}

// ---------------------------------------------------------------- Vollen Umfang / IT

export function setItAddress(s: State, address: string) {
  patch(s, { itAddress: address.trim() });
}

export function markGuideCreated(s: State, now = new Date()) {
  patch(s, { guideAt: now.toISOString() });
}

export function markChecked(s: State, now = new Date()) {
  patch(s, { checkedAt: now.toISOString() });
}

// ---------------------------------------------------------------- Werte des Unternehmens für Erklärtexte

export interface CompanyFacts {
  /** Status in Reihenfolge (ohne Verworfen) */
  statuses: string[];
  templates: { name: string; variables: string[] }[];
  nextNumber: string;
  storage: string;
  modules: ModuleId[];
}

export function companyFacts(s: State): CompanyFacts {
  const workflow = companyWorkflow(s).filter((x) => x.kind !== "canceled");
  return {
    statuses: workflow.map((x) => x.name),
    templates: s.templates.filter((x) => x.active).map((x) => ({ name: x.name, variables: x.variables.map((v) => v.label) })),
    nextNumber: nextNumber(s, numberSchemeOf(s)),
    storage: storageLabel(companySetup(s).projectsStorage),
    modules: (["tasks", "chat", "notes", "time", "insights"] as ModuleId[]).filter((m) => moduleOn(s, m)),
  };
}
