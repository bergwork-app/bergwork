// Inhaltsbereich: Details (Tabelle mit sortierbaren Spalten), Liste, Kacheln. Inline-Umbenennen.

import { SyncMark } from "../../shell/SyncMark";
import { EintragHinweis } from "../../ui/Hinweis";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Cloud, Inbox, Mail, MoreHorizontal, Pin, Star } from "../../ui/icons";

import { isIntakeFolder } from "../../domain/intake";
import { isOpenDownload } from "../../domain/downloads-edit";
import type { FileNode, ID, State } from "../../domain/types";
import { childrenOf, displayPath, nodeById, splitName, typeLabel, type SortKey } from "../../domain/files";
import { springHeld, springNative } from "../../ui/dnd";
import { person } from "../../domain/selectors";
import { Avatar, Checkbox, fmtSize } from "../../ui/primitives";
import { FileIcon, Thumb } from "./previews";
import { folderDenied, hasLocalFiles, isLocalListed } from "../../platform/filesync";
import { nodeFraction, useNodeTransfer } from "../../platform/transfers";
import { statusText, TransferBar } from "../../shell/Transfers";
import { fmtDate } from "./format";
import { t as tr } from "../../i18n";
import { isFavorite } from "../../domain/file-favorites";
import "../../i18n/downloads";
import { ColumnGrip, contentWidth, resizedJustNow } from "../../ui/columnGrip";
import { layoutRows, rowAt, type ListGroup } from "./listRows";
import { pressedGoneText, pressedLogText, pressedReleaseText, takePressed, type Pressed } from "./pressedRow";
import { closeDraft, openDraft, updateDraft } from "./renameDraft";
import { appLog } from "../../platform/applog";

export type { ListGroup };

export type ViewMode = "details" | "list" | "tiles";

export interface Column {
  key: SortKey | "by";
  label: string;
  width: string;
  align?: "end";
}

export interface ListHandlers {
  /**
   * `order`: Reihenfolge für Umschalt-Bereiche, wenn die Liste sie selbst kennt (sehr große Ordner), `anchor` dann ihr
   * Anker (dessen ID kann sich seit dem Klick geändert haben)
   */
  onClick: (e: ReactMouseEvent, node: FileNode, order?: ID[], anchor?: ID) => void;
  /** Doppelklick */
  onOpen: (node: FileNode) => void;
  /** Touch: langes Drücken erkennen */
  onPointerDown?: (e: ReactPointerEvent, node: FileNode) => void;
  onToggle: (node: FileNode) => void;
  onContext: (e: ReactMouseEvent, node: FileNode) => void;
  /** Mittelklick auf einen Ordner: in neuem Tab (store/tabs.ts) */
  onMiddle?: (node: FileNode) => void;
  onMenuButton: (el: HTMLElement, node: FileNode) => void;
  onDragStart: (e: DragEvent, node: FileNode) => void;
  onDragEnd?: () => void;
  onDropOn: (e: DragEvent, node: FileNode) => void;
  /** Ablegen bzw. darüber im gezeigten Ordner (gerade aufgesprungen, Zeiger ruhig: nicht die Zeile darunter) */
  dropShown?: (e: DragEvent) => void;
  dragOverShown?: (e: DragEvent) => void;
  canDrop: (e: DragEvent) => boolean;
  /** Über einem Ordner: Kopieren/Verschieben am Zeiger und als Ziehwirkung (FilesView) */
  dragOverFolder: (e: DragEvent, node: FileNode) => void;
  onRename: (node: FileNode, name: string | null) => void;
}

/** Ab so vielen Einträgen zeichnet die Liste nur den sichtbaren Ausschnitt (Ordner mit 300–2 000 Einträgen) */
const WINDOW_FROM = 150;
const OVERSCAN = 8;

/**
 * Zeilenfenster für Details, Liste und Kacheln: misst Zeilenhöhe, Kopfhöhe und Spaltenzahl am gezeichneten Raster und
 * zeichnet nur die Zeilen im sichtbaren Bereich des scrollenden `.fx-body` (plus Puffer). Gruppenköpfe stehen als
 * eigene Zeilen dazwischen. Platzhalter oben/unten halten die Gesamthöhe, damit Bildlaufleiste und Sprünge stimmen.
 */
function useRowWindow(count: number, groups: ListGroup[] | undefined, mode: ViewMode, compact: boolean, cursorIndex: number) {
  const grid = useRef<HTMLDivElement>(null);
  const on = count > WINDOW_FROM;
  const [m, setM] = useState({ cols: 1, rowH: 34, headH: 36, gap: 0, from: 0, to: 60 });
  const groupsKey = groups?.map((g) => `${g.count}${g.collapsed ? "-" : "+"}`).join(",") ?? "";
  const layout = useMemo(() => layoutRows(count, groups, on ? m.cols : 1, m.rowH, m.headH), [count, groupsKey, on, m.cols, m.rowH, m.headH]); // eslint-disable-line react-hooks/exhaustive-deps
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useLayoutEffect(() => {
    const el = grid.current;
    const body = el?.closest<HTMLElement>(".fx-body");
    if (!on || !el || !body) return;
    const update = () => {
      const cs = getComputedStyle(el);
      const cols = mode === "details" ? 1 : Math.max(1, cs.gridTemplateColumns.split(" ").filter(Boolean).length);
      const gap = mode === "details" ? 0 : parseFloat(cs.rowGap) || 0;
      const item = el.querySelector<HTMLElement>(".fx-item");
      const rowH = (item?.offsetHeight || (mode === "tiles" ? 190 : mode === "list" ? 30 : compact ? 52 : 34)) + gap;
      const headH = (el.querySelector<HTMLElement>(".fx-group")?.offsetHeight || 36) + gap;
      const head = el.querySelector<HTMLElement>(".fx-head")?.offsetHeight ?? 0;
      const y = Math.max(0, body.scrollTop - (el.offsetTop || 0) - head);
      // Lage aus dem neuen Maß (Spalten können sich gerade geändert haben)
      const { rows } = cols === m.cols && rowH === m.rowH && headH === m.headH ? layoutRef.current : layoutRows(count, groups, cols, rowH, headH);
      const from = Math.max(0, rowAt(rows, y) - OVERSCAN);
      const to = Math.min(rows.length, rowAt(rows, y + body.clientHeight) + 1 + OVERSCAN);
      setM((o) => {
        const n = { cols, rowH, headH, gap, from, to };
        return o.cols === n.cols && o.rowH === n.rowH && o.headH === n.headH && o.from === n.from && o.to === n.to && o.gap === n.gap ? o : n;
      });
    };
    update();
    body.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(body);
    ro.observe(el);
    return () => {
      body.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [on, count, groupsKey, mode, compact]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tastatur/Auswahl außerhalb des Ausschnitts: dorthin scrollen (der Eintrag ist sonst nicht gezeichnet)
  useEffect(() => {
    const el = grid.current;
    const body = el?.closest<HTMLElement>(".fx-body");
    if (!on || !el || !body || cursorIndex < 0) return;
    const row = layout.rows.find((r) => r.group === undefined && cursorIndex >= r.from && cursorIndex < r.to);
    if (!row) return;
    const head = el.querySelector<HTMLElement>(".fx-head")?.offsetHeight ?? 0;
    const y = (el.offsetTop || 0) + head + row.y;
    if (y < body.scrollTop + head) body.scrollTop = y - head;
    else if (y + row.h > body.scrollTop + body.clientHeight) body.scrollTop = y + row.h - body.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorIndex, on]);

  if (!on) return { grid, rows: layout.rows, before: 0, after: 0, gap: 0 };
  const rows = layout.rows.slice(m.from, m.to);
  const before = rows[0]?.y ?? 0;
  const last = rows.at(-1);
  return { grid, rows, before, after: Math.max(0, layout.height - (last ? last.y + last.h : 0)), gap: m.gap };
}

/** Platzhalter für nicht gezeichnete Zeilen (über die ganze Rasterbreite) */
function Spacer({ height, gap = 0 }: { height: number; gap?: number }) {
  return height > 0 ? <div className="fx-spacer" aria-hidden style={{ height: Math.max(0, height - gap), gridColumn: "1 / -1" }} /> : null;
}

export function FileList(props: {
  s: State;
  items: FileNode[];
  mode: ViewMode;
  compact: boolean;
  columns: Column[];
  selected: Set<ID>;
  cursor: ID | null;
  renaming: { id: ID; attempt: number } | null;
  cut: Set<ID>;
  /** wird gerade gezogen (Quelle leicht gedimmt) */
  dragging?: Set<ID>;
  sort: { key: SortKey; dir: 1 | -1 };
  onSort: (key: SortKey) => void;
  touch: boolean;
  h: ListHandlers;
  /** Spaltenbreite ändern (Griff am Kopf ziehen; null = passend zum Inhalt) – ohne: feste Breiten */
  onColumnWidth?: (key: Column["key"], px: number) => void;
  /** Gezeichneter Ausschnitt (große Ordner aus dem Index laden nur diese Seiten) */
  onWindow?: (from: number, to: number) => void;
  /** nach Datum gruppiert: Gruppen in Reihenfolge von `items` (Kopf klappt auf und zu) */
  groups?: ListGroup[];
  onGroupToggle?: (key: string) => void;
  /** Rechtsklick auf den Spaltenkopf: Sortieren und Gruppieren nach (Explorer) */
  onHeadMenu?: (e: ReactMouseEvent) => void;
  /**
   * Schlüssel der Zeile, der beim Auflösen bleibt (sehr große Ordner: am Pfad statt an der ID). Sonst baut React die
   * Zeile neu auf, sobald die Vorschau beim Drücken ihre echte ID bekommt, und Klick, Doppelklick und Ziehen gehen
   * ins Leere (#413). Ohne: die ID.
   */
  rowKey?: (node: FileNode) => string;
}) {
  const [dropId, setDropId] = useState<ID | null>(null);
  const { s, h } = props;
  const keyOf = (node: FileNode) => props.rowKey?.(node) ?? node.id;
  const selecting = props.selected.size > 0;
  const cursorIndex = props.cursor ? props.items.findIndex((n) => n?.id === props.cursor) : -1;
  const win = useRowWindow(props.items.length, props.groups, props.mode, props.compact, cursorIndex);
  const itemRows = win.rows.filter((r) => r.group === undefined);
  const firstItem = itemRows[0]?.from ?? 0;
  const lastItem = itemRows.at(-1)?.to ?? 0;
  const { onWindow } = props;
  useEffect(() => onWindow?.(firstItem, lastItem), [onWindow, firstItem, lastItem]);
  // Gezeichnete Zeilen: Gruppenköpfe und Einträge; noch nicht geladene Index-Einträge sind Lücken → Platzhalterzeile
  // eine flache Liste, damit Zeilen beim Scrollen über ihren Schlüssel erhalten bleiben
  const each = (item: (node: FileNode) => ReactNode) =>
    win.rows.flatMap((r) => {
      if (r.group !== undefined) {
        const g = props.groups![r.group]!;
        return (
          <div key={`@group:${g.key}`} className="app-group-head fx-group" role="row">
            <button type="button" aria-expanded={!g.collapsed} onClick={() => props.onGroupToggle?.(g.key)}>
              {g.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              {g.label}
              <span className="app-count">{g.count}</span>
            </button>
          </div>
        );
      }
      const out: ReactNode[] = [];
      for (let i = r.from; i < r.to; i += 1) out.push(item(props.items[i] ?? hole(i)));
      return out;
    });

  // Zeile, auf der die Maus gedrückt wurde (basics:58, 27.11.: der Index wuchs, die Zeilen rückten zwischen Drücken
  // und Loslassen nach – der Klick landete auf der Liste und hob die Auswahl auf). Wie im Explorer gilt die gedrückte
  // Zeile, solange der Zeiger nicht gezogen wurde.
  const pressed = useRef<Pressed | null>(null);
  /** Klick auf der Liste statt auf einer Zeile, obwohl auf einer Zeile gedrückt wurde: als Klick auf diese Zeile */
  const clickPressed = (e: ReactMouseEvent) => {
    const hit = takePressed(pressed, { x: e.clientX, y: e.clientY, now: performance.now(), onRow: !!(e.target as HTMLElement).closest(".fx-item"), button: e.button });
    // am Schlüssel, nicht an der ID: eine inzwischen aufgelöste Zeile (Vorschau → echte ID) ist dieselbe Zeile
    const node = hit && props.items.find((n) => n && keyOf(n) === hit.id);
    if (hit && !node) appLog("info", "dateien", pressedGoneText(hit)); // i18n-ignore (Protokoll)
    if (!hit || !node) return;
    // Protokoll (Rückmeldung 26.11.: Lücken im Protokoll mitprotokollieren): den Fall erkennt die App selbst, ohne Namen
    appLog("info", "dateien", pressedLogText(hit)); // i18n-ignore (Protokoll)
    // nicht als Klick ins Leere weiterreichen (FilesView hebt dort die Auswahl auf)
    e.stopPropagation();
    h.onClick(e, node);
  };
  // Verschwindet das gedrückte Element vor dem Loslassen (#413: die Vorschau geht auf, die Spalten werden schmaler, die
  // Zelle unter dem Zeiger fällt weg), schickt Chrome gar keinen Klick. Dann gilt das Loslassen als Klick auf die
  // gedrückte Zeile – nur, wenn danach wirklich kein Klick kam: ein Zuhörer am Fenster (vor allen anderen) sieht jeden,
  // auch einen, den ein Bedienelement anhält. Gedrückt auf einem Bedienelement (Häkchen, ⋯, Stern, Feld) wird gar
  // nicht beobachtet: dessen Klick ist nie ein Zeilenklick (ein Häkchen soll keine Mehrfachauswahl ersetzen).
  const latest = useRef({ items: props.items, h, keyOf });
  latest.current = { items: props.items, h, keyOf };
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);
  const watchRelease = (target: EventTarget | null) => {
    release.current?.();
    if (!(target instanceof Element) || target.closest(CONTROLS)) return;
    const p = pressed.current;
    let clicked = false;
    const click = () => void (clicked = true);
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", stop, true);
      if (!p || target.isConnected) return stop();
      setTimeout(() => {
        stop();
        if (clicked || pressed.current !== p) return;
        const hit = takePressed(pressed, { x: ev.clientX, y: ev.clientY, now: performance.now(), onRow: false, button: ev.button });
        const { items, h: hh, keyOf: key } = latest.current;
        const node = hit && items.find((n) => n && key(n) === hit.id);
        if (!hit || !node) return;
        appLog("info", "dateien", pressedReleaseText(hit)); // i18n-ignore (Protokoll)
        hh.onClick(ev as unknown as ReactMouseEvent, node);
      }, 0);
    };
    const stop = () => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", stop, true);
      window.removeEventListener("click", click, true);
      if (release.current === stop) release.current = null;
    };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", stop, true);
    window.addEventListener("click", click, true);
    release.current = stop;
  };
  const rowProps = (node: FileNode) => {
    // Ordner in einem geöffneten Archiv und noch nicht geholte Index-Einträge sind keine Ablageziele
    const isFolder = node.kind === "folder" && !node.trashedAt && !node.id.startsWith("@zip:") && !node.id.startsWith("@ix");
    return {
      "data-id": node.id,
      "data-kind": node.kind,
      role: "row" as const,
      "aria-selected": props.selected.has(node.id),
      // Finger: kein Ziehen (Chrome Android zöge sonst nach langem Druck) – Verschieben läuft über Auswahl und Zielwähler
      // virtuelle Einträge nicht, außer Einträgen eines tragbaren Geräts (ablegen = herauskopieren, FilesView)
      draggable: !props.touch && (!node.id.startsWith("@") || node.id.startsWith("@dev:")) && !node.trashedAt && props.renaming?.id !== node.id,
      className: [
        "fx-item",
        props.selected.has(node.id) && "is-selected",
        props.cursor === node.id && "is-cursor",
        props.cut.has(node.id) && "is-cut",
        node.kind === "folder" && folderDenied(node.rootId, node.id) && "is-denied",
        props.dragging?.has(node.id) && "is-drag-source",
        dropId === node.id && "is-drop",
      ]
        .filter(Boolean)
        .join(" "),
      onClick: (e: ReactMouseEvent) => {
        pressed.current = null;
        h.onClick(e, node);
      },
      onDoubleClick: () => h.onOpen(node),
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.button === 0) {
          pressed.current = { id: keyOf(node), at: performance.now(), x: e.clientX, y: e.clientY };
          watchRelease(e.target);
        }
        h.onPointerDown?.(e, node);
      },
      // langes Drücken wählt hier aus (FilesView) – kein Menü durch installLongPress
      "data-own-longpress": "",
      onContextMenu: (e: ReactMouseEvent) => h.onContext(e, node),
      // Mittelklick auf einen Ordner öffnet ihn in neuem Tab; mousedown verhindert das Rollen/Einfügen unter Linux
      onMouseDown: isFolder && h.onMiddle ? (e: ReactMouseEvent) => e.button === 1 && e.preventDefault() : undefined,
      onAuxClick: isFolder && h.onMiddle
        ? (e: ReactMouseEvent) => {
            if (e.button !== 1) return;
            e.preventDefault();
            h.onMiddle!(node);
          }
        : undefined,
      onDragStart: (e: DragEvent) => h.onDragStart(e, node),
      onDragEnd: () => h.onDragEnd?.(),
      onDragOver: isFolder
        ? (e: DragEvent) => {
            if (!h.canDrop(e)) return;
            e.preventDefault();
            e.stopPropagation();
            // gerade aufgesprungen, Zeiger ruhig: Ziel ist der gezeigte (aufgesprungene) Ordner, nicht diese Zeile (#231)
            if (h.dragOverShown && springHeld(e)) {
              setDropId(null);
              h.dragOverShown(e);
              return;
            }
            h.dragOverFolder(e, node);
            setDropId(node.id);
            // federt auf (Explorer) – nicht der gerade gezogene Ordner selbst
            if (!props.dragging?.has(node.id)) springNative(e, `folder:${node.id}`, e.currentTarget as HTMLElement, () => h.onOpen(node));
          }
        : undefined,
      onDragLeave: isFolder ? (e: DragEvent) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && setDropId((d) => (d === node.id ? null : d)) : undefined,
      onDrop: isFolder
        ? (e: DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setDropId(null);
            if (h.dropShown && springHeld(e)) return h.dropShown(e);
            h.onDropOn(e, node);
          }
        : undefined,
    };
  };

  const name = (node: FileNode) =>
    props.renaming?.id === node.id ? (
      <RenameInput key={props.renaming.attempt} draftKey={`${node.id}:${props.renaming.attempt}`} node={node} onDone={(v) => h.onRename(node, v)} />
    ) : (
      <span className="app-ellipsis fx-name" title={node.name}>
        {node.name}
      </span>
    );

  const badges = (node: FileNode) => (
    <>
      <SyncMark collection="files" id={node.id} />
      <EintragHinweis id={node.id} graph={node.graph} />
      {isFavorite(props.s, node) && <Star size={12} className="fx-badge" fill="currentColor" aria-label={tr("common.pinned")} />}
      {node.kind === "folder" && isIntakeFolder(props.s, node.id) && <Inbox size={12} className="fx-badge" aria-label={tr("intake.folder")} data-tip={tr("intake.folder")} />}
      {node.parentId === null && isOpenDownload(props.s, node) && <span className="fx-badge fx-open-dot" role="img" aria-label={tr("downloads.open")} data-tip={tr("downloads.openTip")} />}
      {node.sourceMailId && (node.kind === "file" && !node.content ? <Mail size={12} className="fx-badge is-pending" aria-label={tr("files.attachmentPending")} data-tip={tr("files.attachmentPending")} /> : <Mail size={12} className="fx-badge" aria-label={tr("files.fromEmail")} />)}
      {node.cloud === "online" && <Cloud size={12} className="fx-badge" aria-label={tr("files.onlineOnly")} data-tip={tr("files.onlineOnly")} />}
      {node.cloud === "pinned" && <Pin size={12} className="fx-badge" aria-label={tr("files.alwaysKeepOnThisDevice")} data-tip={tr("files.alwaysKeepOnThisDevice")} />}
      <NodeTransfer nodeId={node.id} />
    </>
  );

  const more = (node: FileNode) => (
    <button
      type="button"
      className="app-icon-btn is-small fx-more"
      aria-label={tr("common.actions")}
      data-tip={tr("common.actions")}
      onClick={(e) => {
        e.stopPropagation();
        h.onMenuButton(e.currentTarget, node);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <MoreHorizontal size={15} />
    </button>
  );

  const check = (node: FileNode) => (
    <span className={`fx-check${selecting ? " is-visible" : ""}`} onDoubleClick={(e) => e.stopPropagation()}>
      <Checkbox checked={props.selected.has(node.id)} onChange={() => h.onToggle(node)} label={tr("files.select", { name: node.name })} />
    </span>
  );

  if (props.mode === "tiles") {
    return (
      <div ref={win.grid} onClick={clickPressed} className="fx-tiles" role="grid" aria-multiselectable aria-rowcount={props.items.length}>
        <Spacer height={win.before} gap={win.gap} />
        {each((node) => (
          <div key={keyOf(node)} {...rowProps(node)}>
            {check(node)}
            {node.kind === "folder" ? <FolderTile s={s} node={node} /> : <Thumb node={node} />}
            <span className="fx-tile-name">
              <FileIcon node={node} size={14} opensWith={hasLocalFiles(node.rootId)} />
              {name(node)}
              {more(node)}
            </span>
          </div>
        ))}
        <Spacer height={win.after} gap={win.gap} />
      </div>
    );
  }

  if (props.mode === "list") {
    return (
      <div ref={win.grid} onClick={clickPressed} className="fx-listgrid" role="grid" aria-multiselectable aria-rowcount={props.items.length}>
        <Spacer height={win.before} gap={win.gap} />
        {each((node) => (
          <div key={keyOf(node)} {...rowProps(node)}>
            {check(node)}
            <FileIcon node={node} opensWith={hasLocalFiles(node.rootId)} />
            {name(node)}
            {badges(node)}
            {more(node)}
          </div>
        ))}
        <Spacer height={win.after} gap={win.gap} />
      </div>
    );
  }

  const template = props.compact ? undefined : `${props.columns.map((c) => c.width).join(" ")} 36px`;
  return (
    <div ref={win.grid} onClick={clickPressed} className={`fx-details${props.compact ? " is-compact" : ""}`} role="grid" aria-multiselectable aria-rowcount={props.items.length} style={{ ["--fx-cols" as string]: template }}>
      {!props.compact && (
        <div className="fx-head" role="row" onContextMenu={props.onHeadMenu}>
          {props.columns.map((c, i) => (
            <button
              key={c.key}
              type="button"
              role="columnheader"
              className={`fx-th${c.align === "end" ? " is-end" : ""}`}
              disabled={c.key === "by"}
              aria-sort={props.sort.key === c.key ? (props.sort.dir === 1 ? "ascending" : "descending") : undefined}
              onClick={(e) => !resizedJustNow(e) && c.key !== "by" && props.onSort(c.key)}
            >
              <span className="app-ellipsis">{c.label}</span>
              {props.sort.key === c.key && (props.sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
              {props.onColumnWidth && (
                <ColumnGrip
                  onWidth={(px) => props.onColumnWidth!(c.key, px)}
                  measure={(grip) => {
                    const grid = grip.closest(".fx-details");
                    return contentWidth([grid?.querySelector(".fx-head")?.children[i], ...Array.from(grid?.querySelectorAll(".fx-item") ?? [], (row) => row.children[i])]);
                  }}
                />
              )}
            </button>
          ))}
          <span />
        </div>
      )}
      <Spacer height={win.before} />
      {each((node) => (
        <div key={keyOf(node)} {...rowProps(node)}>
          {props.compact ? (
            <span className="fx-cell fx-namecell">
              {check(node)}
              <FileIcon node={node} size={20} opensWith={hasLocalFiles(node.rootId)} />
              <span className="fx-stack">
                {name(node)}
                <span className="app-muted app-ellipsis fx-sub">{subline(s, node, props.columns)}</span>
              </span>
              {badges(node)}
              {more(node)}
            </span>
          ) : (
            props.columns.map((c) => (
              <span key={c.key} className={`fx-cell${c.key === "name" ? " fx-namecell" : ""}${c.align === "end" ? " is-end" : ""}`} role="gridcell">
                {c.key === "name" ? (
                  <>
                    {check(node)}
                    <FileIcon node={node} opensWith={hasLocalFiles(node.rootId)} />
                    {name(node)}
                    {badges(node)}
                  </>
                ) : (
                  cell(s, node, c.key)
                )}
              </span>
            )).concat(<span key="more" className="fx-cell fx-morecell">{more(node)}</span>)
          )}
        </div>
      ))}
      <Spacer height={win.after} />
    </div>
  );
}

function cell(s: State, node: FileNode, key: Column["key"]) {
  switch (key) {
    case "modified":
      return <span className="app-secondary app-ellipsis">{fmtDate(node.modifiedAt)}</span>;
    case "by": {
      const p = person(s, node.modifiedBy);
      return p ? (
        <>
          <Avatar person={p} size={18} title={false} />
          <span className="app-secondary app-ellipsis">{p.name}</span>
        </>
      ) : null;
    }
    case "type":
      return <span className="app-secondary app-ellipsis">{node.kind === "folder" && folderDenied(node.rootId, node.id) ? tr("files.noAccess") : typeLabel(node)}</span>;
    case "size":
      return <span className="app-secondary app-num">{sizeText(s, node)}</span>;
    case "location":
      return <span className="app-secondary app-ellipsis">{displayPath(s, nodeById(s, node.parentId) ?? null, node.rootId)}</span>;
    case "trashed":
      return <span className="app-secondary app-ellipsis">{fmtDate(node.trashedAt)}</span>;
    default:
      return null;
  }
}

/** Bedienelemente in einer Zeile: ihr Klick gehört ihnen, nicht der Zeile */
const CONTROLS = "button, input, textarea, select, a, label, [role=checkbox], [role=button], [contenteditable='true']";

const hole = (i: number): FileNode => ({ id: `@ix-wait:${i}`, rootId: "", parentId: null, name: "…", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "" });

function sizeText(s: State, node: FileNode) {
  // Index-Eintrag (großer Ordner): Anzahl steht im Eintrag
  if (node.id.startsWith("@ix")) return node.kind === "folder" ? tr("files.items2", { count: node.size ?? 0 }) : node.modifiedAt ? fmtSize(node.size ?? 0) : "";
  // Ordner im geöffneten Archiv: Größe des Inhalts (wie die Spalte im Explorer)
  if (node.kind === "file" || node.id.startsWith("@zip:")) return fmtSize(node.size ?? 0);
  const n = childrenOf(s, node.rootId, node.id.startsWith("@") ? null : node.id).length;
  // lokaler Ordner, noch nie eingelesen: Inhalt unbekannt – keine falsche „0 Elemente“ (wie der Explorer: leer)
  if (!n && !node.id.startsWith("@") && hasLocalFiles(node.rootId) && !isLocalListed(node.rootId, node.id)) return "";
  return tr("files.items2", { count: n });
}

function subline(s: State, node: FileNode, columns: Column[]) {
  const parts = [fmtDate(node.trashedAt ?? node.modifiedAt), sizeText(s, node)];
  if (columns.some((c) => c.key === "location")) parts.unshift(displayPath(s, nodeById(s, node.parentId) ?? null, node.rootId));
  return parts.join(" · ");
}

function FolderTile({ s, node }: { s: State; node: FileNode }) {
  const kids = node.id.startsWith("@zip:") ? [] : childrenOf(s, node.rootId, node.id.startsWith("@") ? null : node.id);
  const thumbs = kids.filter((k) => k.kind === "file" && k.content?.type === "generated").slice(0, 3);
  return (
    <span className="fx-thumb is-folder">
      <FileIcon node={node} size={56} />
      {thumbs.length > 0 && (
        <span className="fx-folder-peek">
          {thumbs.map((t) => (
            <Thumb key={t.id} node={t} />
          ))}
        </span>
      )}
    </span>
  );
}

function RenameInput({ node, draftKey, onDone }: { node: FileNode; draftKey: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  // Entwurf außerhalb des Feldes (renameDraft.ts): wird die Zeile neu gezeichnet (Vorschau öffnet, Liste wird schmal),
  // bleiben Text und Markierung – sonst bestätigte Enter den alten Namen
  const [draft] = useState(() => openDraft(draftKey, node.name, 0, (node.kind === "folder" ? node.name : splitName(node.name)[0]).length));
  const [value, setValue] = useState(draft.value);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(draft.start, draft.end);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const keep = (el: HTMLInputElement) => updateDraft(draftKey, el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    const d = closeDraft(draftKey);
    // i18n-ignore (Protokoll): nur Anzahlen – zeigt, wenn das Feld während der Eingabe neu entstand
    if (d && d.mounts > 1) appLog("info", "files", `Umbenennen: Feld ${d.mounts - 1}× neu aufgebaut, Eingabe übernommen (${v === null ? "abgebrochen" : "bestätigt"})`);
    onDone(v);
  };
  return (
    <input
      ref={ref}
      className="app-input fx-rename"
      value={value}
      aria-label={tr("files.newName")}
      spellCheck={false}
      onChange={(e) => {
        setValue(e.target.value);
        keep(e.target);
      }}
      onSelect={(e) => keep(e.currentTarget)}
      onKeyDown={(e) => {
        e.stopPropagation();
        // preventDefault: kein keypress danach – sonst löst derselbe Tastendruck den Knopf einer Rückfrage aus, die das
        // Umbenennen öffnet („Endung ändern?“ bekommt den Fokus auf „Nein“)
        if (e.key === "Enter") {
          e.preventDefault();
          finish(value);
        }
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onDragStart={(e) => e.preventDefault()}
    />
  );
}

/** Laufende Übertragung an der Datei bzw. am Ordner (Kopieren, Verschieben, Hineinziehen, OneDrive lädt): kleiner Balken
 * mit Prozent des Elements, Tipp mit dem ganzen Stand (Aktivitäten oben) */
function NodeTransfer({ nodeId }: { nodeId: string }) {
  const x = useNodeTransfer(nodeId);
  if (!x) return null;
  const f = nodeFraction(x, nodeId);
  return (
    <span className="fx-transfer" data-tip={statusText(x)}>
      <TransferBar value={f} />
      {f !== null && <span>{Math.floor(f * 100)} %</span>}
    </span>
  );
}
