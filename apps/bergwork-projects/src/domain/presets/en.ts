// Englische Fassung der Branchenpakete. Die Pakete werden aus den (deutschen) Beispielmandanten abgeleitet; bei
// englischer Oberfläche übersetzt `localizePreset` alle Anzeigetexte (Status, Ordner, Vorlagen, Aufgaben, Rollen,
// Eigenschaften, Kategorien, Mailentwürfe) über das Wörterbuch presets/en.json und stellt Platzhalter auf die englische
// Schreibweise um. Schlüssel (Rollen, Eigenschaften, Verhalten) bleiben gleich. company-presets.test.ts prüft, dass
// jeder Anzeigetext einen Eintrag hat – ein neuer Text im Beispielmandanten fällt dort auf.

import type { CompanyPreset } from "../company-presets";
import type { TemplateFolder } from "../types";
import { localize } from "../templates";
import { tokensIn } from "../workspace";
import dictionary from "./en.json?raw";

/** Wörterbuch Deutsch → Englisch (Daten der Pakete, presets/en.json) */
export const PRESET_EN: Record<string, string> = JSON.parse(dictionary);

/** Fehlende Einträge (für den Test); sonst bleibt der deutsche Text stehen */
export const missingEn = new Set<string>();

function en(text: string): string;
function en(text: string | undefined): string | undefined;
function en(text: string | undefined) {
  if (text === undefined || text === "") return text;
  const hit = PRESET_EN[text];
  if (hit === undefined) missingEn.add(text);
  return hit ?? text;
}

/** Pfad aus Ordnernamen und Platzhaltern (Anhangsregel, Ordnermuster) */
const pathEn = (path: string) => tokensIn(path.split("/").map((seg) => (/^[^{}]+$/.test(seg) ? en(seg) : seg)).join("/"), "en");
const numberEn = (scheme: string) => scheme.replace(/\{JJJJ\}/g, "{YYYY}").replace(/\{JJ\}/g, "{YY}");
const foldersEn = (folders: TemplateFolder[]): TemplateFolder[] => folders.map((f) => ({ ...f, name: en(f.name), children: foldersEn(f.children ?? []) }));
const mapValues = <T extends Record<string, string | undefined>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, en(v)])) as T;

/** Paket in englischer Fassung (unverändert, wenn es schon englisch ist) */
export function localizePreset(p: CompanyPreset): CompanyPreset {
  if (p.lang === "en") return p;
  const out: CompanyPreset = { ...p, lang: "en", name: en(p.name), description: en(p.description) };
  if (p.workflow) out.workflow = p.workflow.map((w) => ({ ...w, name: en(w.name) }));
  if (p.kindLabels) out.kindLabels = mapValues(p.kindLabels);
  if (p.numberScheme) out.numberScheme = numberEn(p.numberScheme);
  if (p.folders) out.folders = foldersEn(p.folders);
  if (p.attachmentRule) out.attachmentRule = { ...p.attachmentRule, path: pathEn(p.attachmentRule.path) };
  if (p.docTemplatesFolder) out.docTemplatesFolder = en(p.docTemplatesFolder);
  if (p.categories) out.categories = p.categories.map((c) => ({ ...c, displayName: en(c.displayName) }));
  if (p.absenceCategories) out.absenceCategories = p.absenceCategories.map((c) => en(c));
  if (p.templates)
    out.templates = p.templates.map((t) => ({
      ...t,
      name: en(t.name),
      description: en(t.description),
      buckets: t.buckets.map((b) => ({ ...b, name: en(b.name) })),
      folders: foldersEn(t.folders ?? []),
      roles: t.roles?.map((r) => ({ ...r, label: en(r.label) })),
      variables: t.variables.map((v) => ({ ...v, label: en(v.label) })),
      tasks: t.tasks?.map((task) => ({ ...task, title: en(task.title), notes: en(task.notes), checklist: task.checklist?.map((c) => en(c)) })),
      mailDrafts: t.mailDrafts?.map((m) => ({ ...m, to: localize(m.to, "en"), subject: localize(en(m.subject), "en"), body: localize(en(m.body), "en") })),
      numberScheme: t.numberScheme && numberEn(t.numberScheme),
      attachmentRule: t.attachmentRule && { ...t.attachmentRule, path: pathEn(t.attachmentRule.path) },
      budget: t.budget && { ...t.budget, positions: t.budget.positions?.map((pos) => ({ ...pos, name: en(pos.name) })) },
    }));
  return out;
}
