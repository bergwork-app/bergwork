// Notizen (OneNote): Notizbuch → Abschnitte → Seiten. Bergwork zeigt die Seiten nur an (Betrachter);
// bearbeitet wird in OneNote. Seiten bestehen aus Blöcken, die aus dem OneNote-Inhalt übernommen sind.

import type { Block, ID, Notebook, NotePage, NoteSection, Scope, State } from "./types";
import { uid } from "./id";
import { findIn, rawItems, where } from "./draft";

// ---------------------------------------------------------------- Lesen

/** Sichtbare Notizbücher: persönlich = eigene + Unternehmen, Unternehmen = Unternehmen + Projekte, Projekt = Projektnotizbuch */
export function notebooksFor(s: State, scope: Scope, projectId: ID | null): Notebook[] {
  if (projectId) {
    const p = s.projects.find((x) => x.id === projectId);
    return s.notebooks.filter((n) => n.id === p?.notebookId || (n.scope === "project" && n.projectId === projectId));
  }
  if (scope === "personal") return [...s.notebooks.filter((n) => n.scope === "personal" && n.ownerId === s.me), ...s.notebooks.filter((n) => n.scope === "company")];
  const active = new Map(s.projects.filter((p) => !p.archived).map((p) => [p.notebookId, p.number] as const));
  return [
    ...s.notebooks.filter((n) => n.scope === "company"),
    ...s.notebooks.filter((n) => n.scope === "project" && active.has(n.id)).sort((a, b) => active.get(a.id)!.localeCompare(active.get(b.id)!)),
  ];
}

export function sectionsOf(s: State, notebookId: ID): NoteSection[] {
  return where(s.sections, (x) => x.notebookId === notebookId).sort((a, b) => a.order - b.order);
}

export function pagesOf(s: State, sectionId: ID): NotePage[] {
  return where(s.pages, (p) => p.sectionId === sectionId).sort((a, b) => a.order - b.order);
}

export function notebookOfPage(s: State, page: NotePage): Notebook | undefined {
  const section = findIn(s.sections, (x) => x.id === page.sectionId);
  return s.notebooks.find((n) => n.id === section?.notebookId);
}

/** Klartext einer Seite (Suche, Vorschau) */
export function pageText(blocks: Block[]): string {
  return blocks
    .map((b) => [b.text, b.children ? pageText(b.children) : "", ...(b.table?.rows.flatMap((r) => r.map((c) => pageText(c.blocks))) ?? [])].filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n");
}

export interface PageHit {
  page: NotePage;
  snippet: string;
}

/** Suche über Titel und Inhalt; alle Begriffe müssen vorkommen */
export function searchPages(s: State, notebookIds: ID[], query: string): PageHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const sections = new Set(s.sections.filter((x) => notebookIds.includes(x.notebookId)).map((x) => x.id));
  const hits: PageHit[] = [];
  for (const page of s.pages) {
    if (!sections.has(page.sectionId)) continue;
    const body = pageText(page.blocks);
    const hay = `${page.title}\n${body}`.toLowerCase();
    if (!terms.every((t) => hay.includes(t))) continue;
    const line = body.split("\n").find((l) => terms.some((t) => l.toLowerCase().includes(t))) ?? body.split("\n")[0] ?? "";
    hits.push({ page, snippet: line.slice(0, 140) });
  }
  return hits.sort((a, b) => b.page.updatedAt.localeCompare(a.page.updatedAt));
}

// ---------------------------------------------------------------- Neue Seite (wird in OneNote weiterbearbeitet)

/** Legt eine leere Seite am Ende des Abschnitts an – Bergwork öffnet sie danach direkt in OneNote */
export function createPage(s: State, sectionId: ID, title = "", now = new Date()): NotePage {
  const at = now.toISOString();
  const page: NotePage = {
    id: uid("pg"),
    sectionId,
    title: title.trim(),
    blocks: [],
    createdAt: at,
    updatedAt: at,
    updatedBy: s.me,
    order: Math.max(-1, ...pagesOf(s, sectionId).map((p) => p.order)) + 1,
  };
  s.pages.push(page);
  return page;
}

/** Nummer eines Eintrags in einer nummerierten Liste (zählt aufeinanderfolgende Einträge) */
export function listNumber(list: Block[], index: number): number {
  let n = 1;
  for (let i = index - 1; i >= 0 && list[i]!.type === "number"; i -= 1) n += 1;
  return n;
}
