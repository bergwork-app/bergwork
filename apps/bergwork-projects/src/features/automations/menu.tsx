// Rechtsklick-Einträge für Automationen „von Hand“ (Etappe 3): in den Menüs von Mail, Datei/Ordner und Projekt stehen
// die eingeschalteten Automationen mit `trigger: { manual: "mail" | "file" | "project" }`. Klein und ohne Engine: die
// Liste kommt aus dem Zustand, ausgeführt wird erst beim Klick (Engine nachgeladen; sie prüft Freigabe – auch die eigene – und Rechte).
// Ebenen (Etappe 7): Vorlagen-Automationen nur in Projekten dieser Vorlage, Projekt-Automationen nur dort; was eine
// Vorlage bzw. das Projekt abgeschaltet hat, fehlt. Bewusst ohne domain/automations.ts (Startpfad klein halten).
// Dateien: `trigger: { manual: "file", extensions: [".mwt"] }` zeigt den Eintrag nur an Dateien mit diesen Endungen
// (wie Explorer-Verben je Dateityp); ohne `extensions` an jeder Datei und jedem Ordner.

import type { MenuEntry } from "../../ui/menu";
import type { ID, State } from "../../domain/types";
import { Zap } from "../../ui/icons";
import { t } from "../../i18n";

type Kind = "mail" | "file" | "project";

interface Trigger {
  manual?: string;
  extensions?: unknown;
}

interface Override {
  enabled?: boolean;
  trigger?: Trigger;
}

interface Def {
  id: string;
  enabled: boolean;
  manifest: { name: string; trigger: Trigger };
  trigger?: Trigger;
  approved?: { hash: string };
}

/** Projekt des angeklickten Objekts */
function projectOf(s: State, kind: Kind, target: ID | undefined): ID | null {
  if (!target) return null;
  if (kind === "project") return target;
  if (kind === "mail") {
    const m = s.mails.find((x) => x.id === target);
    return (m && s.conversations[m.conversationId]) || null;
  }
  const f = s.files.find((x) => x.id === target);
  return (f && s.fileRoots.find((r) => r.id === f.rootId)?.projectId) || null;
}

/** Passt die angeklickte Datei zu den Endungen des Auslösers? (wie domain/automations.ts `manualExtensions`) */
function fileMatches(trigger: Trigger, file: { name: string; kind: string } | undefined): boolean {
  if (!Array.isArray(trigger.extensions)) return true;
  const ext = trigger.extensions.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => (x.trim().startsWith(".") ? x.trim() : `.${x.trim()}`).toLowerCase());
  if (!ext.length) return true;
  const name = file?.kind === "file" ? file.name.toLowerCase() : null;
  return !!name && ext.some((e) => name.endsWith(e));
}

/** Eingeschaltete Automationen „von Hand“ für diese Art (Unternehmen, Vorlage, Projekt nur freigegeben); bei Dateien
 * nur die, deren Endungen zur angeklickten Datei passen */
export function manualAutomations(s: State, kind: Kind, projectId: ID | null = null, fileId?: ID): Def[] {
  const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
  const template = project?.templateId ? s.templates.find((x) => x.id === project.templateId) : undefined;
  const own = (s.personalSetup?.[s.me]?.automations ?? []) as unknown as Def[];
  const shared = [
    ...((s.setup?.automations ?? []) as unknown as Def[]).map((def) => ({ def, layers: [template?.automationOverrides?.[def.id], project?.automationOverrides?.[def.id]] })),
    ...((template?.automations ?? []) as unknown as Def[]).map((def) => ({ def, layers: [project?.automationOverrides?.[def.id]] })),
    ...((project?.automations ?? []) as unknown as Def[]).map((def) => ({ def, layers: [] as (Override | undefined)[] })),
  ].filter((x) => !!x.def.approved);
  const effective = [...own.map((def) => ({ def, layers: [] as (Override | undefined)[] })), ...shared].map(({ def, layers }) => {
    const set = layers.filter((o): o is Override => !!o);
    const enabled = [...set].reverse().find((o) => o.enabled !== undefined)?.enabled ?? def.enabled;
    const trigger = [...set].reverse().find((o) => o.trigger)?.trigger ?? def.trigger ?? def.manifest.trigger;
    return { def, enabled, trigger };
  });
  const file = kind === "file" && fileId ? s.files.find((f) => f.id === fileId) : undefined;
  return effective.filter((x) => x.enabled && x.trigger.manual === kind && (kind !== "file" || !fileId || fileMatches(x.trigger, file))).map((x) => x.def);
}

function run(id: ID, kind: Kind, target: ID) {
  // mit meinem Konto nur nach meiner eigenen Freigabe (Unternehmen/Vorlage: Rückfrage beim ersten Mal)
  void import("./engine").then((m) => m.runWithConsent(id, { kind, id: target }));
}

/** Menüeintrag (eine Automation direkt, mehrere als Untermenü); null = keine */
export function automationEntry(s: State, kind: Kind, target: ID | undefined): MenuEntry | null {
  if (!target) return null;
  const list = manualAutomations(s, kind, projectOf(s, kind, target), target);
  if (!list.length) return null;
  if (list.length === 1) return { label: t("shell.runAutomationNamed", { name: list[0]!.manifest.name }), icon: <Zap size={16} />, onSelect: () => run(list[0]!.id, kind, target) };
  return { label: t("shell.runAutomation"), icon: <Zap size={16} />, items: list.map((d) => ({ label: d.manifest.name, onSelect: () => run(d.id, kind, target) })) };
}
