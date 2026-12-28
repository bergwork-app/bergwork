// berg:work-Link öffnen (neu `bergwork://o/…` / `https://bergwork.app/o/#…` oder alt `http://tauri.localhost/#/…`):
// ein Weg für Klick im Chat, in Mail und Notizen, Einfügen (Strg V), Adresszeile und das Betriebssystem (Deep-Link,
// src-tauri/src/links.rs). Trifft der Link nichts, wird nicht still im Browser geöffnet (ein alter Link führt dort ins
// Leere, ein neuer zurück in die App), sondern gesagt, was fehlt, mit Ausweg (platform/hinweise.ts): das Projekt ist
// schon offen, „wird gesucht“ mit einem Abgleich, „In Microsoft öffnen“ über die mitgegebene Adresse.

import { getState } from "../../store/store";
import { navigate } from "../../store/nav";
import { revealProject } from "../../store/reveal";
import { baseIdOf } from "../../domain/project-bases";
import { sharedKey, type LinkKind, type ObjectLink } from "../../domain/object-link";
import { resolveAnyLink, type LinkTarget } from "../../domain/object-link-resolve";
import type { ID, State, TabId } from "../../domain/types";
import { behoben, melde, type HinweisZiel } from "../../platform/hinweise";
import { zeige } from "../../platform/hinweis-melden";
import { graphSync } from "../../graph/boot";
import { t as tr } from "../../i18n";
import "../../i18n/links";

const TAB: Record<LinkKind, TabId> = { project: "files", task: "tasks", mail: "mail", event: "calendar", file: "files", note: "notes", chat: "chat", contact: "contacts" };
const ZIEL: Record<LinkKind, HinweisZiel["art"]> = { project: "projekt", task: "aufgabe", mail: "mail", event: "termin", file: "datei", note: "notiz", chat: "chat", contact: "kontakt" };

const kindLabel = (k: LinkKind) =>
  k === "mail" ? tr("link.kind.mail") : tr(({ project: "common.project", task: "common.task", event: "common.event", file: "common.file", note: "common.note", chat: "common.message", contact: "common.contact" } as const)[k]);

const groupChain = (s: State, groupId: ID | undefined) => {
  const out: ID[] = [];
  for (let g = s.projectGroups?.find((x) => x.id === groupId); g; g = s.projectGroups?.find((x) => x.id === g!.parentId)) out.unshift(g.id);
  return out;
};

/** Zum Ziel navigieren; `item` null = nur Projekt bzw. Reiter */
function show(s: State, t: LinkTarget, withItem: boolean): void {
  const item = withItem ? t.id : null;
  if (t.kind === "chat" && withItem && !t.projectId && t.scope === "personal") {
    navigate({ scope: "personal", projectId: null, tab: "chat", item: item ?? t.channelId ?? null });
    return;
  }
  if (t.projectId) {
    const p = s.projects.find((x) => x.id === t.projectId);
    navigate({ projectId: t.projectId, tab: tabOf(t), item: t.kind === "project" ? null : item });
    if (p) revealProject(p.id, { baseId: baseIdOf(p), groupIds: groupChain(s, p.groupId) });
    return;
  }
  navigate({ scope: t.scope, projectId: null, tab: tabOf(t), item: t.kind === "project" ? null : item });
}

const TABS: readonly string[] = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights", "projects", "people", "templates"];
const tabOf = (t: LinkTarget): TabId => (t.kind === "project" && t.tab && TABS.includes(t.tab) ? (t.tab as TabId) : TAB[t.kind]);

/** Getroffen? Projekt-Link: das Projekt; Bereichs-Link (nur Reiter, ohne Projekt): immer */
const hit = (t: LinkTarget) => (t.kind === "project" ? !!t.projectId || (!t.projectMissing && !!t.tab) : !!t.id);

/**
 * Link öffnen. `false` = kein berg:work-Link (der Aufrufer macht weiter wie bisher); `true` = behandelt – gezeigt oder
 * mit Hinweis, nie im Browser.
 */
export async function openBergworkLink(text: string): Promise<boolean> {
  const first = resolveAnyLink(getState(), text);
  if (!first) return false;
  const key = `link:${text.trim().slice(0, 300)}`;
  if (hit(first.target)) {
    show(getState(), first.target, true);
    behoben(key);
    return true;
  }
  // Projekt schon da: dorthin, während das Objekt gesucht wird
  if (first.target.projectId) show(getState(), first.target, false);
  const link = first.link;
  const sync = graphSync();
  const label = kindLabel(first.target.kind);
  const ziel: HinweisZiel = { art: ZIEL[first.target.kind], ...(link?.w ? { webUrl: link.w } : {}) };
  // neuer Link mit Kennung aus Microsoft 365: abgleichen und noch einmal schauen („wird gesucht …“)
  if (sync && link && hasKey(link)) {
    // i18n-ignore (Schwere, kein Text)
    melde({ key: `${key}:suche`, bereich: "abgleich", schwere: "warnung", was: tr("link.searching", { kind: label }), vonSelbst: true, ziel });
    await sync.syncNow().catch(() => undefined);
    behoben(`${key}:suche`);
    const again = resolveAnyLink(getState(), text);
    if (again && hit(again.target)) {
      show(getState(), again.target, true);
      behoben(key);
      return true;
    }
  }
  const projectGone = first.target.projectMissing && !first.target.projectId;
  const warum = !link ? tr("link.why.legacy") : hasKey(link) ? tr("link.why.notSynced") : tr("link.why.noKey");
  const was = projectGone && first.target.kind !== "project" ? tr("link.notFound", { kind: label }) : projectGone ? tr("link.projectNotFound") : tr("link.notFound", { kind: label });
  // alter Link: nur ein neuer Link vom Absender hilft; neuer Link ohne Treffer: Abgleich, Zugriff oder Absender
  // i18n-ignore (Schwere, kein Text)
  const h = melde({ key, bereich: "abgleich", schwere: "warnung", was, warum, ...(link ? {} : { wer: "kollege" as const }), ziel, erneut: () => void openBergworkLink(text) });
  zeige(h);
  return true;
}

/** Trägt der Link eine Kennung, die auch auf anderen Geräten gilt? */
const hasKey = (l: ObjectLink) => sharedKey(l);
