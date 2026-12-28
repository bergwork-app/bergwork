// Texte und Knopf je Voraussetzung (domain/voraussetzungen.ts) und ihr gemeinsamer Hinweis (platform/hinweise.ts).
// Ohne Oberflächen-Abhängigkeiten: der Abgleich meldet die Hinweise, bevor eine Ansicht geladen ist.

import type { Prereq } from "../../domain/voraussetzungen";
import type { HinweisInit, HinweisWer } from "../../platform/hinweise";
import { fmtDate } from "../../domain/dates";
import { msArtOf, msGrund } from "../../domain/ms-pruefung";
import { t } from "../../i18n";
import "../../i18n/voraussetzungen";

export type Label = "vor.request" | "vor.recheck" | "vor.chooseTeam" | "vor.add" | "vor.grant" | "vor.remind" | "vor.update" | "vor.makeOwner" | "vor.openTeams" | "vor.chooseChannel" | "vor.setUp" | "vor.askAccess" | "vor.askSteward" | "vor.askShare" | "vor.share" | "vor.shareCalendar" | "vor.openExchange" | "vor.openPlanner";

/** Beschriftung des Knopfs (null = kein Knopf) */
export function prereqLabel(p: Prereq): Label | null {
  switch (p.kind) {
    case "notInTeam":
      return p.requested ? "vor.recheck" : "vor.request";
    case "noTeam":
    case "storageTeam":
      return "vor.chooseTeam";
    case "memberMissing":
      return "vor.add";
    case "teamUnknown":
      return "vor.grant";
    case "olderApp":
    case "notSynced":
      return p.email ? "vor.remind" : null;
    case "newerApp":
      return "vor.update";
    case "stewardNotOwner":
      return "vor.makeOwner";
    case "ownerSingle":
      return "vor.openTeams";
    case "channelTeam":
      return p.projects?.length ? "vor.chooseChannel" : null;
    case "selfNotSynced":
      return "vor.setUp";
    case "noStorageAccess":
      return "vor.askAccess";
    case "mailboxDenied":
      return "vor.askSteward";
    case "calendarDenied":
      return "vor.askShare";
    case "storageRequest":
      return "vor.share";
    case "calendarRequest":
      return "vor.shareCalendar";
    case "mailboxRequest":
      return "vor.openExchange";
    case "planBlocked":
      return "vor.openPlanner";
  }
}

/** Text der Zeile */
export function prereqText(p: Prereq): string {
  const name = p.name || p.email || "";
  switch (p.kind) {
    case "notInTeam":
      return p.count ? t("vor.notInTeamWaiting", { team: p.team ?? "", count: p.count }) : t("vor.notInTeam", { team: p.team ?? "" });
    case "noTeam":
      return t("vor.noTeam", { count: p.count ?? 0 });
    case "memberMissing":
      return p.requested ? t("vor.memberMissingRequested", { name }) : t("vor.memberMissing", { name });
    case "teamUnknown":
      return t("vor.teamUnknown");
    case "olderApp":
      return p.app ? t("vor.olderApp", { name, app: p.app }) : t("vor.olderAppUnknown", { name });
    case "newerApp":
      return t("vor.newerApp", { name, app: p.app ?? "" });
    case "ownerSingle":
      return t("vor.ownerSingle");
    case "stewardNotOwner":
      return t("vor.stewardNotOwner", { name });
    case "storageTeam":
      return t("vor.storageTeam", { team: p.team ?? "" });
    case "channelTeam":
      return t("vor.channelTeam", { count: p.projects?.length ?? 0 });
    case "notSynced":
      return t("vor.notSynced", { name });
    case "selfNotSynced":
      return t("vor.selfNotSynced");
    case "noStorageAccess":
      return t("vor.noStorageAccess");
    case "mailboxDenied":
      return t("vor.mailboxDenied", { address: p.address ?? "" });
    case "calendarDenied":
      return t("vor.calendarDenied", { names: p.name ?? "", count: p.people?.length ?? 0 });
    case "storageRequest":
      return t("vor.storageRequest", { name });
    case "calendarRequest":
      return t("vor.calendarRequest", { name });
    case "mailboxRequest":
      return t("vor.mailboxRequest", { name });
    case "planBlocked":
      return t("vor.planBlocked", { name, count: p.count ?? 0 });
  }
}

/** Tooltip (Erklärung nur hier) */
export function prereqTip(p: Prereq): string {
  const name = p.name || p.email || "";
  const when = p.requested ? t("vor.requested", { date: fmtDate(p.requested) }) : "";
  switch (p.kind) {
    case "notInTeam":
      return [t("vor.notInTeamTip"), when].filter(Boolean).join(" · ");
    case "noTeam":
      return t("vor.noTeamTip");
    case "memberMissing":
      return [t("vor.memberMissingTip", { name }), when].filter(Boolean).join(" · ");
    case "teamUnknown":
      return t("vor.teamUnknownTip");
    case "olderApp":
      return t("vor.olderAppTip");
    case "newerApp":
      return t("vor.newerAppTip");
    case "ownerSingle":
      return t("vor.ownerSingleTip");
    case "storageTeam":
      return t("vor.storageTeamTip");
    case "notSynced":
      return t("vor.notSyncedTip");
    case "selfNotSynced":
      return t("vor.selfNotSyncedTip");
    case "noStorageAccess":
      return t("vor.noStorageAccessTip");
    default:
      return "";
  }
}

/** Wer es beheben kann (Marke am Hinweis) */
const WER: Record<Prereq["kind"], HinweisWer> = {
  notInTeam: "teambesitzer",
  noTeam: "verwalter",
  memberMissing: "du",
  teamUnknown: "it",
  olderApp: "kollege",
  newerApp: "du",
  ownerSingle: "du",
  stewardNotOwner: "du",
  storageTeam: "du",
  channelTeam: "du",
  notSynced: "kollege",
  selfNotSynced: "du",
  noStorageAccess: "verwalter",
  mailboxDenied: "it",
  calendarDenied: "kollege",
  storageRequest: "du",
  calendarRequest: "du",
  mailboxRequest: "du",
  planBlocked: "du",
};

/** Blockiert etwas (roter Punkt) oder läuft es eingeschränkt weiter */
const WARNUNG = new Set<Prereq["kind"]>(["olderApp", "newerApp", "ownerSingle", "stewardNotOwner", "storageTeam", "channelTeam", "notSynced", "teamUnknown", "selfNotSynced", "mailboxDenied", "calendarDenied", "storageRequest", "calendarRequest", "mailboxRequest", "planBlocked"]);

/** Gemeinsamer Hinweis einer Voraussetzung: was (kurz), wer behebt es, ein Knopf (lädt die Aktion erst beim Klick) */
export function prereqHinweis(p: Prereq): HinweisInit {
  const label = prereqLabel(p);
  const id = p.pruefIds?.length === 1 ? p.pruefIds[0]! : undefined;
  const g = id && p.pruefung ? msGrund(msArtOf(id), p.pruefung) : null;
  const warum = g ? t(`ms.grund.${g}` as "ms.grund.unbekannt") : undefined;
  const meldung = g === "nurFreiGebucht" || g === "nurTitel" ? t(`ms.meldung.${g}`, { name: p.name ?? "" }) : "";
  // Bitte eines Kollegen: „Erledigt“ blendet sie aus (sonst bliebe sie bis zu 30 Tage)
  const done = p.messageId ? [{ label: t("vor.done"), run: () => import("./actions").then((m) => m.markHandled(p.messageId!)) }] : [];
  return {
    // i18n-ignore-start (Schlüssel und Arten, keine Texte)
    key: `vor:${p.id}`,
    bereich: "einrichtung",
    was: prereqText(p),
    wer: p.self ? "du" : WER[p.kind],
    schwere: WARNUNG.has(p.kind) ? "warnung" : "fehler",
    // i18n-ignore-end
    // Grund aus der Prüfstelle (domain/ms-pruefung.ts), z. B. „nur Frei/Gebucht freigegeben“
    ...(warum ? { warum } : {}),
    // erfüllt → verschwindet von selbst (nächster Abgleich)
    vonSelbst: true,
    detail: [prereqTip(p), meldung].filter(Boolean).join(" · "),
    aktionen: [
      // außenwirkung: „Aufnahme anfragen“ schickt den Teambesitzern eine Teams-Nachricht – Empfänger im Tooltip
      ...(label ? [{ label: t(label), tip: label === "vor.request" && p.owners?.length ? t("vor.requestTip", { names: p.owners.join(", ") }) : undefined, run: () => import("./actions").then((m) => m.runPrereq(p)) }] : []),
      // „Neu prüfen“: sofort live, Ergebnis als Meldung (Rückmeldung 24.11.2026)
      ...(p.pruefIds?.length ? [{ label: t("ms.recheck"), run: () => import("./pruefen").then((m) => m.neuPruefen(p.pruefIds!, { laut: true })) }] : []),
      // ohne Schreibrecht auf Teammitglieder: die eine Stelle, an der die optionale Berechtigung vorgeschlagen wird
      ...((p.kind === "memberMissing" || p.kind === "stewardNotOwner") && p.write === false ? [{ label: t("vor.allowWrite"), run: () => import("./actions").then((m) => m.allowTeamWrite()) }] : []),
      ...done,
    ],
  };
}
