// Sehr große Ordner (Desktop): dieselbe Liste wie sonst (`FileList`, mit Zeilenfenster), die Einträge kommen aber
// seitenweise und sortiert aus dem Datei-Index. Erst eine angefasste Zeile wird als Knoten in den Zustand geholt –
// danach gehen Auswahl, Vorschau, Menü, Umbenennen und Ziehen wie in jedem anderen Ordner.
//
// #413 (basics:58, 24.12.): Das Drücken holt die Vorschau-Zeile in den Zustand, sie bekommt ihre echte ID. Hing der
// Zeilenschlüssel an der ID, baute React die Zeile zwischen Drücken und Loslassen neu auf, der Klick ging an die Liste
// und hob die Auswahl auf (von Hand mit ~100 ms Druck fast immer). Jetzt hängt der Schlüssel am Pfad. Dazu:
//   - Klick oder Häkchen auf eine noch ladende Zeile („…“) wird nachgeholt, sobald sie da ist – verfällt bei anderem
//     Klick, anderer Liste (Ordner, Sortierung), Index-Änderung, geänderter Auswahl oder wenn die Zeile aus dem Bild ist.
//     Öffnen, Menü und Ziehen auf einer ladenden Zeile tun bewusst nichts (unbekannte Datei).
//   - Umschalt-Bereich: Anker und Klick werden am Pfad im Index gesucht, nicht an der Zeilennummer. Der Anker aus dem
//     Index ersetzt den der Ansicht nur, wenn er von diesem Klick selbst stammt (gleiche Zeile, nur neue ID) oder der
//     Anker der Ansicht seit dem Klick auf die ladende Zeile unverändert ist. Hat ihn die Ansicht anders gesetzt
//     (Häkchen, Pfeiltasten, Rahmen, Sprung), gilt ihrer – mit der Zeile, auf der er zuletzt zu sehen war. Sonst und
//     wenn sich der Index verschoben hat, gilt nur die angeklickte Zeile: lieber zu wenig als eine falsche Auswahl.

import { useEffect, useMemo, useRef, useState, type ComponentProps, type MutableRefObject, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { FileNode, ID } from "../../domain/types";
import { childrenOf, mimeFor, nodeById } from "../../domain/files";
import { getState } from "../../store/store";
import { nodesFor, onIndexChange, useIndexPages } from "../../platform/fileindex";
import { appLog } from "../../platform/applog";
import type { IndexItem, IndexSort } from "../../platform/types";
import { FileList, type ListGroup } from "./FileList";
import { DATE_GROUPS, dateBounds, type DateGroup } from "../../domain/files-groups";
import { dayKey } from "../../domain/dates";
import { modsOf } from "../../ui/selection";

const PREVIEW = "@ix:";
const WAIT = "@ix-wait:";
/** Zeilenschlüssel am Pfad: derselbe für Vorschau und aufgelösten Knoten (#413) */
const entryKey = (it: Pick<IndexItem, "rootId" | "rel">) => `${PREVIEW}${it.rootId}:${it.rel}`;

/** Zeile einer Liste: Nummer und Pfad (null: lud noch) */
interface Spot {
  at: number;
  rel: string | null;
  list: string;
}

/** Anker eines Klicks hier: `view` der Anker der Ansicht beim Klick, `id` der Knoten, sobald der Klick angekommen ist */
type Own = Spot & { view: ID | null; id?: ID };

/** Klick bzw. Häkchen auf eine noch ladende Zeile, nachzuholen */
interface Later {
  at: number;
  list: string;
  /** Auswahl beim Klick: hat sie sich seither geändert, verfällt der Klick */
  selected: ReadonlySet<ID>;
  /** Klick (mit seinen Tasten); ohne: Häkchen */
  e?: ReactMouseEvent;
}

/** Index-Eintrag als vorläufiger Knoten (Ordner: Anzahl Einträge in `size`) */
function preview(it: IndexItem): FileNode {
  const at = new Date(it.mtimeMs || 0).toISOString();
  return { id: entryKey(it), rootId: it.rootId, parentId: null, name: it.name, kind: it.kind, mime: it.kind === "file" ? mimeFor(it.name) : undefined, size: it.kind === "folder" ? it.count ?? 0 : it.size, cloud: it.cloud, createdAt: at, modifiedAt: at, modifiedBy: "" };
}
const waiting = (i: number): FileNode => ({ id: `${WAIT}${i}`, rootId: "", parentId: null, name: "…", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "" });

type ListProps = ComponentProps<typeof FileList>;

/**
 * `mixed`: Ordner zwischen den Dateien; `dateGroups`: nach Datum gruppiert – der Index ordnet Gruppe für Gruppe mit den
 * Grenzen von heute (domain/files-groups `dateBounds`) und liefert die Anzahl je Gruppe, daraus die Köpfe.
 */
export function IndexList({
  mixed,
  dateGroups,
  anchor: viewAnchor = null,
  keyNav,
  ...props
}: Omit<ListProps, "items" | "onWindow" | "groups"> & {
  rootId: ID;
  rel: string;
  mixed?: boolean;
  dateGroups?: (parts: { key: DateGroup; count: number }[]) => ListGroup[];
  /** Anker der Ansicht (FilesView): setzt sie ihn ohne Klick in dieser Liste, gilt ihrer */
  anchor?: ID | null;
  /** gezeigter Ordner: Einträge, die schon als Knoten im Zustand stehen, zeigen sich als solche */
  folderId?: ID | null;
  /** Pfeiltasten der Ansicht (FilesView): in Index-Reihenfolge hier; true = übernommen (#414) */
  keyNav?: MutableRefObject<((e: KeyboardEvent) => boolean) | null>;
}) {
  const [range, setRange] = useState<[number, number]>([0, 200]);
  const sort: IndexSort = props.sort.key === "modified" || props.sort.key === "size" || props.sort.key === "type" ? props.sort.key : "name";
  // Grenzen je Tag neu (um Mitternacht rutscht alles eine Gruppe weiter)
  const day = dayKey(new Date());
  const bounds = useMemo(() => (dateGroups ? dateBounds(new Date()) : undefined), [!!dateGroups, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const { total, item, range: rangeOf, groups: counts } = useIndexPages(props.rootId, props.rel, sort, props.sort.dir === -1, range, { mixed, groups: bounds });
  const groups = dateGroups && counts ? dateGroups(DATE_GROUPS.map((key, i) => ({ key, count: counts[i] ?? 0 }))) : undefined;
  /** Liste (Ordner, Sortierung, Ordnung): Anker und nachzuholende Klicks gelten nur in ihr */
  const listKey = `${props.rootId}|${props.rel}|${sort}|${props.sort.dir}|${mixed ? 1 : 0}|${bounds?.join(",") ?? ""}`;
  /**
   * Anker, den der letzte Klick in dieser Liste gesetzt hat: Zeilennummer und Pfad (null: Zeile lud noch), `view` der
   * Anker der Ansicht beim Klick, `id` die Knoten-ID, sobald der Klick bei der Ansicht angekommen ist
   */
  const anchor = useRef<Own | null>(null);
  /** Zeile, auf der der Anker der Ansicht zuletzt zu sehen war (Häkchen, Pfeiltasten, Rahmen …) */
  const seen = useRef<Spot & { id: ID } | null>(null);
  /** zählt Index-Änderungen: eine laufende Bereichsabfrage mit einer Zeile nur nach Nummer verfällt */
  const version = useRef(0);
  /** Klick auf eine noch ladende Zeile */
  const later = useRef<Later | null>(null);
  /** zählt je Klick: die späte Antwort eines früheren Klicks wählt nichts mehr aus */
  const clicks = useRef(0);
  /** Zeile (rel) → Knoten-ID, sobald angefasst */
  const [ids, setIds] = useState(new Map<string, ID>());
  const pending = useMemo(() => new Map<string, Promise<FileNode | undefined>>(), []);

  // Schon im Zustand (Strg A, Suche, Abgleich – nicht über diese Liste angelegt): als Knoten zeigen, sonst sähe eine
  // Auswahl dieser Zeilen nicht ausgewählt aus (#413: nach Strg A schien fast nichts gewählt, gelöscht hätte es alle).
  // Gleich wie platform/filesync `materialize`: gleicher Ordner, gleicher Name ohne Groß/Klein.
  const known = useMemo(() => {
    const m = new Map<string, FileNode>();
    if (props.folderId !== undefined) for (const n of childrenOf(props.s, props.rootId, props.folderId)) m.set(n.name.toLowerCase(), n);
    return m;
  }, [props.s.files, props.rootId, props.folderId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nur der sichtbare Ausschnitt bekommt Knoten; der Rest bleibt leer (FileList zeichnet ihn nicht)
  const items: FileNode[] = new Array(total);
  /** Knoten-ID → Zeilenschlüssel */
  const keys = new Map<ID, string>();
  const [from, to] = range;
  for (let i = Math.max(0, from - 50); i < Math.min(total, to + 50); i += 1) {
    const it = item(i);
    const id = it ? ids.get(it.rel) : undefined;
    const node = (id && nodeById(props.s, id)) || (it && known.get(it.name.toLowerCase())) || (it ? preview(it) : waiting(i));
    items[i] = node;
    if (it) keys.set(node.id, entryKey(it));
  }

  const relOf = (node: FileNode) => node.id.slice(PREVIEW.length + node.rootId.length + 1);
  const asIndexItem = (node: FileNode) => ({ rootId: node.rootId, rel: relOf(node), name: node.name, kind: node.kind, size: node.kind === "file" ? node.size ?? 0 : 0, mtimeMs: Date.parse(node.modifiedAt) || 0, cloud: node.cloud });
  const resolve = (node: FileNode): Promise<FileNode | undefined> => {
    if (!node.id.startsWith(PREVIEW)) return Promise.resolve(node);
    const rel = relOf(node);
    let p = pending.get(rel);
    if (!p) {
      p = nodesFor([asIndexItem(node)]).then(([id]) => {
        if (!id) return undefined;
        setIds((m) => new Map(m).set(rel, id));
        return getState().files.find((f) => f.id === id);
      });
      pending.set(rel, p);
      void p.finally(() => pending.delete(rel));
    }
    return p;
  };
  // Öffnen, Menü, Ziehen: auf einer ladenden Zeile bewusst nichts (unbekannte Datei)
  const real = <E,>(fn: (e: E, n: FileNode) => void) => (e: E, node: FileNode) => {
    if (node.id.startsWith(WAIT)) return;
    if (!node.id.startsWith(PREVIEW)) return fn(e, node);
    void resolve(node).then((n) => n && fn(e, n));
  };
  const h = props.h;

  /** Ladende Zeile: Klick bzw. Häkchen merken (kein Springen – verfällt, wenn die Zeile aus dem Bild ist) */
  const wait = (at: number, e?: ReactMouseEvent) => {
    later.current = { at, list: listKey, selected: props.selected, e };
  };

  const onClick = (e: ReactMouseEvent, n: FileNode) => {
    const seq = ++clicks.current;
    later.current = null;
    const at = items.indexOf(n);
    if (at < 0) {
      appLog("warn", "dateien", "Index-Klick verworfen: Zeile nicht mehr in der Liste"); // i18n-ignore (Protokoll)
      return;
    }
    const rel = item(at)?.rel ?? null;
    const mods = modsOf(e);
    if (!mods.range) {
      const own: Own = { at, rel, list: listKey, view: viewAnchor };
      anchor.current = own;
      if (n.id.startsWith(WAIT)) return wait(at, e);
      const send = (x: FileNode) => {
        if (anchor.current === own) own.id = x.id;
        h.onClick(e, x);
      };
      if (!n.id.startsWith(PREVIEW)) return send(n);
      void resolve(n).then((x) => {
        if (!x) appLog("warn", "dateien", "Index-Klick verworfen: Eintrag nicht verfügbar"); // i18n-ignore (Protokoll)
        else if (clicks.current !== seq) appLog("info", "dateien", "Index-Klick verworfen: neuerer Klick"); // i18n-ignore (Protokoll)
        else send(x);
      });
      return;
    }
    // Umschalt-Bereich: von welchem Anker? Der dieses Klicks gilt nur, solange die Ansicht keinen anderen gesetzt hat
    const own = anchor.current?.list === listKey ? anchor.current : null;
    const ownValid = !!own && (own.id !== undefined ? viewAnchor === own.id : viewAnchor === own.view);
    const other = !ownValid && viewAnchor && seen.current?.list === listKey && seen.current.id === viewAnchor ? seen.current : null;
    const a: Spot | null = ownValid ? own : other;
    // ohne bekannten Anker: nur die angeklickte Zeile (wie ein Umschalt-Klick ohne Anker im Explorer)
    const single = async (why: string) => {
      // Protokoll (Rückmeldung 26.11.: Lücken im Protokoll mitprotokollieren), ohne Namen
      appLog("info", "dateien", `Umschalt-Bereich: ${why}, nur die angeklickte Zeile gewählt`); // i18n-ignore (Protokoll)
      const own2: Own = { at, rel, list: listKey, view: viewAnchor };
      anchor.current = own2;
      const x = n.id.startsWith(WAIT) ? undefined : n.id.startsWith(PREVIEW) ? await resolve(n) : n;
      if (!x || clicks.current !== seq) return;
      if (anchor.current === own2) own2.id = x.id;
      h.onClick(e, x, [x.id], x.id);
    };
    if (!a) return void single(viewAnchor ? "Anker nicht in der Liste" : "kein Anker"); // i18n-ignore (Protokoll)
    // alle Zeilen zwischen Anker und Klick aus dem Index holen und als Knoten anlegen
    const lo = Math.min(at, a.at);
    const hi = Math.max(at, a.at);
    const v = version.current;
    const byNumber = a.rel === null || rel === null;
    void rangeOf(lo, hi).then(async (list) => {
      if (clicks.current !== seq) return;
      const got = await nodesFor(list);
      setIds((m) => {
        const next = new Map(m);
        list.forEach((it, i) => got[i] && next.set(it.rel, got[i]!));
        return next;
      });
      if (clicks.current !== seq) return;
      // Index hat sich während der Abfrage geändert und eine der beiden Zeilen ist nur nach Nummer bekannt: dort steht
      // womöglich eine andere Datei
      if (byNumber && version.current !== v) {
        appLog("info", "dateien", "Umschalt-Bereich verworfen: Index geändert, Zeile nur nach Nummer bekannt"); // i18n-ignore (Protokoll)
        return;
      }
      // Zeile am Pfad suchen, nicht an der Nummer: hat sich der Index seit dem Klick verschoben (Einträge dazu oder
      // weg), steht dort eine andere Datei. Nur eine Zeile, die noch lud (kein Pfad), zählt nach ihrer Nummer.
      const idOf = (r: string | null, i: number) => (r === null ? got[i - lo] : got[list.findIndex((it) => it.rel === r)]);
      const clicked = idOf(rel, at);
      const from = idOf(a.rel, a.at);
      const node = clicked ? getState().files.find((f) => f.id === clicked) : undefined;
      if (!node || !from) return void single(node ? "Anker nicht mehr im Bereich" : "angeklickte Zeile nicht mehr im Bereich"); // i18n-ignore (Protokoll)
      // eigener Anker mit seiner ID aus dem Index (die gemerkte kann inzwischen eine andere sein)
      if (a === own) own.id = from;
      h.onClick(e, node, got.filter((x): x is ID => !!x), from);
    });
  };

  /**
   * Pfeile in Index-Reihenfolge (#414): ↑/↓ (Kacheln ←/→) eine Zeile von der Fokuszeile aus, Umschalt erweitert wie
   * ein Umschalt-Klick. Steht die Fokuszeile nicht mehr im gezeichneten Ausschnitt, beginnt es bei dessen erster Zeile –
   * gewählt wird nur, was gleich zu sehen ist (die Liste scrollt zur Fokuszeile). Pos1/Ende, Strg+Pfeil und Tippen zum
   * Namen tun hier nichts (FilesView): lieber keine Wirkung als eine Datei außerhalb des Bilds.
   */
  const onKey = (e: KeyboardEvent): boolean => {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    const tiles = props.mode === "tiles";
    const delta = tiles ? (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!delta || !total) return false;
    const lo = Math.max(0, from - 50);
    const hi = Math.min(total, to + 50);
    let cur = -1;
    if (props.cursor) for (let i = lo; i < hi; i += 1) if (items[i]?.id === props.cursor) cur = i;
    const target = cur < 0 ? Math.min(total - 1, Math.max(0, from)) : Math.max(0, Math.min(total - 1, cur + delta));
    const n = items[target];
    // noch nicht geladen: nichts (der nächste Druck trifft die Zeile, sobald sie da ist)
    if (!n || n.id.startsWith(WAIT)) return true;
    if (target === cur) return true;
    onClick({ shiftKey: e.shiftKey, ctrlKey: false, metaKey: false, altKey: false, button: 0, detail: 0, target: document.body, stopPropagation() {}, preventDefault() {} } as unknown as ReactMouseEvent, n);
    return true;
  };
  if (keyNav) keyNav.current = onKey;

  const onToggle = (n: FileNode) => {
    ++clicks.current;
    later.current = null;
    const at = items.indexOf(n);
    if (n.id.startsWith(WAIT)) return at < 0 ? undefined : wait(at);
    real<null>((_, x) => h.onToggle(x))(null, n);
  };

  // Nachholen, sobald die ladende Zeile da ist
  useEffect(() => {
    const w = later.current;
    if (!w) return;
    if (w.list !== listKey || w.selected !== props.selected || w.at < from || w.at > to) {
      later.current = null;
      appLog("info", "dateien", "Klick auf eine ladende Zeile verfallen (andere Liste, Auswahl oder Zeile nicht mehr im Bild)"); // i18n-ignore (Protokoll)
      return;
    }
    const n = items[w.at];
    if (!n || n.id.startsWith(WAIT)) return;
    later.current = null;
    appLog("info", "dateien", "Klick auf eine ladende Zeile nachgeholt"); // i18n-ignore (Protokoll)
    // die Handler dieses Zeichnens (die vom Klick kennen die Zeile noch nicht)
    if (w.e) onClick(w.e, n);
    else onToggle(n);
  });
  // Index geändert: Zeilennummern können sich verschoben haben – Nachzuholendes, ein Anker ohne Pfad und eine laufende
  // Bereichsabfrage mit einer Zeile nur nach Nummer verfallen
  useEffect(
    () =>
      onIndexChange((r) => {
        if (r !== props.rootId) return;
        version.current += 1;
        later.current = null;
        if (anchor.current?.rel === null) anchor.current = null;
      }),
    [props.rootId],
  );
  // Anker der Ansicht: auf welcher Zeile ist er zu sehen? (für einen Umschalt-Klick, der nicht von hier aus begann)
  useEffect(() => {
    if (!viewAnchor || (seen.current?.id === viewAnchor && seen.current.list === listKey)) return;
    for (let i = Math.max(0, from - 50); i < Math.min(total, to + 50); i += 1) {
      if (items[i]?.id !== viewAnchor) continue;
      seen.current = { at: i, rel: item(i)?.rel ?? null, list: listKey, id: viewAnchor };
      return;
    }
  });

  return (
    <FileList
      {...props}
      items={items}
      groups={groups}
      rowKey={(n) => keys.get(n.id) ?? n.id}
      onWindow={(a, b) => setRange((r) => (r[0] === a && r[1] === b ? r : [a, b]))}
      h={{
        ...h,
        onClick,
        onOpen: (n) => real<null>((_, x) => h.onOpen(x))(null, n),
        // Browsermenü sofort unterdrücken, das eigene Menü kommt nach dem Auflösen
        onContext: (e, n) => {
          e.preventDefault();
          e.stopPropagation();
          real<ReactMouseEvent>(h.onContext)(e, n);
        },
        onMenuButton: real<HTMLElement>(h.onMenuButton),
        onToggle,
        // Vor dem Ziehen schon auflösen: bis der Zeiger sich bewegt, ist die Zeile ein echter (ziehbarer) Knoten
        // Maus und Stift: FilesView merkt sich die Zeigerart (Finger: langes Drücken bräuchte den echten Knoten)
        onPointerDown: (e: ReactPointerEvent, n: FileNode) => {
          if (!n.id.startsWith(PREVIEW)) return h.onPointerDown?.(e, n);
          void resolve(n);
          if (e.pointerType !== "touch") h.onPointerDown?.(e, n);
        },
        onDropOn: (e: DragEvent, n: FileNode) => (n.id.startsWith("@ix") ? undefined : h.onDropOn(e, n)),
      }}
    />
  );
}
