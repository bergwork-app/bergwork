// Team-Übersicht in der Einrichtung (Unternehmen › Team): eine Zeile „Firmenteam · 2 Besitzer · alle Kollegen drin“,
// zum Aufklappen. Einzeln steht nur, was abweicht, je mit einem Knopf (Rückmeldung 23.11.2026: ohne die Oberfläche oder
// die Einstellungen zu überladen). Stimmt alles, ist aufgeklappt nichts weiter zu sehen.

import { useState } from "react";
import { graphSync } from "../../graph/boot";
import type { State } from "../../domain/types";
import { companyTeam, prerequisites, teamSummary } from "../../domain/voraussetzungen";
import { ChevronDown, TriangleAlert, Users } from "../../ui/icons";
import { PrereqList } from "./Prereqs";
import { t } from "../../i18n";
import "../../i18n/voraussetzungen";
import "./voraussetzungen.css";

/** Abweichungen, die die Team-Übersicht zeigt (dieselben wie in der Aktivitätsanzeige plus die ruhigen) */
const TEAM_KINDS = new Set(["memberMissing", "teamUnknown", "olderApp", "ownerSingle", "stewardNotOwner", "storageTeam", "channelTeam", "notSynced", "notInTeam", "noTeam"]);

export function TeamOverview({ s }: { s: State }) {
  const [open, setOpen] = useState(false);
  // ohne Firmenteam steht darunter die Wahl; wartende Aufträge nennt die Aktivitätsanzeige
  if (companyTeam(s).none) return null;
  const write = !!graphSync()?.status().capabilities?.teamMembersWrite;
  const issues = prerequisites(s)
    .filter((p) => TEAM_KINDS.has(p.kind))
    .map((p) => (p.kind === "memberMissing" || p.kind === "stewardNotOwner" ? { ...p, write } : p));
  const sum = teamSummary(s);
  if (!sum.team && !issues.length) return null;
  const owners = sum.owners === null ? t("vor.summaryUnknown") : t("vor.summaryOwners", { count: sum.owners });
  const members = sum.owners === null ? "" : issues.length ? t("vor.summaryMissing", { count: issues.length }) : sum.allIn ? t("vor.summaryAllIn") : "";
  const line = [sum.team, owners, members].filter(Boolean).join(" · ");
  return (
    <div className="vor-team" data-issues={issues.length}>
      <button type="button" className={`vor-summary${issues.length ? " has-issues" : ""}`} aria-expanded={open} onClick={() => setOpen((x) => !x)} disabled={!issues.length}>
        {issues.length ? <TriangleAlert size={16} className="vor-summary-icon" /> : <Users size={16} className="vor-summary-icon" />}
        <span className="app-ellipsis">{line}</span>
        {issues.length > 0 && <ChevronDown size={14} className="vor-chevron" />}
      </button>
      {open && <PrereqList list={issues} />}
    </div>
  );
}
