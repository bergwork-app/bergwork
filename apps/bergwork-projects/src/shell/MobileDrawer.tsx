// Schublade am Handy (Handy-Etappe 3) – Outlook/Teams mobil: Kontext oben links öffnet sie (kein ☰ mehr). Neu gesetzt
// statt der gequetschten Desktop-Leiste: Suchfeld, Bereiche mit Unterzeile (56 px), Meine/Alle als Segment, Projekte
// mit Nummer · offen und Fortschrittslinie, laufende Tätigkeit als Pille statt dauerhafter ▶/…-Knöpfe – Start/Pause und
// das Projektmenü kommen per langem Drücken als Aktionsblatt. Nachgeladen (nicht im Startpfad); der Desktop behält
// seine Seitenleiste (Sidebar.tsx) unverändert.

import { useEffect, useMemo, useState } from "react";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { Archive, ArchiveRestore, Building2, ChevronDown, ChevronRight, Copy, FileStack, FolderMinus, MessageSquare, PanelRight, Pause, Play, Plus, Search, Trash2, Undo2, User, Users, X } from "../ui/icons";
import { hasRight } from "../domain/onboarding";
import type { Project, Scope } from "../domain/types";
import { canUndo, getState, mutate, peekSection, undo, undoLabel, useStateOf } from "../store/store";
import { navigate, openProject, setListFilter, useListFilter, useListPerson, useNavPlace } from "../store/nav";
import { openDialog, setDrawer, setPropsPeek, toast } from "../store/ui";
import { me, openCountOf, personCircle, progressOf, projectTitle, type Circle } from "../domain/selectors";
import { listGroups, runningKey } from "./projectGroups";
import { areaCountMode, companyIntakeCount, personalIntakeCount } from "../domain/intake";
import { matcher } from "../domain/fold";
import { openActivity, pauseActivity, startActivity } from "../domain/time";
import { LeistenVorschau } from "../ui/Projektvorschau";
import { Lesestand, Avatar, ProgressBar, ProjectIcon, projectColor, useNow } from "../ui/primitives";
import { useMenu, type MenuEntry } from "../ui/menu";
import { copyItems } from "../ui/clipboard";
import { useRemembered } from "../ui/remember";
import { BrandMark } from "./Brand";
import { pinEntries } from "./pinMenu";
import { t } from "../i18n";
import "../i18n/mobil3";
import "./mobile-drawer.css";
import { doneEntry } from "./projectDone";

const clock = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export default function MobileDrawer() {
  const s = useStateOf((x) => [x.projects, x.tasks, x.buckets, peekSection(x, "mails"), x.conversations, x.mailboxes, x.mailFolders, x.setup, x.personalSetup, x.people, x.company, x.me, openActivity(x)?.projectId, runningKey(x), personalIntakeCount(x), companyIntakeCount(x)]);
  const nav = useNavPlace();
  const scope = useListFilter();
  // Personenkreis wie am Desktop (shell/Sidebar.tsx): „Meine“, „Alle“ oder die gewählte Person
  const listPerson = useListPerson();
  const chosen = listPerson && listPerson !== s.me ? s.people.find((p) => p.id === listPerson) : undefined;
  const circle: Circle = scope === "personal" ? "personal" : chosen ? personCircle(chosen.id) : "company";
  const user = me(s);
  const now = useNow(30_000);
  const menu = useMenu();
  const [q, setQ] = useState("");
  const [open, setOpen] = useRemembered<Record<string, boolean>>("sidebar:open", { active: true });
  const running = openActivity(s);
  const needle = q.trim();

  const groups = useMemo(() => {
    // eine Suchform wie die Seitenleiste am Desktop (domain/fold.ts: „muehlenhof“, „26014“); Gruppen wie dort
    const hit = matcher(needle);
    return listGroups(s, circle, (p: Project) => !needle || hit(projectTitle(p, s), p.number), !!needle);
  }, [s, circle, needle]);

  const personalOpen = areaCountMode(s) === "all" ? s.projects.filter((p) => !p.archived).reduce((n, p) => n + openCountOf(s, p.id, "personal").total, 0) : personalIntakeCount(s);
  const companyOpen = companyIntakeCount(s);
  const close = () => setDrawer(false);
  const area = (next: Scope) => {
    navigate({ scope: next });
    close();
  };

  // Dasselbe Menü wie die Projektzeile am Desktop (ohne Umbenennen/Symbol – beides in den Projekteigenschaften)
  const projectMenu = (p: Project): MenuEntry[] => {
    const isRunning = openActivity(getState())?.projectId === p.id;
    return [
      { label: t("common.properties"), icon: <PanelRight size={16} />, onSelect: () => (openProject(p.id), setPropsPeek(true), close()) },
      isRunning
        ? { label: t("common.pauseActivity"), icon: <Pause size={16} />, onSelect: () => mutate(t("common.activityPaused"), (d) => pauseActivity(d), { undoable: false }) }
        : { label: t("common.startActivity"), icon: <Play size={16} />, onSelect: () => mutate(t("common.activityStarted"), (d) => startActivity(d, p.id), { undoable: false }) },
      ...pinEntries(getState(), p),
      "divider",
      { label: t("common.variablesRoles"), opens: true, onSelect: () => openDialog({ type: "project-settings", projectId: p.id, section: "variables" }) },
      { label: t("shell.openInTeamsChannel"), icon: <MessageSquare size={16} />, onSelect: () => (openProject(p.id, { tab: "chat" }), close()) },
      { label: t("common.copyLink"), icon: <Copy size={16} />, onSelect: () => copyItems("copy", "project", [p.id]) },
      "divider",
      doneEntry(p),
      p.archived
        ? { label: t("common.restore"), icon: <ArchiveRestore size={16} />, onSelect: () => mutate(t("common.projectRestored"), (d) => void (d.projects.find((x) => x.id === p.id)!.archived = false)) }
        : {
            label: t("common.archive2"),
            icon: <Archive size={16} />,
            onSelect: () => {
              mutate(t("common.projectArchived"), (d) => void (d.projects.find((x) => x.id === p.id)!.archived = true));
              toast(t("common.archived2", { name: p.name }));
            },
          },
      { label: t("release.entry"), icon: <FolderMinus size={16} />, onSelect: () => void import("../features/projects/release").then((m) => m.releaseProjects([p.id])) },
      hasRight(s, "createProjects") ? { label: t("pdel.entry"), icon: <Trash2 size={16} />, danger: true, opens: true, onSelect: () => openDialog({ type: "delete-project", projectId: p.id }) } : null,
    ];
  };

  const row = (p: Project) => {
    const progress = progressOf(s, p.id);
    const openN = openCountOf(s, p.id, circle).total;
    const isRunning = running?.projectId === p.id;
    const sub = [p.number, openN ? t("mobil3.openCount", { count: openN }) : null].filter(Boolean).join(" · ");
    return (
      <button
        key={p.id}
        type="button"
        className={`mdrawer-project${nav.projectId === p.id ? " is-selected" : ""}`}
        aria-current={nav.projectId === p.id ? "page" : undefined}
        data-clip-kind="project"
        data-clip-id={p.id}
        onClick={() => (openProject(p.id), close())}
        onContextMenu={(e) => menu.openAt(e, projectMenu(p), p.name)}
      >
        <span className="mdrawer-tile" style={{ ["--pc" as string]: `var(--tc-${projectColor(p)})` }}>
          <ProjectIcon project={p} size={20} />
        </span>
        <span className="mdrawer-text">
          <span className="mdrawer-name app-ellipsis">{p.name}</span>
          {sub && <span className="mdrawer-sub app-ellipsis">{sub}</span>}
          <ProgressBar percent={progress.percent} height={3} color={projectColor(p)} />
        </span>
        {isRunning && running && (
          <span className="mdrawer-pill app-num" aria-label={t("mobil3.runningSince", { value: clock(now.getTime() - Date.parse(running.start)) })}>
            <Play size={11} fill="currentColor" aria-hidden />
            {clock(now.getTime() - Date.parse(running.start))}
          </span>
        )}
      </button>
    );
  };

  return (
    <DrawerRahmen close={close}>
        <label className="mdrawer-search">
          <Search size={18} aria-hidden />
          <input type="search" value={q} placeholder={t("mobil3.searchProject")} aria-label={t("mobil3.searchProject")} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
        </label>
        <div className="mdrawer-scroll">
          <nav className="mdrawer-areas" aria-label={t("shell.areas")}>
            <button type="button" className={`mdrawer-area${nav.scope === "personal" && !nav.projectId ? " is-selected" : ""}`} aria-current={nav.scope === "personal" && !nav.projectId ? "page" : undefined} onClick={() => area("personal")}>
              <Avatar person={user} size={36} title={false} />
              <span className="mdrawer-text">
                <span className="mdrawer-name app-ellipsis">{user.name}</span>
                <span className="mdrawer-sub">{t("mobil3.personal")}</span>
              </span>
              {personalOpen > 0 && <span className="app-count">{personalOpen}</span>}
            </button>
            <button type="button" className={`mdrawer-area${nav.scope === "company" && !nav.projectId ? " is-selected" : ""}`} aria-current={nav.scope === "company" && !nav.projectId ? "page" : undefined} onClick={() => area("company")}>
              <span className="mdrawer-tile is-company">
                <Building2 size={20} />
              </span>
              <span className="mdrawer-text">
                <span className="mdrawer-name app-ellipsis">{s.company.name}</span>
                <span className="mdrawer-sub">{t("mobil3.company")}</span>
              </span>
              {companyOpen > 0 && <span className="app-count">{companyOpen}</span>}
            </button>
          </nav>
          <h3 className="mdrawer-head">{t("common.projects")}</h3>
          <div className="mdrawer-seg-row">
          <div className="mdrawer-seg" role="radiogroup" aria-label={t("shell.filterProjectList")}>
            {(
              [
                { value: "personal", label: t("common.mine"), icon: <User size={16} /> },
                chosen ? { value: "company" as const, label: chosen.name, icon: <Avatar person={chosen} size={16} title={false} /> } : { value: "company" as const, label: t("common.all"), icon: <Building2 size={16} /> },
              ] as const
            ).map((o) => (
              <button key={o.value} type="button" role="radio" aria-checked={scope === o.value} className={scope === o.value ? "is-on" : undefined} onClick={() => setListFilter(o.value)}>
                {o.icon}
                <span className="app-ellipsis">{o.label}</span>
              </button>
            ))}
          </div>
          {/* Personenauswahl wie am PC (shell/teamMenu.tsx): entscheidet, was das zweite Element ist */}
          <button type="button" className="mdrawer-team" aria-label={t("common.employees")} aria-haspopup="menu" onClick={(e) => {
            const el = e.currentTarget;
            void import("./teamMenu").then((m) => menu.openBelow(el, m.teamEntries(getState(), scope === "company" ? (chosen?.id ?? null) : undefined), t("common.employees")));
          }}>
            <Users size={16} />
          </button>
          </div>
          {groups.map((g) => {
            if (g.label && !g.projects.length) return null;
            const expanded = g.label === null || (g.key === "pinned" || g.key === "planned" ? open[g.key] !== false : open[g.key]) || !!needle;
            return (
              <div key={g.key} className="mdrawer-group">
                {g.label && (
                  <button type="button" className="mdrawer-group-head" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [g.key]: !expanded }))}>
                    {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    {g.label}
                    <span className="app-count">{g.projects.length}</span>
                  </button>
                )}
                {expanded && g.projects.map(row)}
                {g.label === null && !g.projects.length && (!needle || groups.every((x) => !x.projects.length)) && (
                  <LeistenVorschau handy q={needle} oeffnen={(id) => { openProject(id); close(); }}>
                    <p className="mdrawer-empty"><Lesestand bereich="projectsDrive">{needle ? t("common.noResults") : s.projects.length ? t("common.nothingOpen") : t("common.noProjects")}</Lesestand></p>
                  </LeistenVorschau>
                )}
              </div>
            );
          })}
        </div>
        <div className="mdrawer-foot">
          <button type="button" className="mdrawer-new" onClick={() => (openDialog({ type: "new-project" }), close())}>
            <Plus size={20} />
            {t("common.newProject")}
          </button>
          {/* Rückgängig, wenn der Hinweis schon weg ist (am Desktop Strg Z bzw. Knopf in der Titelleiste) */}
          <button type="button" className="mdrawer-icon" aria-label={canUndo() ? `${t("common.undo")}: ${undoLabel() ?? ""}` : t("common.undo")} disabled={!canUndo()} onClick={() => { const l = undo(); if (l) toast(t("shell.undone", { l })); }}>
            <Undo2 size={20} />
          </button>
          <button type="button" className="mdrawer-icon" aria-label={t("common.templates")} onClick={() => (navigate({ scope: "company", tab: "templates" }), close())}>
            <FileStack size={20} />
          </button>
        </div>
        {menu.element}
    </DrawerRahmen>
  );
}

export function DrawerRahmen({ close, children }: { close: () => void; children: React.ReactNode }) {
  // Zurück (Taste/Geste) und Esc schließen die Schublade; früher in App.tsx (Startpfad)
  useBackLayer(true, close);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  return (
    <div className="drawer-backdrop" onClick={(e) => e.target === e.currentTarget && close()}>
      <aside className="sidebar mdrawer" aria-label={t("common.projects")}>
        <div className="mdrawer-brand">
          <BrandMark />
          <span className="mdrawer-gap" />
          <button type="button" className="mdrawer-icon" aria-label={t("common.close")} onClick={close}>
            <X size={22} />
          </button>
        </div>
        {children}
      </aside>
    </div>
  );
}
