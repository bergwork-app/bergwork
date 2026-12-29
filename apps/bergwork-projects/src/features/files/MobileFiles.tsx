// Dateien am Handy (Handy-Etappe 3) – OneDrive/Dateien-App: eine Zeile unter dem Titel (Wurzel: „Name ↑ · Suche · …“,
// im Ordner: „‹ Elternordner · Ordner (Pfadmenü) · Suche · …“, Sortieren dann im „…“), „+“ unten rechts öffnet das Blatt „Neu“ (Foto, Hochladen, Ordner, Dokumente, aus Vorlage) mit
// sichtbarem und wählbarem Zielordner, Verschieben/Kopieren über einen Ordner-Zielwähler als Stapel (statt Ziehen),
// Vorschau im Vollbild mit Teilen / Öffnen in / Info / Löschen. Nur am Handy; der Desktop bleibt unverändert.

import { useMemo, useRef, useState, type ReactNode } from "react";
import { Sheet } from "@bergwork/schliff/touch/Sheet";
import { Camera, ChevronLeft, ChevronRight, ExternalLink, Folder, FolderPlus, Info, MoreHorizontal, Plus, Search, Share2, Trash2, Upload, X } from "../../ui/icons";
import type { FileNode, FileRoot, ID, State } from "../../domain/types";
import { childrenOf, nodeById, rootLabel, type Target } from "../../domain/files";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { fmtSize, Segments } from "../../ui/primitives";
import { FileIcon } from "./previews";
import { ContentView, NodeProps } from "./Preview";
import { t as tr } from "../../i18n";
import "../../i18n/mobil3";
import "./mobile-files.css";

const byName = (a: FileNode, b: FileNode) => a.name.localeCompare(b.name, "de", { numeric: true });

/** „Projekt › Ordner › Unterordner“ */
export function targetPath(s: State, t: Target | null): string {
  if (!t) return "";
  const root = s.fileRoots.find((r) => r.id === t.rootId);
  const parts: string[] = [];
  let n = nodeById(s, t.parentId);
  while (n) {
    parts.unshift(n.name);
    n = nodeById(s, n.parentId);
  }
  return [rootLabel(s, root), ...parts].join(" › ");
}

// ---------------------------------------------------------------- Leiste unter dem Titel

export function FilesBar(props: {
  parent: string | null;
  onUp: () => void;
  title: string | null;
  path: { label: string; run: () => void }[];
  sort: string;
  sortEntries: () => MenuEntry[];
  onSearch: () => void;
  more: (el: HTMLElement) => void;
}) {
  const m = useMenu();
  return (
    <div className="fx-mbar">
      {props.parent !== null && (
        <button type="button" className="fx-mbar-back" onClick={props.onUp} aria-label={tr("mobil3.backTo", { name: props.parent })}>
          <ChevronLeft size={22} aria-hidden />
          <span className="app-ellipsis">{props.parent}</span>
        </button>
      )}
      {props.title !== null ? (
        <button
          type="button"
          className="fx-mbar-title"
          aria-haspopup="menu"
          onClick={(e) => m.openBelow(e.currentTarget, props.path.map((x, i) => ({ label: x.label, icon: <Folder size={16} />, checked: i === props.path.length - 1 ? true : undefined, onSelect: x.run })), tr("mobil3.pathMenu"))}
        >
          <span className="app-ellipsis">{props.title}</span>
        </button>
      ) : (
        <button type="button" className="fx-mbar-sort" aria-haspopup="menu" onClick={(e) => m.openBelow(e.currentTarget, props.sortEntries(), tr("common.sort"))}>
          <span>{props.sort}</span>
        </button>
      )}
      <span className="fx-mbar-gap" />
      <button type="button" className="fx-mbar-icon" aria-label={tr("common.search")} onClick={props.onSearch}>
        <Search size={20} />
      </button>
      <button type="button" className="fx-mbar-icon" aria-label={tr("common.moreActions")} aria-haspopup="menu" onClick={(e) => props.more(e.currentTarget)}>
        <MoreHorizontal size={20} />
      </button>
      {m.element}
    </div>
  );
}

export function FilesFab(props: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="fx-fab" aria-label={props.label} disabled={props.disabled} onClick={props.onClick}>
      <Plus size={26} aria-hidden />
    </button>
  );
}

// ---------------------------------------------------------------- Ordner-Zielwähler (Dateien-App „Bewegen“)

export function FolderPicker(props: {
  s: State;
  roots: FileRoot[];
  initial: Target | null;
  /** werden verschoben: ausgegraut, nicht betretbar */
  exclude: Set<ID>;
  /** „save“: nur ein Knopf „Hier speichern“ (Zielordner im Blatt „Neu“) */
  mode: "move" | "copy" | "save";
  count?: number;
  onPick: (t: Target, mode: "move" | "copy") => void;
  onNewFolder: (t: Target) => Target | null;
  onClose: () => void;
}) {
  const { s } = props;
  const [at, setAt] = useState<Target | null>(props.initial);
  const [mode, setMode] = useState<"move" | "copy">(props.mode === "copy" ? "copy" : "move");
  const root = at ? props.roots.find((r) => r.id === at.rootId) : undefined;
  const here = at ? nodeById(s, at.parentId) : undefined;
  const kids = at ? childrenOf(s, at.rootId, at.parentId).filter((f) => f.kind === "folder" && !f.trashedAt).sort(byName) : [];
  const parentLabel = !at ? null : here ? (nodeById(s, here.parentId)?.name ?? rootLabel(s, root)) : tr("mobil3.storages");
  const back = () => setAt(!at ? null : here ? { rootId: at.rootId, parentId: here.parentId ?? null } : null);
  const title = props.mode === "save" ? tr("mobil3.chooseFolder") : mode === "copy" ? tr("mobil3.copyItems", { count: props.count ?? 1 }) : tr("mobil3.moveItems", { count: props.count ?? 1 });
  const head = (
    <div className="bw-asheet-head fx-fpick-head">
      <h2 className="bw-asheet-title bw-ellipsis">{title}</h2>
      <button type="button" className="fx-mbar-icon" aria-label={tr("common.close")} onClick={props.onClose}>
        <X size={20} />
      </button>
    </div>
  );
  return (
    <Sheet label={title} onClose={props.onClose} head={head} full className="fx-fpick">
      {props.mode !== "save" && (
        <div className="fx-fpick-mode">
          <Segments
            label={title}
            value={mode}
            onChange={setMode}
            options={[
              { value: "move", label: tr("mobil3.moveMode") },
              { value: "copy", label: tr("mobil3.copyMode") },
            ]}
          />
        </div>
      )}
      <div className="fx-fpick-where">
        {parentLabel !== null && (
          <button type="button" className="fx-mbar-back" onClick={back}>
            <ChevronLeft size={20} aria-hidden />
            <span className="app-ellipsis">{parentLabel}</span>
          </button>
        )}
        <strong className="app-ellipsis">{!at ? tr("mobil3.storages") : here ? here.name : rootLabel(s, root)}</strong>
      </div>
      <div className="fx-fpick-list" role="listbox" aria-label={tr("mobil3.chooseFolder")}>
        {!at &&
          props.roots.map((r) => (
            <button key={r.id} type="button" className="fx-fpick-row" onClick={() => setAt({ rootId: r.id, parentId: null })}>
              <FileIcon node={{ kind: "folder", name: rootLabel(s, r) }} size={20} />
              <span className="app-ellipsis">{rootLabel(s, r)}</span>
              <ChevronRight size={18} className="fx-fpick-more" aria-hidden />
            </button>
          ))}
        {at &&
          kids.map((k) => {
            const moving = props.exclude.has(k.id);
            return (
              <button key={k.id} type="button" className={`fx-fpick-row${moving ? " is-moving" : ""}`} disabled={moving} onClick={() => setAt({ rootId: k.rootId, parentId: k.id })}>
                <FileIcon node={k} size={20} />
                <span className="fx-fpick-text">
                  <span className="app-ellipsis">{k.name}</span>
                  {moving && <span className="fx-fpick-sub">{tr("mobil3.willMove")}</span>}
                </span>
                {!moving && <ChevronRight size={18} className="fx-fpick-more" aria-hidden />}
              </button>
            );
          })}
        {at && !kids.length && <p className="fx-fpick-none">{tr("mobil3.noSubfolders")}</p>}
      </div>
      <div className="fx-fpick-foot">
        <button
          type="button"
          className="fx-sheet-btn"
          disabled={!at}
          onClick={() => {
            if (!at) return;
            const t = props.onNewFolder(at);
            if (t) setAt(t);
          }}
        >
          <FolderPlus size={18} aria-hidden /> {tr("mobil3.newFolder")}
        </button>
        <button type="button" className="fx-sheet-btn is-primary" disabled={!at} onClick={() => at && (props.onClose(), props.onPick(at, mode))}>
          {props.mode === "save" ? tr("mobil3.saveHere") : mode === "copy" ? tr("mobil3.copyHere") : tr("mobil3.moveHere")}
        </button>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Blatt „Neu“ (OneDrive „+“)

export function NewSheet(props: {
  s: State;
  roots: FileRoot[];
  target: Target;
  /** Einträge „Neu“ der Desktop-Ansicht für ein Ziel (Ordner, aus Vorlage, Dokumente) – derselbe Inhalt */
  entries: (t: Target) => MenuEntry[];
  onPhoto: (t: Target) => void;
  onUpload: (t: Target) => void;
  onNewFolder: (t: Target) => Target | null;
  onClose: () => void;
}) {
  const [target, setTarget] = useState(props.target);
  const [picking, setPicking] = useState(false);
  const all = props.entries(target).filter((e): e is Exclude<MenuEntry, "divider" | null | false | undefined> => !!e && e !== "divider");
  const [folderEntry, templateEntry, ...docs] = all;
  const run = (fn?: () => void) => () => {
    props.onClose();
    fn?.();
  };
  const head = (
    <div className="bw-asheet-head fx-fpick-head">
      <h2 className="bw-asheet-title">{tr("mobil3.newTitle")}</h2>
      <button type="button" className="fx-mbar-icon" aria-label={tr("common.close")} onClick={props.onClose}>
        <X size={20} />
      </button>
    </div>
  );
  const tile = (label: string, icon: ReactNode, onClick: () => void) => (
    <button type="button" className="fx-new-tile" onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
  return (
    <>
      <Sheet label={tr("mobil3.newTitle")} onClose={props.onClose} head={head} className="fx-newsheet">
        <button type="button" className="fx-new-where" onClick={() => setPicking(true)}>
          <Folder size={18} aria-hidden />
          <span className="fx-new-where-text">
            <span className="fx-new-where-label">{tr("mobil3.saveIn")}</span>
            <span className="app-ellipsis">{targetPath(props.s, target)}</span>
          </span>
          <ChevronRight size={18} aria-hidden />
        </button>
        <div className="fx-new-tiles">
          {tile(tr("mobil3.photo"), <Camera size={22} />, run(() => props.onPhoto(target)))}
          {tile(tr("mobil3.upload"), <Upload size={22} />, run(() => props.onUpload(target)))}
          {folderEntry && tile(tr("mobil3.folder"), <FolderPlus size={22} />, run(folderEntry.onSelect))}
        </div>
        <div className="bw-asheet-group" role="menu">
          {docs.map((d) => (
            <button key={d.label} type="button" role="menuitem" className="bw-asheet-row" disabled={d.disabled} onClick={run(d.onSelect)}>
              <span className="bw-asheet-icon" aria-hidden>
                {d.icon}
              </span>
              <span className="bw-asheet-text">
                <span className="bw-asheet-label">{d.label}</span>
              </span>
            </button>
          ))}
          {templateEntry && (
            <button type="button" role="menuitem" className="bw-asheet-row" disabled={templateEntry.disabled} onClick={run(templateEntry.onSelect)}>
              <span className="bw-asheet-icon" aria-hidden>
                {templateEntry.icon}
              </span>
              <span className="bw-asheet-text">
                <span className="bw-asheet-label">{tr("mobil3.fromTemplate")}…</span>
              </span>
              <ChevronRight size={20} className="bw-asheet-more" aria-hidden />
            </button>
          )}
        </div>
      </Sheet>
      {picking && <FolderPicker s={props.s} roots={props.roots} initial={target} exclude={new Set()} mode="save" onPick={(t) => setTarget(t)} onNewFolder={props.onNewFolder} onClose={() => setPicking(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- Vorschau im Vollbild (Quick Look / OneDrive)

export function MobileFullView(props: {
  s: State;
  nodes: FileNode[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onShare: (n: FileNode) => void;
  openIn: (n: FileNode) => MenuEntry[];
  onDelete: (n: FileNode) => void;
  onMenu: (el: HTMLElement, n: FileNode) => void;
  onOpenFolder: (n: FileNode) => void;
}) {
  const node = props.nodes[props.index];
  const m = useMenu();
  const [info, setInfo] = useState(false);
  const [bars, setBars] = useState(true);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const count = props.nodes.length;
  const go = (d: number) => count > 1 && props.onIndex((props.index + d + count) % count);
  const sub = useMemo(() => [count > 1 ? tr("mobil3.ofCount", { index: props.index + 1, count }) : null, node?.kind === "file" && node.size ? fmtSize(node.size) : null].filter(Boolean).join(" · "), [count, props.index, node]);
  if (!node) return null;
  return (
    <div className={`fx-mfull${bars ? "" : " is-bare"}`} role="dialog" aria-label={node.name}>
      <header className="fx-mfull-head">
        <button type="button" className="fx-mbar-icon is-accent" aria-label={tr("common.close")} onClick={props.onClose}>
          <ChevronLeft size={26} />
        </button>
        <div className="fx-mfull-title">
          <strong className="app-ellipsis">{node.name}</strong>
          {sub && <span className="app-num">{sub}</span>}
        </div>
        <button type="button" className="fx-mbar-icon" aria-label={tr("common.moreActions")} aria-haspopup="menu" onClick={(e) => props.onMenu(e.currentTarget, node)}>
          <MoreHorizontal size={22} />
        </button>
      </header>
      <div
        className="fx-mfull-body"
        onClick={(e) => e.target === e.currentTarget && setBars((b) => !b)}
        onTouchStart={(e) => (swipe.current = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null)}
        onTouchEnd={(e) => {
          const s0 = swipe.current;
          const p = e.changedTouches[0];
          swipe.current = null;
          if (!s0 || !p) return;
          const dx = p.clientX - s0.x;
          if (Math.abs(dx) > 64 && Math.abs(dx) > 2 * Math.abs(p.clientY - s0.y)) go(dx < 0 ? 1 : -1);
        }}
      >
        <ContentView key={node.id} node={node} full />
      </div>
      {count > 1 && (
        <div className="fx-mfull-dots" aria-hidden>
          {props.nodes.slice(0, 12).map((n, i) => (
            <span key={n.id} className={i === props.index ? "is-on" : undefined} />
          ))}
        </div>
      )}
      <nav className="fx-mfull-bar" aria-label={node.name}>
        <button type="button" onClick={() => props.onShare(node)}>
          <Share2 size={22} aria-hidden />
          <span>{tr("mobil3.share")}</span>
        </button>
        <button type="button" aria-haspopup="menu" onClick={(e) => m.openBelow(e.currentTarget, props.openIn(node), tr("mobil3.openIn"))}>
          <ExternalLink size={22} aria-hidden />
          <span>{tr("mobil3.openIn")}</span>
        </button>
        <button type="button" onClick={() => setInfo(true)}>
          <Info size={22} aria-hidden />
          <span>{tr("mobil3.info")}</span>
        </button>
        <button type="button" className="is-danger" onClick={() => props.onDelete(node)}>
          <Trash2 size={22} aria-hidden />
          <span>{tr("common.delete")}</span>
        </button>
      </nav>
      {m.element}
      {info && (
        <Sheet label={node.name} onClose={() => setInfo(false)} head={<div className="bw-asheet-head"><h2 className="bw-asheet-title bw-ellipsis">{node.name}</h2></div>} className="fx-infosheet">
          <NodeProps s={props.s} node={node} onOpenFolder={(n) => (setInfo(false), props.onOpenFolder(n))} />
        </Sheet>
      )}
    </div>
  );
}
