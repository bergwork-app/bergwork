// Schmales Desktop-Fenster (#320): die Projektleiste klappt zur Symbolleiste ein wie der Ordnerbereich in Outlook bzw.
// die App-Leiste in Teams – eigener Bereich, Unternehmen und die Projekte der Liste als Symbole, Name im Tooltip. Der
// oberste Knopf blendet die volle Leiste über dem Inhalt ein; Klick daneben, Esc oder ein gewähltes Ziel schließen sie.
// Die Handy-Darstellung (Schublade) bleibt davon unberührt.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanelLeftOpen } from "../ui/icons";
import type { ID, Project, Scope } from "../domain/types";
import { getState, peekSection, useSelect } from "../store/store";
import { navigate, openProject, useListFilter, useListPerson, useNavContext } from "../store/nav";
import { me, openCountOf, personCircle, projectTitle, type Circle } from "../domain/selectors";
import { listGroups, runningKey } from "./projectGroups";
import { areaCountMode, companyIntakeCount, personalIntakeCount } from "../domain/intake";
import { openDownloadsCount } from "../domain/downloads";
import { openActivity } from "../domain/time";
import { Avatar, ProjectIcon } from "../ui/primitives";
import { AREA_EMOJI, Emoji } from "../ui/emoji";
import { t } from "../i18n";
import { Sidebar } from "./Sidebar";
import { useMenu } from "../ui/menu";
import { useProjectMenu } from "./projectMenu";
import { revealProject } from "../store/reveal";
import { baseIdOf } from "../domain/project-bases";

function RailItem(props: { label: string; selected: boolean; count?: number; running?: boolean; onClick: () => void; onContextMenu?: (e: React.MouseEvent) => void; children: React.ReactNode; project?: string }) {
  return (
    <button
      type="button"
      className={`app-rail-item${props.selected ? " is-selected" : ""}${props.running ? " is-running" : ""}`}
      aria-label={props.label}
      aria-current={props.selected ? "page" : undefined}
      data-tip={props.label}
      data-project={props.project}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
    >
      {props.children}
      {!!props.count && <span className="app-rail-count">{props.count > 99 ? "99+" : props.count}</span>}
    </button>
  );
}

export function SidebarRail({ width }: { width: number }) {
  useSelect((x) => [x.projects, x.tasks, x.buckets, peekSection(x, "mails"), x.conversations, x.mailboxes, x.mailFolders, x.setup, x.personalSetup, x.people, x.company, x.me, openActivity(x)?.projectId, runningKey(x), personalIntakeCount(x), companyIntakeCount(x)]);
  const s = getState();
  const nav = useNavContext();
  const filterScope = useListFilter();
  const listPerson = useListPerson();
  const circle: Circle = filterScope === "personal" ? "personal" : listPerson && listPerson !== s.me ? personCircle(listPerson) : "company";
  const [open, setOpen] = useState(false);
  // Projektmenü wie in der vollen Leiste (shell/projectMenu.tsx); „Umbenennen“ blendet die volle Leiste mit dem
  // Namensfeld des Projekts ein
  const [rename, setRename] = useState<ID | null>(null);
  const menu = useMenu();
  const { actions: pm, iconPicker } = useProjectMenu(menu, {
    circle,
    onRename: (p) => {
      setRename(p.id);
      setOpen(true);
      const st = getState();
      const groupIds: ID[] = [];
      for (let g = st.projectGroups?.find((x) => x.id === p.groupId); g; g = st.projectGroups?.find((x) => x.id === g!.parentId)) groupIds.unshift(g.id);
      revealProject(p.id, { baseId: baseIdOf(p), groupIds });
    },
  });
  const flyout = useRef<HTMLDivElement>(null);
  const user = me(s);
  const running = openActivity(s)?.projectId ?? null;

  // dieselbe Reihenfolge wie die volle Leiste, ohne Archiv
  const projects = useMemo(() => {
    const seen = new Set<string>();
    const out: Project[] = [];
    for (const g of listGroups(s, circle, () => true, false)) if (g.key !== "archived") for (const p of g.projects) if (!seen.has(p.id)) (seen.add(p.id), out.push(p));
    return out;
  }, [s, circle]);
  const personalOpen = areaCountMode(s) === "all" ? s.projects.filter((p) => !p.archived).reduce((sum, p) => sum + openCountOf(s, p.id, "personal").total, 0) + openDownloadsCount(s) : personalIntakeCount(s);
  const companyOpen = companyIntakeCount(s);
  const area = (scope: Scope) => () => navigate({ scope });

  // Ziel gewählt (Bereich, Projekt): eingeblendete Leiste schließt. Meine/Alle wechselt im offenen Projekt nur den
  // Blickwinkel (`scope`), das ist kein neues Ziel
  const target = nav.projectId ?? `area:${nav.scope}`;
  useEffect(() => setOpen(false), [target]);
  useEffect(() => {
    if (!open) setRename(null);
  }, [open]);
  // gleich mit dem Einblenden: ein schneller Klick daneben schließt schon
  useLayoutEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      // Menüs und Popups der Leiste liegen außerhalb (Portal) und gehören dazu
      if (flyout.current?.contains(target) || target.closest(".app-rail-toggle, [role='menu'], .app-popover, .app-dialog-backdrop")) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  return (
    <>
      <nav className="app-rail" aria-label={t("common.projects")}>
        <button type="button" className={`app-rail-item app-rail-toggle${open ? " is-on" : ""}`} aria-label={t("shell.projectSidebar")} aria-expanded={open} data-tip={t("shell.projectSidebar")} onClick={() => setOpen((v) => !v)}>
          <PanelLeftOpen size={18} />
        </button>
        <RailItem label={user.name} selected={nav.scope === "personal" && !nav.projectId} count={personalOpen} onClick={area("personal")}>
          <Avatar person={user} size={24} title={false} />
        </RailItem>
        <RailItem label={s.company.name} selected={nav.scope === "company" && !nav.projectId} count={companyOpen} onClick={area("company")}>
          <span className="area-icon">
            <Emoji name={AREA_EMOJI.company} size={18} />
          </span>
        </RailItem>
        <span className="app-rail-sep" role="separator" />
        <div className="app-rail-list">
          {projects.map((p) => (
            <RailItem key={p.id} project={p.id} label={projectTitle(p, s)} selected={nav.projectId === p.id} running={running === p.id} onClick={() => openProject(p.id)} onContextMenu={(e) => pm.onMenu(e, p)}>
              <ProjectIcon project={p} size={18} />
            </RailItem>
          ))}
        </div>
      </nav>
      {open && (
        <div className="app-rail-flyout" ref={flyout} style={{ width }}>
          <Sidebar rename={rename} />
        </div>
      )}
      {menu.element}
      {iconPicker}
    </>
  );
}
