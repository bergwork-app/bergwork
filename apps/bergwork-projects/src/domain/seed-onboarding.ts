// Prüfmandanten für den ersten Start (`?seed=neu`, `?seed=beitritt`, store/variant.ts): dieselben Beispieldaten,
// aber vor der Anmeldung. „neu“ = Chef eines Büros, das Bergwork noch nicht nutzt: keine Einrichtung, keine
// Projekte, keine Vorlagen – die Projektordner liegen schon in der Ablage (Ordner ohne Projekt), die Mails sind
// unsortiert; die Administratorrechte im Mandanten hat die externe IT. „beitritt“ = Mitarbeiterin eines Büros, das
// schon eingerichtet ist, ohne persönliche Einrichtung.

import type { FolderCandidate, State, TemplateFolder } from "./types";
import { seed } from "./seed";
import { emptySeed } from "./seed-edge";
import { currentLang, inLang, seedCatalog } from "../i18n";
import { L, withSeedTexts } from "./seed-texts";
import { companySetup, childStorage } from "./workspace";

export type FirstStartVariant = "neu" | "beitritt";

const f = (name: string, ...children: TemplateFolder[]): TemplateFolder => ({ name: L(name, "folder"), children });

/** In der App-Sprache wie die Standarddaten (ohne geladenen Katalog: deutsch) */
export function seedFirstStart(variant: FirstStartVariant): State {
  const lang = currentLang();
  const catalog = seedCatalog("standard", lang);
  return inLang(catalog === undefined ? "de" : lang, () => withSeedTexts(catalog ?? null, () => (variant === "neu" ? ownerStart() : memberStart())));
}

function ownerStart(): State {
  const projects = seed().projects;
  const s = emptySeed();
  const chef = s.people.find((p) => p.msRoles?.includes("global-admin"))!;
  // Globaler Admin ist die IT-Firma (nicht im Team); der Chef besitzt das Team
  chef.msRoles = (chef.msRoles ?? []).filter((r) => r !== "global-admin");
  s.me = chef.id;
  s.signedIn = false;
  const base = companySetup(s).projectsStorage;
  delete s.setup;
  delete s.personalSetup;
  s.templates = [];
  // Vorhandene Projektordner der Ablage (ohne Bergwork-Datei) – je Projekt ein Ordner wie in der Explorer-Ablage
  const at = new Date();
  const folders = [f("01_Eingang"), f("02_Ausgang"), f("03_Messung"), f("04_Planung"), f("11_Dokumente")];
  const extra: FolderCandidate[] = projects.slice(0, 5).map((p, i) => {
    const name = `${p.number} ${p.name}`.trim();
    return { id: `fc-start-${p.id}`, name, storage: childStorage(base, name), modifiedAt: new Date(at.getTime() - (i + 2) * 86_400_000).toISOString(), modifiedBy: p.ownerId || chef.id, folders, files: [] };
  });
  s.folderCandidates = [...extra, ...(s.folderCandidates ?? [])];
  return s;
}

function memberStart(): State {
  const s = seed();
  const me = s.people.find((p) => p.id !== s.me && !p.msRoles?.includes("team-owner") && p.msRoles?.includes("shared-mailbox-full-access")) ?? s.people.find((p) => p.id !== s.me)!;
  s.me = me.id;
  s.signedIn = false;
  if (s.personalSetup) delete s.personalSetup[me.id];
  return s;
}
