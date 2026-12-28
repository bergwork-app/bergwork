// OneNote-Startseite eines neuen Projekts: aus der Vorlage (Titel + Text mit f{}-Platzhaltern), Standardseite
// (Eckdaten aus den Variablen, in Nutzersprache) oder keine.

import type { Block, ID, Project, State, TemplateNotePage } from "./types";
import { uid } from "./id";
import { TOKEN, describeToken, formatValue, resolve } from "./templates";
import { currencyOf } from "./regional";
import { projectStartTitle, t as tr } from "../i18n";

/** Zeilen → Blöcke: „# “ Überschrift, „- “/„* “ Aufzählung, „[ ] “ Aufgabe, sonst Absatz; `empty` = Zeile weglassen */
export function pageBlocks(text: string, fill: (line: string) => { text: string; empty: boolean }): Block[] {
  const out: Block[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const { text: line, empty } = fill(raw);
    if (empty) continue;
    const m = /^(#{1,3}\s+|[-*]\s+|\[ \]\s+)?(.*)$/.exec(line)!;
    const mark = (m[1] ?? "").trim();
    const type: Block["type"] = mark.startsWith("#") ? "h2" : mark === "-" || mark === "*" ? "bullet" : mark === "[ ]" ? "todo" : "p";
    out.push({ id: uid("blk"), type, text: m[2]!.trim() } as Block);
  }
  return out;
}

/** Startseite nach Vorlage; null = keine Seite */
export function startPageOf(s: State, p: Project): { title: string; blocks: Block[] } | null {
  const template = s.templates.find((t) => t.id === p.templateId);
  const def: TemplateNotePage | null | undefined = template?.notesPage;
  if (def === null) return null;
  if (def) {
    // Platzhalter ohne Wert bleiben als sichtbare Lücke „[fehlt: Projektnummer]“ stehen (nicht still weglassen)
    const ctx = { project: p, state: s };
    const fill = (line: string) => ({
      text: line.replace(TOKEN, (whole, escape: string, raw: string) => {
        if (escape) return whole.slice(1);
        const info = describeToken(raw, ctx);
        return info.status === "ok" ? info.value : tr("fill.gap", { label: info.label });
      }),
      empty: false,
    });
    return { title: resolve(def.title, { project: p, state: s }).text || projectStartTitle(), blocks: pageBlocks(def.text, fill) };
  }
  return {
    title: projectStartTitle(),
    blocks: [
      { id: uid("blk"), type: "h2", text: tr("projects.keyFacts") },
      ...p.variables.filter((v) => v.value).map((v) => ({ id: uid("blk"), type: "bullet" as const, text: `${v.label}: ${formatValue(v, currencyOf(s))}` })),
      { id: uid("blk"), type: "h2", text: tr("common.notes") },
      { id: uid("blk"), type: "p", text: "" },
    ],
  };
}

/** Startseite in den Abschnitt legen (falls die Vorlage eine will) */
export function addStartPage(s: State, p: Project, sectionId: ID, byId: ID, nowIso: string) {
  const page = startPageOf(s, p);
  if (!page) return;
  s.pages.push({ id: uid("pg"), sectionId, title: page.title, blocks: page.blocks, createdAt: nowIso, updatedAt: nowIso, updatedBy: byId, order: 0 });
}
