// Mitgelieferte Unternehmensvorlagen (Daten, JSON). Die Branchenpakete sind aus den beiden
// Beispielmandanten abgeleitet (company-presets.test.ts prüft das, `UPDATE_PRESETS=1` schreibt sie neu), „Allgemein“
// entsteht in Nutzersprache aus den Standardwerten. Später kommen Pakete auch aus dem App-Store.

import { generalPreset, parsePreset, type CompanyPreset } from "../company-presets";
import { currentLang, t as tr } from "../../i18n";

export interface PresetEntry {
  id: string;
  name: string;
  description: string;
  icon: string;
  load(): Promise<CompanyPreset>;
}

const fromJson = async (raw: Promise<{ default: string }>) => {
  const p = parsePreset((await raw).default);
  if (!p) throw new Error("preset");
  // Inhalte in Nutzersprache (Pakete liegen deutsch vor, englisch über presets/en.ts)
  return currentLang() === "en" ? (await import("./en")).localizePreset(p) : p;
};

export const PRESETS: PresetEntry[] = [
  { id: "allgemein", get name() { return tr("presets.generalName"); }, get description() { return tr("presets.generalDescription"); }, icon: "briefcase", load: async () => generalPreset() },
  { id: "oebvi", get name() { return tr("presets.oebviName"); }, get description() { return tr("presets.oebviDescription"); }, icon: "map", load: () => fromJson(import("./oebvi.json?raw")) },
  { id: "agentur", get name() { return tr("presets.agencyName"); }, get description() { return tr("presets.agencyDescription"); }, icon: "palette", load: () => fromJson(import("./agentur.json?raw")) },
];
