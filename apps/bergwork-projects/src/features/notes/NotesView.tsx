// Notes – OneNote-Betrachter: links Notizbücher → Abschnitte → Seiten, rechts die Seite als ruhige Vorschau.
// Bearbeitet wird in OneNote („In OneNote bearbeiten“ je Seite/Abschnitt, „Neue Seite in OneNote“).

import { deviceBackend, deviceTextBackend, readView, useViewSurface, writeView } from "../../ui/ansicht";
import { fmtTime } from "../../domain/dates";
import { EintragHinweis } from "../../ui/Hinweis";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { BookOpen, CopyPlus, ChevronDown, ChevronLeft, ChevronRight, Cloud, Layers, Link2, MoreHorizontal, NotebookPen, Plus, RefreshCw, Search, X } from "../../ui/icons";
import type { ViewProps } from "../registry";
import type { ID, Notebook, NotePage, NoteSection, State } from "../../domain/types";
import { createPage, notebooksFor, pagesOf, searchPages, sectionsOf } from "../../domain/notes";
import { oneNoteDesktop, oneNoteLink } from "../../domain/m365";
import { getState, mutate, useAppState, undoThis } from "../../store/store";
import { copyItems, linkHtml, objectLink, useClipTarget } from "../../ui/clipboard";
import { copyPage } from "../../domain/clipboard";
import { selectItem, usePaneNav } from "../../store/nav";
import { toast } from "../../store/ui";
import { Btn, Empty, IconBtn, ProjectIcon, useMobile } from "../../ui/primitives";
import { companySetup, createProjectNotes } from "../../domain/workspace";
import { useWidth } from "../mail/useWidth";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { AppMark, OpenInButton, openAppLink } from "../m365/OpenIn";
import { useNotesRead } from "./useNotesRead";
import { PageIcon } from "./meta";
import { PageView } from "./PageView";
import "./notes.css";
import { dropDone, startDrag, useDropZone, type DragPayload } from "../../ui/dnd";
import { sendToMenu, toNotes } from "../dnd/targets";
import { t } from "../../i18n";
import { dateFormat } from "../../i18n/format";
import { kbd } from "../../i18n/keys";
import { Windowed } from "../../ui/windowed";
import { mergeRefs, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { DetailBack } from "../../ui/detail";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import "../../i18n/ansichten";
import { firstReadPending, useProjectCheck } from "../m365/useProjectCheck";

interface Located {
  page: NotePage;
  section: NoteSection;
  notebook: Notebook;
}

const locate = (s: State, notebooks: Notebook[], id: ID | null): Located | null => {
  const page = id ? s.pages.find((p) => p.id === id) : undefined;
  const section = page && s.sections.find((x) => x.id === page.sectionId);
  const notebook = section && notebooks.find((n) => n.id === section.notebookId);
  return page && section && notebook ? { page, section, notebook } : null;
};

export default function NotesView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { selectItem } = usePaneNav();
  const s = useAppState();
  const mobile = useMobile();
  const menu = useMenu();
  // Ablegen auf einen Abschnitt: Mail/Aufgabe = neue Seite, Seite = in den Abschnitt verschieben
  const navZone = useDropZone<HTMLDivElement>({
    resolve: (target, p) => {
      const row = target.closest<HTMLElement>("[data-section]");
      const sectionId = row?.dataset.section;
      const sec = sectionId && getState().sections.find((x) => x.id === sectionId);
      if (!row || !sec) return null;
      if (p.kind === "note") {
        const page = getState().pages.find((x) => x.id === p.items[0]?.id);
        if (!page || page.sectionId === sec.id) return null;
        return {
          key: `sec:${sec.id}`,
          el: row,
          label: t("notes.moveTo", { name: sec.name }),
          run: (q) => {
            mutate(t("notes.pageMoved"), (d) => {
              for (const i of q.items) {
                const pg = d.pages.find((x) => x.id === i.id);
                if (pg) pg.sectionId = sec.id;
              }
            });
            dropDone(t("common.movedTo", { name: sec.name }));
          },
        };
      }
      if (p.kind !== "mail" && p.kind !== "task") return null;
      return { key: `sec:${sec.id}`, el: row, label: t("notes.newPageIn", { name: sec.name }), effect: "copy", run: (q) => toNotes(q, sec.id) };
    },
  });
  const key = projectId ?? scope;
  const navScroll = useRememberedScroll(`notes:nav:${projectId ?? scope}`);
  const toTop = useListJump();
  // OneNote erst jetzt lesen, nie im Abgleich (#307)
  const { loading: reading, problem, paused, reload: reloadNotes } = useNotesRead(projectId ?? null);
  const notebooks = useMemo(() => notebooksFor(s, scope, projectId), [s, scope, projectId]);
  const nbIds = useMemo(() => notebooks.map((n) => n.id), [notebooks]);

  const firstPage = (): ID | null => {
    for (const nb of notebooks) for (const sec of sectionsOf(s, nb.id)) {
      const p = pagesOf(s, sec.id)[0];
      if (p) return p.id;
    }
    return null;
  };
  // aufgeklappte Abschnitte und zuletzt offene Seite je Fenster bzw. Tab (ui/ansicht.ts)
  const surface = useViewSurface();
  const [pageId, setPageId] = useState<ID | null>(() => {
    if (locate(s, notebooks, item)) return item;
    const remembered = readView<string>(surface, `notes:last:${key}`, deviceTextBackend) ?? null;
    return locate(s, notebooks, remembered) ? remembered : mobile ? null : firstPage();
  });
  const current = locate(s, notebooks, pageId);

  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<ID | null>(null);
  const [mobilePane, setMobilePane] = useState<"nav" | "page">(item ? "page" : "nav");
  // Handy: offene Seite ist eine Ebene über der Liste (Zurück führt zur Liste)
  useBackLayer(mobile && mobilePane === "page", () => setMobilePane("nav"));
  const [navW, setNavW, resetNavW] = usePaneSize("notes-nav", 280, 200, 460);
  const [viewRef, viewW] = useWidth<HTMLDivElement>();
  // Wenig Platz (schmales Fenster, offene Projekteigenschaften): Navigation und Seite einzeln wie mobil
  const single = mobile || viewW < navW + 380;
  const [open, setOpen] = useState<Set<ID>>(() => {
    try {
      const saved = readView<ID[]>(surface, `notes:open:${key}`, deviceBackend);
      if (Array.isArray(saved)) return new Set(saved);
    } catch {
      /* neu */
    }
    return new Set(notebooks.flatMap((nb, i) => (i === 0 ? [nb.id, ...sectionsOf(s, nb.id).map((x) => x.id)] : [])));
  });
  useEffect(() => writeView(surface, `notes:open:${key}`, [...open], deviceBackend), [open, key, surface]);

  // Auswahl in URL und „zuletzt“ merken
  const written = useRef<ID | null>(item);
  useEffect(() => {
    if (pageId && !current) setPageId(mobile ? null : firstPage());
    if (pageId !== written.current) {
      written.current = pageId;
      selectItem(pageId);
    }
    if (pageId) writeView(surface, `notes:last:${key}`, pageId, deviceTextBackend);
  }, [pageId, current]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (item === written.current || !item) return;
    if (locate(s, notebooks, item)) openPage(item);
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bis zur aktuellen Seite aufklappen
  useEffect(() => {
    if (!current) return;
    const { section } = current;
    if (!open.has(section.id) || !open.has(section.notebookId)) setOpen((o) => new Set([...o, section.id, section.notebookId]));
  }, [current?.section.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const openPage = (id: ID) => {
    setPageId(id);
    written.current = id;
    selectItem(id);
    setMobilePane("page");
  };
  // Projektansicht mit einem Notizbuch: dessen Name ist der Projektname – Abschnitte stehen direkt oben
  const flat = !!projectId && notebooks.length === 1;
  const hasTeamNotebook = s.notebooks.some((n) => n.id === companySetup(s).teamNotebookId);
  const toggle = (id: ID) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // ------------------------------------------------------------ Befehle (alles Bearbeiten passiert in OneNote)
  const nbOf = (sec: NoteSection) => notebooks.find((n) => n.id === sec.notebookId)!;
  // nur mit echten OneNote-IDs (#307): eine erst hier angelegte Seite hat noch keinen Link
  const openIf = (url: string | undefined) => void (url && openAppLink(url));
  const editInOneNote = (l: Located) => openIf(oneNoteLink(s, l.notebook, l.section, l.page));
  const startNewPage = (sectionId: ID) => {
    setOpen((o) => new Set([...o, sectionId, s.sections.find((x) => x.id === sectionId)?.notebookId ?? ""]));
    setQuery("");
    setCreating(sectionId);
    if (single) setMobilePane("nav");
  };
  /** Seite anlegen; mit Enter direkt in OneNote öffnen, beim Wegklicken nur anlegen */
  const finishNewPage = (sectionId: ID, title: string, openNow: boolean) => {
    setCreating(null);
    if (!title.trim()) return;
    let page: NotePage | undefined;
    mutate(t("notes.newPageInOnenote"), (d) => {
      page = createPage(d, sectionId, title);
    });
    const section = s.sections.find((x) => x.id === sectionId);
    if (!page || !section) return;
    const l = { page, section, notebook: nbOf(section) };
    openPage(page.id);
    if (openNow) editInOneNote(l);
    else toast(t("notes.created", { title: page.title }), { label: t("notes.editInOnenote"), run: () => editInOneNote(l) });
  };


  // Projekt ohne bekanntes Notizbuch: erst nachsehen (projekt.json, erster Abgleich), sonst legte man ein zweites an
  const nbKnown = notebooks.length > 0;
  // noch nichts bekannt und OneNote wird gerade gelesen (#307): „wird geprüft“ statt „kein Notizbuch“
  const checking = useProjectCheck(projectId && !nbKnown ? projectId : null) || (!nbKnown && (reading || (!!projectId && firstReadPending(s))));
  // Projekt ohne OneNote: knapp anbieten statt Leerfläche (Notizbuch oder Abschnitt im Team-Notizbuch)
  const noNotebook = !nbKnown && (problem || paused) ? (
    <Empty action={<Btn variant="ghost" disabled={paused} onClick={reloadNotes}>{t("activity.retry")}</Btn>}>
      {paused ? t("notes.waitingForOnenote") : problem}
    </Empty>
  ) : checking ? (
    <Empty laden icon={<span className="app-btn-spin" aria-hidden />}>{t("common.checking")}</Empty>
  ) : (
    <Empty
      laden
      action={
        projectId && (
          <>
            <Btn icon={<Plus size={14} />} onClick={() => mutate(t("notes.onenoteNotebookCreated"), (d) => void createProjectNotes(d, projectId, "notebook"))}>
              {t("common.createNotebook")}
            </Btn>
            {hasTeamNotebook && (
              <Btn variant="ghost" onClick={() => mutate(t("notes.onenoteSectionCreated"), (d) => void createProjectNotes(d, projectId, "section"))}>
                {t("common.sectionInTheTeamNotebook")}
              </Btn>
            )}
          </>
        )
      }
    >
      {t("common.noNotebook")}
    </Empty>
  );

  // Strg C: Titel + Link (App und OneNote); Strg D: Seite duplizieren (wird nach OneNote übertragen)
  const pageLink = (id: ID) => objectLink(getState(), "note", id);
  const duplicatePage = (id: ID) => {
    let copy: ID | undefined;
    mutate(t("notes.pageDuplicated"), (d) => {
      copy = copyPage(d, id);
    });
    if (!copy) return false;
    openPage(copy);
    toast(t("notes.pageDuplicated"), { label: t("common.undo"), run: undoThis() });
    return true;
  };
  useClipTarget({
    kinds: ["note"],
    selection: () => (current ? { kind: "note", ids: [current.page.id] } : null),
    describe: (_k, ids) => {
      const st = getState();
      const pages = ids.map((id) => locate(st, notebooks, id)).filter((l): l is Located => !!l);
      if (!pages.length) return null;
      const title = (l: Located) => l.page.title || t("common.untitledPage");
      return {
        label: t("notes.linkToPage"),
        text: pages.map((l) => { const one = oneNoteLink(st, l.notebook, l.section, l.page, false); return `${title(l)}\n${pageLink(l.page.id)}${one ? `\nIn OneNote: ${one}` : ""}`; }).join("\n\n"), // i18n-ignore („In OneNote“ wie bisher)
        html: pages.map((l) => { const one = oneNoteLink(st, l.notebook, l.section, l.page, false); return `${linkHtml(pageLink(l.page.id), title(l))}${one ? ` (${linkHtml(one, "OneNote")})` : ""}`; }).join("<br>"),
      };
    },
    duplicate: (_k, ids) => duplicatePage(ids[0]!),
  });

  const pageEntries = (l: Located): MenuEntry[] => [
    { label: t("notes.editInOnenote"), icon: <AppMark app="onenote" />, hint: "↗", onSelect: () => editInOneNote(l) },
    !mobile && { label: t("notes.openInOnenoteApp"), icon: <NotebookPen size={16} />, onSelect: () => openIf(oneNoteDesktop(s, l.notebook, l.section, l.page)) },
    { label: t("notes.newPageInOnenote"), icon: <Plus size={16} />, onSelect: () => startNewPage(l.section.id) },
    "divider",
    { label: t("common.copyLink"), icon: <Link2 size={16} />, shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", "note", [l.page.id]) },
    { label: t("common.duplicate"), icon: <CopyPlus size={16} />, shortcut: kbd("Mod D"), onSelect: () => duplicatePage(l.page.id) },
    sendToMenu({ kind: "note", items: [{ kind: "note", id: l.page.id, title: l.page.title || t("common.untitledPage") }] }, { exclude: ["notes"] }),
  ];
  const sectionEntries = (sec: NoteSection): MenuEntry[] => [
    { label: t("notes.newPageInOnenote"), icon: <Plus size={16} />, onSelect: () => startNewPage(sec.id) },
    { label: t("notes.openSectionInOnenote"), icon: <AppMark app="onenote" />, hint: "↗", onSelect: () => openIf(oneNoteLink(s, nbOf(sec), sec)) },
  ];
  const notebookEntries = (nb: Notebook): MenuEntry[] => [
    { label: t("common.openInOnenote"), icon: <AppMark app="onenote" />, hint: "↗", onSelect: () => openIf(oneNoteLink(s, nb)) },
    !mobile && { label: t("notes.openInOnenoteApp"), icon: <NotebookPen size={16} />, onSelect: () => openIf(oneNoteDesktop(s, nb)) },
  ];

  // ------------------------------------------------------------ Navigation links
  const hits = query.trim() ? searchPages(s, nbIds, query) : null;

  // Notizbücher (Unternehmen: Hunderte Projekte) – nur die sichtbaren werden gebaut (Windowed unten)
  // Baum als flache Zeilenliste (Notizbuch, Abschnitt, Seite): gefenstert wird je Zeile, nicht je Notizbuch – im
  // Unternehmen sind sonst Hunderte aufgeklappte Abschnitte und Seiten im DOM
  type TreeRow = { kind: "notebook"; nb: Notebook } | { kind: "section"; nb: Notebook; sec: NoteSection; pages: number } | { kind: "page"; nb: Notebook; sec: NoteSection; page: NotePage } | { kind: "new"; sec: NoteSection };
  const d = flat ? -1 : 0;
  const treeRows: TreeRow[] = [];
  for (const nb of notebooks) {
    if (!flat) treeRows.push({ kind: "notebook", nb });
    if (!flat && !open.has(nb.id)) continue;
    for (const sec of sectionsOf(s, nb.id)) {
      const pages = pagesOf(s, sec.id);
      treeRows.push({ kind: "section", nb, sec, pages: pages.length });
      if (open.has(sec.id)) for (const page of pages) treeRows.push({ kind: "page", nb, sec, page });
      if (creating === sec.id) treeRows.push({ kind: "new", sec });
    }
  }
  const treeRow = (row: TreeRow) => {
    if (row.kind === "notebook") {
      const nb = row.nb;
      const nbProject = nb.projectId ? s.projects.find((p) => p.id === nb.projectId) : undefined;
      return (
        <NavRow
          key={nb.id}
          depth={0}
          icon={nbProject ? <ProjectIcon project={nbProject} /> : <BookOpen size={16} strokeWidth={1.6} />}
          label={nb.name}
          strong
          open={open.has(nb.id)}
          onToggle={() => toggle(nb.id)}
          onClick={() => toggle(nb.id)}
          onMenu={(e) => menu.openAt(e, notebookEntries(nb))}
          onMenuButton={(el) => menu.openBelow(el, notebookEntries(nb))}
          external={{ label: t("common.openInOnenote"), run: () => openIf(oneNoteLink(s, nb)) }}
        />
      );
    }
    if (row.kind === "section") {
      const sec = row.sec;
      return (
        <NavRow
          key={sec.id}
          depth={d + 1}
          icon={<Layers size={15} strokeWidth={1.6} />}
          label={sec.name}
          open={open.has(sec.id)}
          count={row.pages}
          onToggle={() => toggle(sec.id)}
          onClick={() => toggle(sec.id)}
          onMenu={(e) => menu.openAt(e, sectionEntries(sec))}
          onMenuButton={(el) => menu.openBelow(el, sectionEntries(sec))}
          add={{ label: t("notes.newPageInOnenote"), run: () => startNewPage(sec.id) }}
          section={sec.id}
        />
      );
    }
    if (row.kind === "new") return <NewPageRow key={`new:${row.sec.id}`} depth={d + 2} onDone={(title, openNow) => finishNewPage(row.sec.id, title, openNow)} />;
    const p = row.page;
    const l = { page: p, section: row.sec, notebook: row.nb };
    return (
      <NavRow
        key={p.id}
        depth={d + 2}
        icon={<PageIcon icon={p.icon} size={15} />}
        label={p.title || t("common.untitledPage")}
        muted={!p.title}
        active={p.id === pageId}
        onClick={() => openPage(p.id)}
        onMenu={(e) => menu.openAt(e, pageEntries(l))}
        onMenuButton={(el) => menu.openBelow(el, pageEntries(l))}
        external={{ label: t("notes.editInOnenote"), run: () => editInOneNote(l) }}
        section={row.sec.id}
        drag={() => ({ kind: "note", items: [{ kind: "note", id: p.id, title: p.title || t("common.untitledPage") }] })}
        mark={<EintragHinweis id={p.id} graph={p.graph} />}
      />
    );
  };

  const nav = (
    <div className="nt-nav">
      <div className="nt-nav-head">
        <label className="app-search nt-search">
          <Search size={15} />
          <input value={query} placeholder={t("notes.searchNotes")} aria-label={t("notes.searchNotes")} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} />
          {query && (
            <button type="button" className="app-icon-btn is-small" aria-label={t("common.clearSearch2")} data-tip={t("common.clearSearch2")} onClick={() => setQuery("")}>
              <X size={13} />
            </button>
          )}
        </label>
        <IconBtn
          label={t("notes.newPageInOnenote")}
          icon={<Plus size={16} />}
          onClick={(e) => {
            const target = current?.section.id;
            if (target) return startNewPage(target);
            const options = notebooks.flatMap((nb) => sectionsOf(s, nb.id).map((sec) => ({ label: `${nb.name} › ${sec.name}`, onSelect: () => startNewPage(sec.id) })));
            menu.openBelow(e.currentTarget, options.length ? options : [{ label: t("notes.noSectionYet"), disabled: true }]);
          }}
        />
        {flat && <IconBtn label={t("common.notebook")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, notebookEntries(notebooks[0]!))} />}
        {/* nachsehen (#307): Zwischenstand steht, der Ring läuft daneben; „Neu laden“ liest sofort */}
        {reading ? <span className="app-btn-spin nt-reading" role="status" aria-label={t("notes.reading")} /> : <IconBtn label={t("notes.reload")} icon={<RefreshCw size={15} />} disabled={paused} onClick={reloadNotes} />}
      </div>
      {/* Projekt-Notizbuch ohne gemeinsames Team liegt im eigenen OneNote (graph/exec.ts notebook.create) – ehrlich sagen (Audit Aufgaben #7) */}
      {notebooks.some((nb) => nb.projectId && nb.graph?.extra?.owner === "me") && <p className="nt-private app-muted" data-tip={t("notes.onlyYoursTip")}>{t("notes.onlyYours")}</p>}
      <div className="nt-nav-body" role="tree" aria-label={t("notes.notebooks")} ref={mergeRefs(navZone, navScroll, toTop.ref)}>
        {hits ? (
          hits.length ? (
            hits.map((h) => {
              const sec = s.sections.find((x) => x.id === h.page.sectionId);
              const nb = notebooks.find((n) => n.id === sec?.notebookId);
              return (
                <button key={h.page.id} type="button" className={`nt-hit${h.page.id === pageId ? " is-on" : ""}`} onClick={() => openPage(h.page.id)}>
                  <span className="nt-hit-title">
                    <PageIcon icon={h.page.icon} size={14} />
                    <span className="app-ellipsis">{h.page.title || t("common.untitledPage")}</span>
                  </span>
                  <span className="app-muted app-ellipsis nt-hit-path">
                    {nb?.name} › {sec?.name}
                  </span>
                  {h.snippet && <span className="app-secondary nt-hit-snippet">{h.snippet}</span>}
                </button>
              );
            })
          ) : (
            <Empty laden>{t("common.noResults")}</Empty>
          )
        ) : notebooks.length ? (
          <Windowed count={treeRows.length} estimate={32} render={(i) => treeRow(treeRows[i]!)} />
        ) : (
          noNotebook
        )}
        {toTop.button}
      </div>
    </div>
  );

  // ------------------------------------------------------------ Seite rechts
  const pageView = current ? (
    <div className="nt-main">
      <div className="app-toolbar nt-bar">
        {single && <DetailBack icon={<ChevronLeft size={18} />} onBack={() => setMobilePane("nav")} />}
        <span className="app-spacer" />
        <SyncState page={current.page} />
        {(() => {
          const url = oneNoteLink(s, current.notebook, current.section, current.page);
          // noch nicht in OneNote (#307): kein Link aus lokalen IDs, sondern der Zustand
          if (!url) return <span className="nt-sync" role="status">{paused ? t("notes.waitingForOnenote") : t("notes.beingCreated")}</span>;
          return <OpenInButton app="onenote" url={url} label={mobile ? t("common.edit") : t("notes.editInOnenote")} />;
        })()}
        <IconBtn label={t("notes.pageActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, pageEntries(current))} />
      </div>
      <div className="nt-scroll" onDoubleClick={(e) => !(e.target as HTMLElement).closest("button, a, input") && editInOneNote(current)}>
        <PageView key={current.page.id} s={s} page={current.page} paused={paused} onEdit={() => editInOneNote(current)} />
      </div>
    </div>
  ) : (
    <div className="nt-main">
      {single && (
        <div className="app-toolbar nt-bar">
          <DetailBack icon={<ChevronLeft size={18} />} onBack={() => setMobilePane("nav")} />
        </div>
      )}
      <Empty laden icon={<NotebookPen size={28} />}>{t("notes.noPageSelected")}</Empty>
    </div>
  );

  return (
    <div className="nt" ref={viewRef}>
      {projectId && !notebooks.length ? (
        noNotebook
      ) : single ? (
        mobilePane === "nav" || !current ? nav : pageView
      ) : (
        <Panes>
          <Pane width={navW} className="nt-nav-pane" label={t("notes.notebooks")}>
            {nav}
          </Pane>
          <Divider label={t("notes.notebooks")} value={navW} min={200} max={460} onChange={setNavW} onReset={resetNavW} />
          <Pane label={t("common.page")}>{pageView}</Pane>
        </Panes>
      )}
      {menu.element}
    </div>
  );
}

/** Stand der OneNote-Synchronisation (dezent) */
function SyncState({ page }: { page: NotePage }) {
  const at = new Date(page.updatedAt);
  // Stand noch unbekannt (nur gelistet, #307): nichts anzeigen statt abzustürzen
  if (Number.isNaN(at.getTime())) return null;
  const today = at.toDateString() === new Date().toDateString();
  const label = today ? fmtTime(at) : dateFormat({ day: "numeric", month: "short" }).format(at);
  return (
    <span className="nt-sync" data-tip={t("notes.syncedFromOnenote")} role="status">
      <Cloud size={14} />
      <span>{label}</span>
    </span>
  );
}

function NewPageRow({ depth, onDone }: { depth: number; onDone: (title: string, openNow: boolean) => void }) {
  const done = useRef(false);
  const finish = (title: string, openNow: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(title, openNow);
  };
  return (
    <div className="app-row nt-row is-new" style={{ paddingLeft: 4 + depth * 14 }}>
      <span className="nt-twisty-space" />
      <span className="nt-row-icon">
        <AppMark app="onenote" size={15} />
      </span>
      <input
        autoFocus
        className="app-input nt-rename"
        placeholder={t("notes.pageTitleEnterOpensOnenote")}
        aria-label={t("notes.titleOfTheNewPage")}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") finish(e.currentTarget.value, true);
          if (e.key === "Escape") finish("", false);
        }}
        onBlur={(e) => finish(e.currentTarget.value, false)}
      />
    </div>
  );
}

function NavRow(props: {
  depth: number;
  icon: ReactNode;
  label: string;
  strong?: boolean;
  muted?: boolean;
  active?: boolean;
  open?: boolean;
  count?: number;
  add?: { label: string; run: () => void };
  external?: { label: string; run: () => void };
  onToggle?: () => void;
  onClick: () => void;
  onMenu: (e: ReactMouseEvent) => void;
  onMenuButton: (el: HTMLElement) => void;
  /** Ziehbar (Seite) */
  drag?: () => DragPayload;
  /** Ablageziel (Abschnitt) */
  section?: ID;
  /** Warnzeichen: Microsoft 365 hat eine Änderung an der Seite nicht übernommen (#408) */
  mark?: ReactNode;
}) {
  const expandable = props.onToggle !== undefined;
  const action = (label: string, icon: ReactNode, run: (e: ReactMouseEvent<HTMLButtonElement>) => void, extra = "") => (
    <button
      type="button"
      className={`app-icon-btn is-small${extra}`}
      aria-label={label}
      data-tip={label}
      onClick={(e) => {
        e.stopPropagation();
        run(e);
      }}
    >
      {icon}
    </button>
  );
  return (
    <div
      role="treeitem"
      aria-selected={props.active}
      aria-expanded={expandable ? props.open : undefined}
      tabIndex={props.active ? 0 : -1}
      className={`app-row nt-row${props.active ? " is-selected" : ""}${props.strong ? " is-strong" : ""}`}
      style={{ paddingLeft: 4 + props.depth * 14 }}
      data-section={props.section}
      onClick={props.onClick}
      onPointerDown={props.drag ? (e) => startDrag(e, props.drag!) : undefined}
      onContextMenu={props.onMenu}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") props.onClick();
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const rows = Array.from(e.currentTarget.closest(".nt-nav-body")!.querySelectorAll<HTMLElement>(".nt-row"));
          rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        } else return;
        e.preventDefault();
      }}
    >
      {expandable ? (
        <button
          type="button"
          tabIndex={-1}
          className="nt-twisty"
          aria-label={props.open ? t("common.collapse") : t("common.expand")}
          onClick={(e) => {
            e.stopPropagation();
            props.onToggle?.();
          }}
        >
          {props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      ) : (
        <span className="nt-twisty-space" />
      )}
      <span className="nt-row-icon">{props.icon}</span>
      <span className={`app-ellipsis nt-row-label${props.muted ? " app-muted" : ""}`}>{props.label}</span>
      {props.mark}
      {props.count !== undefined && !props.open && props.count > 0 && <span className="app-count nt-row-count">{props.count}</span>}
      <span className="app-row-actions nt-row-actions">
        {props.add && action(props.add.label, <Plus size={14} />, props.add.run)}
        {props.external && action(props.external.label, <AppMark app="onenote" size={14} />, props.external.run, " nt-ext")}
        {action(t("common.actions"), <MoreHorizontal size={14} />, (e) => props.onMenuButton(e.currentTarget))}
      </span>
    </div>
  );
}
