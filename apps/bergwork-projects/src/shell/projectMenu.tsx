// Projektmenü (Rechtsklick, Kontextmenü-Taste, „…“ an der Zeile): ein Menü für die volle Projektleiste
// (shell/Sidebar.tsx) und die Symbolleiste im schmalen Desktop-Fenster (shell/SidebarRail.tsx, #320). Wer es zeigt,
// sagt nur, wie „Umbenennen“ an seiner Stelle geht; „Symbol und Farbe“ öffnet die Auswahl am Symbol des Auslösers.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../ui/nachladen";
import { automationEntry } from "../features/automations/menu-entry";
import { hasRight } from "../domain/onboarding";
import { Archive, ArchiveRestore, Copy, FolderMinus, Info, LayoutTemplate, MessageSquare, PanelRight, PanelRightOpen, Pause, Pencil, Play, Smile, Trash2 } from "../ui/icons";
import type { ID, Project } from "../domain/types";
import { getState, mutate } from "../store/store";
import { copyItems } from "../ui/clipboard";
import { canOpenTabs, getListFilter, openProject, openProjectInTab, useNavContext } from "../store/nav";
import { openDialog, setPropsPeek, toast } from "../store/ui";
import { personalWhy, type Circle } from "../domain/selectors";
import { openActivity, pauseActivity, startActivity } from "../domain/time";
import { usePopover } from "../ui/popover";
// Die Emoji-Auswahl samt Texten lädt erst beim Öffnen (nicht im Startpfad)
const ProjectEmojiPicker = nachladen("projekt-emoji", () => import("./ProjectEmojiPicker").then((m) => ({ default: m.ProjectEmojiPicker })));
import type { MenuEntry, useMenu } from "../ui/menu";
import { t } from "../i18n";
import { kbd } from "../i18n/keys";
import { numberEntry } from "../features/projects/numberAction";
import { pinEntries } from "./pinMenu";

// Tooltip- und Menütexte (Grund der Gruppe, von Hand erledigt) nach dem ersten Bild nachgeladen (shell/sidebarExtras.ts)
export type Extras = typeof import("./sidebarExtras");
let extras: Extras | null = null;
let extrasLoad: Promise<Extras> | null = null;
export const loadExtras = () => (extrasLoad ??= import("./sidebarExtras").then((m) => (extras = m)));
export function useSidebarExtras(): Extras | null {
  const [m, setM] = useState(extras);
  useEffect(() => {
    if (!m) void loadExtras().then(setM);
  }, [m]);
  return m;
}

export function archiveProject(p: Project) {
  mutate(t("common.projectArchived"), (d) => {
    d.projects.find((x) => x.id === p.id)!.archived = true;
  });
  toast(t("common.archived2", { name: p.name }), { label: t("common.undo"), run: () => mutate(t("common.projectRestored"), (d) => { d.projects.find((x) => x.id === p.id)!.archived = false; }) });
}

export interface ProjectMenuActions {
  /** Rechtsklick bzw. Kontextmenü-Taste auf der Zeile/dem Symbol */
  onMenu: (e: React.MouseEvent, p: Project) => void;
  /** „…“-Knopf; `icon` liefert das Symbol, an dem „Symbol und Farbe“ aufgeht */
  onMenuButton: (el: HTMLElement, p: Project, icon?: () => HTMLElement | undefined) => void;
}

/**
 * Projektmenü am Menü `menu` des Aufrufers. Liefert stabile Handler (Zeilen sind `memo`) und das Element der
 * Symbol-Auswahl, das der Aufrufer zeichnet.
 */
export function useProjectMenu(menu: ReturnType<typeof useMenu>, opts: { circle: Circle; onRename: (p: Project) => void }): { actions: ProjectMenuActions; iconPicker: ReactNode } {
  const nav = useNavContext();
  const { circle, onRename } = opts;
  const [iconFor, setIconFor] = useState<ID | null>(null);
  const iconPop = usePopover();

  const projectMenu = (p: Project, anchor?: HTMLElement): MenuEntry[] => {
    const s = getState();
    const running = openActivity(s)?.projectId === p.id;
    // Warum steht das Projekt unter „Meine“ hier (Ableitungen sichtbar, Rückmeldung 24.11.2026): Klick führt zur Ursache
    const why = circle === "personal" && !p.archived && extras ? personalWhy(s, p.id) : null;
    const target = why && extras!.whyTarget(why);
    return [
      why && { label: t("whyGroup.menu", { why: extras!.whyText(s, p.id, why) }), icon: <Info size={16} />, disabled: !target, onSelect: target ? () => openProject(p.id, { tab: target.tab, item: target.item }) : undefined },
      why && "divider",
      // rechts neben der Hauptansicht (Rückmeldung 23.11.: „In neuem Tab öffnen“ statt in einem neuen Fenster);
      // auch Mittelklick und Strg+Klick. Herausziehen der Zeile aus dem App-Fenster bleibt ein eigenes Fenster.
      canOpenTabs() ? { label: t("tabs.open"), icon: <PanelRightOpen size={16} />, onSelect: () => void openProjectInTab(p.id, { scope: getListFilter() }) } : null,
      { label: t("common.properties"), icon: <PanelRight size={16} />, onSelect: () => { if (nav.projectId !== p.id) openProject(p.id); setPropsPeek(true); } },
      running
        ? { label: t("common.pauseActivity"), icon: <Pause size={16} />, onSelect: () => mutate(t("common.activityPaused"), (d) => pauseActivity(d), { undoable: false }) }
        : { label: t("common.startActivity"), icon: <Play size={16} />, onSelect: () => mutate(t("common.activityStarted"), (d) => startActivity(d, p.id), { undoable: false }) },
      ...pinEntries(s, p),
      "divider",
      { label: t("common.rename"), icon: <Pencil size={16} />, shortcut: "F2", onSelect: () => onRename(p) },
      {
        label: t("common.changeEmoji"),
        icon: <Smile size={16} />,
        onSelect: () => {
          const row = anchor ?? document.querySelector<HTMLElement>(`[data-project="${p.id}"] .project-icon`);
          if (!row) return;
          setIconFor(p.id);
          iconPop.open(row);
        },
      },
      { label: t("common.variablesRoles"), opens: true, onSelect: () => openDialog({ type: "project-settings", projectId: p.id, section: "variables" }) },
      numberEntry(s, p),
      { label: t("common.saveAsTemplate"), icon: <LayoutTemplate size={16} />, opens: true, onSelect: () => openDialog({ type: "save-template", projectId: p.id }) },
      automationEntry(s, "project", p.id),
      "divider",
      { label: t("shell.openInTeamsChannel"), icon: <MessageSquare size={16} />, onSelect: () => openProject(p.id, { tab: "chat" }) },
      { label: t("common.copyLink"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", "project", [p.id]) },
      "divider",
      extras?.doneEntry(p) ?? null,
      p.archived
        ? { label: t("common.restore"), icon: <ArchiveRestore size={16} />, onSelect: () => mutate(t("common.projectRestored"), (d) => { d.projects.find((x) => x.id === p.id)!.archived = false; }) }
        : { label: t("common.archive2"), icon: <Archive size={16} />, onSelect: () => archiveProject(p) },
      { label: t("release.entry"), icon: <FolderMinus size={16} />, onSelect: () => void import("../features/projects/release").then((m) => m.releaseProjects([p.id])) },
      hasRight(s, "createProjects") ? { label: t("pdel.entry"), icon: <Trash2 size={16} />, danger: true, opens: true, onSelect: () => openDialog({ type: "delete-project", projectId: p.id }) } : null,
    ];
  };

  // stabile Handler, sie lesen immer die aktuellen Funktionen dieses Zeichnens
  const latest = useRef({ projectMenu, menu });
  latest.current = { projectMenu, menu };
  const actions = useMemo<ProjectMenuActions>(
    () => ({
      onMenu: (e, p) => {
        // Symbol des Auslösers (Zeile der vollen Leiste bzw. Symbol der Symbolleiste)
        const el = e.currentTarget as HTMLElement | null;
        const icon = () => el?.querySelector<HTMLElement>(".project-icon") ?? el ?? undefined;
        latest.current.menu.openAt(e, latest.current.projectMenu(p, icon()), p.name);
        // vor dem Nachladen geöffnet: sobald „Warum hier“ und „Erledigt“ da sind, das noch offene Menü vervollständigen
        if (!extras) void loadExtras().then(() => latest.current.menu.update(latest.current.projectMenu(p, icon()), p.name));
      },
      onMenuButton: (el, p, icon) => {
        latest.current.menu.openBelow(el, latest.current.projectMenu(p, icon?.()), p.name);
        if (!extras) void loadExtras().then(() => latest.current.menu.update(latest.current.projectMenu(p, icon?.()), p.name));
      },
    }),
    [],
  );

  const iconProject = iconFor ? getState().projects.find((p) => p.id === iconFor) : undefined;
  const iconPicker =
    iconProject &&
    iconPop.render(
      (close) => <ProjectEmojiPicker project={iconProject} onDone={close} />,
      { label: t("common.changeEmoji") },
    );
  return { actions, iconPicker };
}
