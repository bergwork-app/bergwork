// Navigationsbereich links: Schnellzugriff, Ablagen mit aufklappbaren Ordnern, Projekte, Papierkorb.

import { useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Clock, Cloud, FolderKanban, HardDrive, Monitor, Smartphone, Star, Trash2, FolderSymlink } from "../../ui/icons";
import type { FileNode, FileRoot, ID, State } from "../../domain/types";
import { mountedRoot, childrenOf } from "../../domain/files";
import { FileIcon } from "./previews";
import { folderDenied } from "../../platform/filesync";
import { folderKey } from "./treeKeys";
import { ProjectIcon } from "../../ui/primitives";
import { springNative } from "../../ui/dnd";
import { t } from "../../i18n";
import { downloadsRoot, openDownloadsCount } from "../../domain/downloads";
import "../../i18n/downloads";
import "../../i18n/laufwerke";
import { DriveIcon, absentTip } from "./driveUi";
import type { Drive, PortableDevice } from "../../platform/types";
import { driveHere } from "../../domain/drives";

/** Einhängepunkt, über den eine Ablage betreten wurde (Projektordner im Unternehmen-Explorer, domain/mounts.ts) */
export interface Via {
  rootId: ID;
  folderId: ID | null;
}

export type Loc =
  /** `via`: über diese Ordner anderer Ablagen betreten (Adresszeile zeigt deren Pfad); fehlt = vom Herkunftsort übernehmen */
  | { kind: "folder"; rootId: ID; folderId: ID | null; via?: Via[] }
  | { kind: "projects" }
  | { kind: "quick" }
  | { kind: "recent" }
  | { kind: "trash" }
  /** „Dieser PC“: Laufwerke als Kacheln */
  | { kind: "thispc" }
  /** Geöffnetes ZIP-Archiv (nur lesend), `dir` mit „/“ am Ende, "" = oberste Ebene */
  | { kind: "zip"; fileId: ID; dir: string }
  /** Tragbares Gerät ohne Laufwerksbuchstaben (MTP, platform/devices.ts): `trail` = Ordner darunter bis hierher */
  | { kind: "device"; device: string; name: string; trail: { key: string; name: string }[] };

export const sameLoc = (a: Loc, b: Loc) =>
  a.kind === b.kind &&
  (a.kind !== "folder" || (b.kind === "folder" && a.rootId === b.rootId && a.folderId === b.folderId)) &&
  (a.kind !== "zip" || (b.kind === "zip" && a.fileId === b.fileId && a.dir === b.dir)) &&
  (a.kind !== "device" || (b.kind === "device" && a.device === b.device && a.trail.map((t) => t.key).join("\u0000") === b.trail.map((t) => t.key).join("\u0000")));

export interface TreeProps {
  s: State;
  ownRoots: FileRoot[];
  projectRoots: FileRoot[];
  rootName: (r: FileRoot) => string;
  favorites: FileNode[];
  trashCount: number;
  loc: Loc;
  expanded: Set<string>;
  onToggle: (key: string, open?: boolean) => void;
  onGo: (loc: Loc) => void;
  onOpenNode: (node: FileNode) => void;
  /** Drop auf einen Ordner (`folderId` null = Wurzel) oder in den Papierkorb */
  onDrop: (e: DragEvent, target: { rootId: ID; folderId: ID | null } | "trash") => void;
  canDrop: (e: DragEvent) => boolean;
  /** Über einem Ziel: Kopieren/Verschieben am Zeiger und als Ziehwirkung (FilesView) */
  onDragOverTarget: (e: DragEvent, target: { rootId: ID; folderId: ID | null } | "trash") => void;
  onContext: (e: ReactMouseEvent, what: { node: FileNode } | { root: FileRoot } | "trash" | "background" | "thispc") => void;
  /** Mittelklick auf Ordner, Laufwerk bzw. „Dieser PC“: in neuem Tab (store/tabs.ts) */
  onMiddle?: (what: { node: FileNode } | { root: FileRoot } | "thispc") => void;
  /** „Dieser PC“ (Meine Dateien am Desktop): Laufwerke und welche gerade stecken */
  thisPc?: { roots: FileRoot[]; drives: Drive[] | null; devices?: PortableDevice[] | null };
}

const folderSort = (a: FileNode, b: FileNode) => a.name.localeCompare(b.name, "de", { numeric: true, sensitivity: "base" });

export function Tree(props: TreeProps) {
  const [dropKey, setDropKey] = useState<string | null>(null);
  const { s, loc } = props;

  const dropProps = (key: string, target: { rootId: ID; folderId: ID | null } | "trash") => ({
    dropTarget: target === "trash" ? undefined : target,
    onDragOver: (e: DragEvent) => {
      if (!props.canDrop(e)) return;
      e.preventDefault();
      e.stopPropagation();
      props.onDragOverTarget(e, target);
      if (dropKey !== key) setDropKey(key);
      if (target !== "trash") springNative(e, `tree:${key}`, e.currentTarget as HTMLElement, () => props.onGo({ kind: "folder", rootId: target.rootId, folderId: target.folderId }));
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropKey((k) => (k === key ? null : k));
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropKey(null);
      props.onDrop(e, target);
    },
  });

  /** Aufgeklappte Ordner als flache Zeilenliste (lange Listen zeichnet `TreeWindow` nur im sichtbaren Ausschnitt) */
  const folderRows = (rootId: ID, parentId: ID | null, depth: number, out: ReactNode[] = [], via: Via[] = []): ReactNode[] => {
    for (const f of childrenOf(s, rootId, parentId)
      .filter((x) => x.kind === "folder")
      .sort(folderSort)) {
      // Ordner, der eine andere Ablage ist: deren Ordner darunter, mit dem Einhängepunkt als Weg
      const inner = mountedRoot(s, f.rootId, f.id);
      const childVia = inner && inner !== f.rootId ? [...via, { rootId: f.rootId, folderId: f.id }] : via;
      // ohne Zugriff (#235): gedämpft, nicht aufklappbar, „Kein Zugriff“ als Tooltip
      const noAccess = folderDenied(f.rootId, f.id);
      const hasKids = !noAccess && childrenOf(s, f.rootId, f.id).some((c) => c.kind === "folder");
      // gemerkt über den Pfad, nicht die Knoten-ID (features/files/treeKeys.ts, #252)
      const key = folderKey(s, f);
      const open = props.expanded.has(key);
      out.push(
        <Row
          key={f.id}
          depth={depth}
          icon={<FileIcon node={f} />}
          label={f.name}
          active={loc.kind === "folder" && loc.folderId === f.id}
          expandable={hasKids}
          absent={noAccess}
          tip={noAccess ? t("files.noAccess") : undefined}
          open={open}
          onToggle={() => props.onToggle(key)}
          onClick={() => props.onGo({ kind: "folder", rootId: f.rootId, folderId: f.id, via })}
          onContextMenu={(e) => props.onContext(e, { node: f })}
          onMiddle={props.onMiddle && (() => props.onMiddle!({ node: f }))}
          dropping={dropKey === f.id}
          {...dropProps(f.id, { rootId: f.rootId, folderId: f.id })}
        />,
      );
      if (open && hasKids) folderRows(f.rootId, f.id, depth + 1, out, childVia);
    }
    return out;
  };

  const rootRow = (r: FileRoot, depth: number) => {
    const key = `root|${r.id}`;
    // Laufwerk bzw. angehefteter Ordner darauf, Datenträger steckt nicht: Eintrag bleibt, ohne Inhalt
    const absent = !!r.drive && !!props.thisPc?.drives && !driveHere(r, props.thisPc.drives);
    const open = props.expanded.has(key) && !absent;
    const hasKids = !absent && childrenOf(s, r.id, null).some((c) => c.kind === "folder");
    const project = r.kind === "project" && !r.linked ? s.projects.find((p) => p.id === r.projectId) : undefined;
    // weiterer Ordner eines Projekts (NAS, CAD …): Verknüpfungssymbol statt Projektsymbol
    const icon = r.drive && !r.drive.sub ? <DriveIcon kind={r.drive.kind} system={r.drive.system} /> : r.linked ? <FolderSymlink size={16} strokeWidth={1.6} /> : project ? <ProjectIcon project={project} /> : r.kind === "project" ? <FileIcon node={{ kind: "folder", name: "" }} /> : r.location?.startsWith("OneDrive") || r.location?.startsWith("SharePoint") ? <Cloud size={16} strokeWidth={1.6} /> : <HardDrive size={16} strokeWidth={1.6} />;
    return (
      <div key={r.id} role="none">
        <Row
          depth={depth}
          icon={icon}
          label={props.rootName(r)}
          strong={depth === 0}
          absent={absent}
          tip={absent ? absentTip(r) : undefined}
          active={loc.kind === "folder" && loc.rootId === r.id && loc.folderId === null}
          expandable={hasKids}
          open={open}
          onToggle={() => props.onToggle(key)}
          onClick={() => props.onGo({ kind: "folder", rootId: r.id, folderId: null, via: [] })}
          onContextMenu={(e) => props.onContext(e, { root: r })}
          onMiddle={props.onMiddle && !absent ? () => props.onMiddle!({ root: r }) : undefined}
          dropping={dropKey === key}
          {...downloadsCount(r)}
          {...(absent ? {} : dropProps(key, { rootId: r.id, folderId: null }))}
        />
        {open && hasKids && <TreeWindow rows={folderRows(r.id, null, depth + 1)} />}
      </div>
    );
  };

  /** Downloads: offene (noch einzusortierende) Dateien wie die Zahl am Namen (domain/downloads.ts) */
  const downloadsCount = (r: FileRoot) => {
    if (r.id !== downloadsRoot(s)?.id) return {};
    const n = openDownloadsCount(s);
    return n ? { count: n, countTip: t("downloads.countTip", { count: n }) } : {};
  };

  const pcOpen = props.expanded.has("thispc");
  const quickOpen = props.expanded.has("quick");
  const projectsOpen = props.expanded.has("projects");
  return (
    <nav
      className="fx-tree"
      aria-label={t("files.navigationPane")}
      role="tree"
      onContextMenu={(e) => {
        // Leerraum und Schnellzugriff: „Ordner hinzufügen“ (Meine Dateien)
        const row = (e.target as HTMLElement).closest(".fx-tree-row");
        if (row && !row.hasAttribute("data-quick")) return;
        props.onContext(e, "background");
      }}
    >
      <Row
        depth={0}
        icon={<Star size={16} strokeWidth={1.6} />}
        label={t("files.quickAccess")}
        quick
        active={loc.kind === "quick"}
        expandable={props.favorites.length > 0}
        open={quickOpen}
        onToggle={() => props.onToggle("quick")}
        onClick={() => props.onGo({ kind: "quick" })}
      />
      {quickOpen &&
        props.favorites.map((f) => (
          <Row
            key={f.id}
            depth={1}
            icon={<FileIcon node={f} />}
            label={f.name}
            active={f.kind === "folder" && loc.kind === "folder" && loc.folderId === f.id}
            onClick={() => props.onOpenNode(f)}
            onContextMenu={(e) => props.onContext(e, { node: f })}
            dropping={f.kind === "folder" && dropKey === `fav|${f.id}`}
            {...(f.kind === "folder" ? dropProps(`fav|${f.id}`, { rootId: f.rootId, folderId: f.id }) : {})}
          />
        ))}
      <Row depth={0} icon={<Clock size={16} strokeWidth={1.6} />} label={t("files.recent")} active={loc.kind === "recent"} onClick={() => props.onGo({ kind: "recent" })} />
      <div className="fx-tree-sep" />
      {props.ownRoots.map((r) => rootRow(r, 0))}
      {props.thisPc && (
        <>
          <Row
            depth={0}
            icon={<Monitor size={16} strokeWidth={1.6} />}
            label={t("drives.thisPc")}
            strong
            active={loc.kind === "thispc"}
            expandable={props.thisPc.roots.length > 0 || !!props.thisPc.devices?.length}
            open={pcOpen}
            onToggle={() => props.onToggle("thispc")}
            onClick={() => props.onGo({ kind: "thispc" })}
            onContextMenu={(e) => props.onContext(e, "thispc")}
            onMiddle={props.onMiddle && (() => props.onMiddle!("thispc"))}
          />
          {pcOpen && props.thisPc.roots.map((r) => rootRow(r, 1))}
          {pcOpen &&
            props.thisPc.devices?.map((d) => (
              <Row
                key={d.id}
                depth={1}
                icon={<Smartphone size={16} strokeWidth={1.6} />}
                label={d.name || t("drives.portable")}
                active={loc.kind === "device" && loc.device === d.id && !loc.trail.length}
                onClick={() => props.onGo({ kind: "device", device: d.id, name: d.name || t("drives.portable"), trail: [] })}
              />
            ))}
        </>
      )}
      {props.projectRoots.length > 0 && (
        <>
          <Row
            depth={0}
            icon={<FolderKanban size={16} strokeWidth={1.6} />}
            label={t("common.projects")}
            strong
            active={loc.kind === "projects"}
            expandable
            open={projectsOpen}
            onToggle={() => props.onToggle("projects")}
            onClick={() => props.onGo({ kind: "projects" })}
          />
          {projectsOpen && props.projectRoots.map((r) => rootRow(r, 1))}
        </>
      )}
      <div className="fx-tree-sep" />
      <Row
        depth={0}
        icon={<Trash2 size={16} strokeWidth={1.6} />}
        label={t("files.trash")}
        count={props.trashCount || undefined}
        active={loc.kind === "trash"}
        onClick={() => props.onGo({ kind: "trash" })}
        onContextMenu={(e) => props.onContext(e, "trash")}
        dropping={dropKey === "trash"}
        {...dropProps("trash", "trash")}
      />
    </nav>
  );
}

const TREE_WINDOW_FROM = 150;

/** Viele Ordnerzeilen: nur den sichtbaren Ausschnitt des scrollenden Baums zeichnen (Platzhalter halten die Höhe) */
function TreeWindow({ rows }: { rows: ReactNode[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const on = rows.length > TREE_WINDOW_FROM;
  const [range, setRange] = useState<{ from: number; to: number; h: number }>({ from: 0, to: 80, h: 28 });
  useLayoutEffect(() => {
    const el = ref.current;
    const scroller = el?.closest<HTMLElement>(".fx-tree");
    if (!on || !el || !scroller) return;
    const update = () => {
      const h = el.querySelector<HTMLElement>(".fx-tree-row")?.offsetHeight || 28;
      const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const y = scroller.scrollTop - offset;
      const from = Math.max(0, Math.floor(y / h) - 10);
      const to = Math.min(rows.length, Math.ceil((y + scroller.clientHeight) / h) + 10);
      setRange((r) => (r.from === from && r.to === to && r.h === h ? r : { from, to, h }));
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [on, rows.length]);
  if (!on) return <>{rows}</>;
  const to = Math.min(rows.length, Math.max(range.to, range.from + 1));
  return (
    <div ref={ref} role="none">
      <div aria-hidden style={{ height: range.from * range.h }} />
      {rows.slice(range.from, to)}
      <div aria-hidden style={{ height: (rows.length - to) * range.h }} />
    </div>
  );
}

function Row(props: {
  depth: number;
  icon: ReactNode;
  label: string;
  active?: boolean;
  strong?: boolean;
  expandable?: boolean;
  open?: boolean;
  count?: number;
  /** Erklärung der Zahl (Tooltip) */
  countTip?: string;
  dropping?: boolean;
  /** Ziel für das gemeinsame Ziehen (Mails, Anhänge, Notizen, Kontakte → Ordner) */
  dropTarget?: { rootId: ID; folderId: ID | null };
  quick?: boolean;
  /** Datenträger steckt nicht (angeheftet): gedämpft, Tooltip mit „zuletzt gesehen“ */
  absent?: boolean;
  tip?: string;
  onToggle?: () => void;
  onClick: () => void;
  onContextMenu?: (e: ReactMouseEvent) => void;
  /** Mittelklick (in neuem Tab) */
  onMiddle?: () => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
}) {
  return (
    <div
      role="treeitem"
      aria-selected={props.active}
      aria-expanded={props.expandable ? props.open : undefined}
      tabIndex={props.active ? 0 : -1}
      className={`app-row fx-tree-row${props.active ? " is-selected" : ""}${props.strong ? " is-strong" : ""}${props.dropping ? " is-drop" : ""}${props.absent ? " is-absent" : ""}`}
      data-tip={props.tip}
      style={{ paddingLeft: 4 + props.depth * 14 }}
      data-drop-root={props.dropTarget?.rootId}
      data-quick={props.quick || undefined}
      data-drop-folder={props.dropTarget ? props.dropTarget.folderId ?? "" : undefined}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
      // mousedown verhindert das Rollen/Einfügen unter Linux
      onMouseDown={(e) => e.button === 1 && props.onMiddle && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button !== 1 || !props.onMiddle) return;
        e.preventDefault();
        props.onMiddle();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") props.onClick();
        else if (e.key === "ArrowRight" && props.expandable && !props.open) props.onToggle?.();
        else if (e.key === "ArrowLeft" && props.open) props.onToggle?.();
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const rows = Array.from((e.currentTarget.closest(".fx-tree") as HTMLElement).querySelectorAll<HTMLElement>(".fx-tree-row"));
          const i = rows.indexOf(e.currentTarget);
          rows[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
    >
      <button
        type="button"
        tabIndex={-1}
        className="fx-twisty"
        aria-hidden={!props.expandable}
        style={{ visibility: props.expandable ? "visible" : "hidden" }}
        onClick={(e) => {
          e.stopPropagation();
          props.onToggle?.();
        }}
      >
        {props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {props.icon}
      <span className="app-ellipsis fx-tree-label">{props.label}</span>
      {props.count !== undefined && (
        <span className="app-count" data-tip={props.countTip} aria-label={props.countTip}>
          {props.count}
        </span>
      )}
    </div>
  );
}
