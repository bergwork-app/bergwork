// „Nicht mehr als Projekt führen“ (domain/release-project.ts): Rückfrage nur, wenn an einem Projekt Inhalt in
// Microsoft 365 hängt (wird genannt), sonst gleich mit Rückgängig. Nachgeladen aus Projektleiste, Projektliste und
// Hinweis „… außerhalb der Hauptablage“.

import type { ID, Project, State } from "../../domain/types";
import { applyExternal, getState, mutate } from "../../store/store";
import { confirmAction, toast } from "../../store/ui";
import { getNav, navigate } from "../../store/nav";
import { detachProjects, folderKeys, hasContent, markReleased, projectContent, reattachProjects, unmarkReleased, type Detached, type ProjectContent } from "../../domain/release-project";
import { projectTitle } from "../../domain/selectors";
import { t } from "../../i18n";
import "../../i18n/ansichten";

const contentText = (c: ProjectContent) =>
  [c.tasks && t("release.tasks", { count: c.tasks }), c.mails && t("release.mails", { count: c.mails }), c.events && t("release.events", { count: c.events }), c.messages && t("release.messages", { count: c.messages })].filter(Boolean).join(" · ");

/** Was in Microsoft 365 am Projekt hängt und bleibt (Hinweis „Ordner fehlt“) */
export function partsText(s: State, p: Project): string {
  const c = projectContent(s, p.id);
  const parts = [
    contentText(c),
    p.graph?.extra?.planId && t("vanish.plan"),
    s.channels.some((x) => x.projectId === p.id && x.kind === "channel") && t("vanish.channel"),
    (p.noteSectionId || s.notebooks.some((n) => n.projectId === p.id)) && t("vanish.notes"),
  ].filter(Boolean);
  return parts.join(" · ");
}

/** Hinweis „Ordner fehlt“ schließen (das Projekt bleibt im Archiv) */
export function dismissVanished(ids: ID[]) {
  applyExternal((d) => {
    for (const p of d.projects) if (ids.includes(p.id) && p.vanishedAt) p.vanishSeen = true;
  });
}

export function releaseProjects(ids: ID[]) {
  const s = getState();
  const list = s.projects.filter((p) => ids.includes(p.id));
  if (!list.length) return;
  const items = list.flatMap((p) => {
    const c = projectContent(s, p.id);
    return hasContent(c) ? [`${projectTitle(p, s)}: ${contentText(c)}`] : [];
  });
  const go = () => run(list.map((p) => p.id));
  if (!items.length) return go();
  const title = list.length === 1 ? t("release.titleOne", { name: projectTitle(list[0]!, s) }) : t("release.titleMany", { count: list.length });
  confirmAction(title, t("release.confirm"), go, { body: t("release.stays"), items });
}

function run(ids: ID[]) {
  const s = getState();
  const list = s.projects.filter((p) => ids.includes(p.id));
  const keys = list.flatMap((p) => folderKeys(s, p));
  const label = list.length === 1 ? t("release.doneOne", { name: projectTitle(list[0]!, s) }) : t("release.doneMany", { count: list.length });
  // Merker folgt dem Konto (einstellungen.json); das Lösen selbst nur lokal – kein Löschauftrag für Aufgaben, Dateien, Plan
  mutate(label, (d) => markReleased(d, keys));
  let gone: Detached | null = null;
  applyExternal((d) => void (gone = detachProjects(d, ids)));
  if (getNav().projectId && ids.includes(getNav().projectId!)) navigate({ scope: "company", tab: "projects" });
  toast(label, {
    label: t("common.undo"),
    run: () => {
      const back = gone;
      if (back) applyExternal((d) => reattachProjects(d, back));
      mutate(t("release.restored"), (d) => unmarkReleased(d, keys));
    },
  });
}
