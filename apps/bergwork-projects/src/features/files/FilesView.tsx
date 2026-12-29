// Dateien – Explorer-Ersatz: Navigationsbereich, Adresszeile, Befehlsleiste, Inhalt (Details/Liste/Kacheln),
// Vorschau rechts nur bei Auswahl, Vollansicht, Papierkorb, Zwischenablage, Hochladen und Herunterladen.

import { meldeFehler } from "../../platform/hinweis-melden";
import { nachladen } from "../../ui/nachladen";
import { automationEntry } from "../automations/menu-entry";
import { detectedFrom, folderName, isDerivedFromMain, onFallback, suggestCompanyFolder } from "../../domain/company-storage";
import { connectCompanyFolder } from "../../platform/ablagen-local";
import { revertCompanyStorage } from "../../domain/ablagen";
import { inSearch, setInSearch } from "../../domain/search-scope";
import { rootLocalPath, storageLocalPath } from "../../platform/localfs";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  ArrowDown, ArrowDownUp, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, ClipboardPaste, Cloud, Copy, Download, Eye, FilePlus2, FileSpreadsheet, FileText,
  FolderInput, FolderOpen, FolderPlus, FolderTree, HardDrive, Info, LayoutGrid, Link2, List, Mail, MoreHorizontal, PanelRight, Pencil, Plus, RotateCcw, Rows3,
  Scissors, Search, Settings2, Sheet, Share2, Star, Trash2, Upload, X, History, Send, CircleCheck, CloudOff, FileArchive, PackageOpen,
  SquareArrowOutUpRight, FolderSearch, Inbox, Monitor, Pin, Usb, Group, Smartphone, RefreshCw,
} from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import { holdLargeTitle } from "../../shell/LargeTitle";
import { deniedStamp, folderDenied, onDeniedChange, ensureListed, hasLocalFiles, isLocalListed, listForTransfer, listForUpload, materialize, localPathOf as nodeLocalPath, openLocal, opensLocally, pickFolder, rescanFolder, revealLocal, settled, stopWatchingShown, targetDirPath, ordnerOnlineZuerst } from "../../platform/filesync";
import { ejectDrive, useDrives } from "../../platform/drives";
import { useDeviceDir, useDevices } from "../../platform/devices";
import type { DeviceEntry } from "../../platform/types";
import { deviceCopyText, deviceDirText } from "./deviceError";
import { browseOnly, driveHere, isDriveRoot, pinDriveFolder, setDrivePinned, setDriveSearch, thisPcRoots } from "../../domain/drives";
import { DriveIcon, ThisPcView, absentTitle } from "./driveUi";
import { addUriList, allowed, copyFilesOut, nativeDragOut, onForeignCopy, startDragOut } from "./dragOut";
import { keyBelongsToText } from "./textSelection";
import { appLog } from "../../platform/applog";
import { folderKey, folderOfKey, MAX_KEYS, stableKeys } from "./treeKeys";

/** Ab so vielen verworfenen gemerkten Ordnern eine Protokollzeile (#252) */
const TREE_DROP_LOG = 5;
import "../../i18n/laufwerke";
import { announceDownload, offlineEntries, openIcon, openWithEntry, printEntry } from "./openWith";
import { joinPaths, pathToCopy, rootPathToCopy } from "./copyPath";
import { allNodesIn, fileIndex, useFulltext, useIndexSearch, useShownFolder, useShownFolders } from "../../platform/fileindex";
import { isNative, platform } from "../../platform";
import { openOnDesktop } from "./open-desktop";
import { APP_NAMES, fileWebUrl, officeAppOf, officeDesktopUrl, officeWebUrl, rootWebUrl } from "../../domain/m365";
import { currentDevice, isMobileDevice, linkProjectFolder, localPathOf, oneDriveSyncUrl, syncState } from "../../domain/workspace";
import { requestCompose } from "../mail/outbox";
import { nodesToAttachments } from "../mail/attachments";
import { AppMark, openAppLink, openInEntry } from "../m365/OpenIn";
import type { ViewProps } from "../registry";
import type { FileContent, FileNode, FileRoot, ID, Scope } from "../../domain/types";
import { isTextLike, mimeFor, mountedRoot,
  COMPANY_ROOT, ancestorsOf, bleibtDaneben, canTransfer, childrenOf, createFile, createFolder, displayPath, duplicateNodes, emptyTrash, extOf, findConflicts, folderStats,
  nodeById, personalRootId, projectRootId, projectRoots, purgeNodes, recentFiles, renameMany, renameNode, resolvePath, restoreNodes, rootById, rootLabel, rootsFor, searchFiles,
  setRootLocation, connectLocalRoot, sortNodes, trashNodes, trashOf, validateName, type Resolution, type SortKey, type Target,
} from "../../domain/files";
import { extractFolderName, singleTopFolder, zipBuild, zipChildren, zipExtract, zipStats } from "../../domain/files-zip";
import { deleteBlobs } from "../../domain/blobs";
import { storedBytes } from "../../domain/stored-content";
import { allowDelete, deleteWithoutAsking } from "../../domain/delete-guard";
import { applyExternal, getMode, getState, mutate, useAppState, undoThis } from "../../store/store";
import { pruneSearchNodes, searchCandidates, shownFolderKey } from "../../domain/files-search";
import { matcher } from "../../domain/fold";
import { noteFileOpen } from "../../store/recent";
import { openProjectPick } from "../../store/projectPick";

/** Ordner, die diese Sitzung gezeigt wurden (der Abgleich spiegelt sie, ihr Inhalt bleibt im Zustand) */
const SHOWN = new Set<string>();
import { navigate, selectItem, usePane, usePaneGate, usePaneNav, THIS_PC_ITEM, canOpenTabs, openInTab, usePaneSlack } from "../../store/nav";
import { goTo } from "../locate/looks";
import { confirmAction, toast } from "../../store/ui";
import { Lesestand, Btn, Empty, fmtSize, IconBtn, ProjectIcon, Segments, useMobile } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { HinweisZeile } from "../../ui/Hinweis";
import { useHinweise } from "../../platform/hinweise";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { FileList, type Column, type ListGroup, type ViewMode } from "./FileList";
import { pickColumns } from "./columns";
import { IndexList } from "./IndexList";
import { Tree, sameLoc, type Loc, type Via } from "./Tree";
import { mountsVersion, onMountsChange } from "../../platform/filesync-places";
import { nurKopieren } from "../../platform/ablage-wechsel";
import { mergeRefs, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { deviceBackend, readView, useViewPref, useViewSurface, writeView } from "../../ui/ansicht";
import { dateColumnWidth, fmtDate } from "./format";
import { FullView, PreviewPane } from "./Preview";
import { DeviceFiles, type DeviceRef } from "./deviceView";
import { ConflictDialog, LocationChooser, LocationDialog, MoveDialog, PropertiesDialog, ShareDialog, VersionsDialog } from "./dialogs";
import { getClipboard, setClipboard, useClipboard } from "./clipboard";
import { fileLink, publishClip, viewLink } from "../../ui/clipboard";
import { postDrop } from "./incoming";
import { finishImport, fromDataTransfer, fromFileList, importPrepared, prepare, prepareSome, somethingToCreate, startImportFor, unreadableNames, uploadClashes, uploadKey, type Incoming, type Prepared } from "./upload";
import { downloadNodes, saveBlob } from "./download";
import { compressNodes, isZip, parseZipNodeId, readZip, useZip, ZipActionsContext, zipFileBlob, zipNodes, zipPrepared, type ZipActions } from "./zip";
import { FILES_MIME } from "../mail/drag";
import { beginNative, draggedFileIds, dragFromOtherPane, dragFromOtherWindow, dragHint, endNative, isForeignDrag, useDragSource, useDropZone } from "../../ui/dnd";
import { dropMode } from "../../domain/drop-mode";
import { folderDrop, projectInbox } from "../dnd/targets";
import { PRESETS, addExtraRoot, extraRoots, moveExtraRoot, removeExtraRoot, type FolderPreset } from "../../domain/files-roots";
import "./files.css";
import { takeOpenHit, useOpenHitSignal } from "./contents/jump";
import { sendToMenu } from "../dnd/targets";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { FolderKanban, FolderSymlink, PanelRightOpen, Unlink } from "../../ui/icons";
import { openDialog } from "../../store/ui";
import { canManageCompany, hasRight } from "../../domain/onboarding";
import { folderProjectProblem, linkedRoots, moveLinked, unlinkFolder } from "../../domain/folder-projects";
import { companyPathOf, setDocTemplatesFolder } from "../../domain/doc-templates";
import { linkFolderInteractive } from "./LinkFolderDialog";
import { canMarkIntake, isIntakeFolder, setIntakeFolder } from "../../domain/intake";
import { Inbox as InboxIcon } from "../../ui/icons";
import { downloadsCountMode, downloadsRoot, isDownloadDone } from "../../domain/downloads";
import { groupByDate, type DateGroup, type FileGrouping } from "../../domain/files-groups";
import { inDownloadsTop, setDownloadsDone, transferSorting } from "../../domain/downloads-edit";
import { projectDropTarget } from "../../domain/files-drop";
import { projectTitle } from "../../domain/selectors";
import "../../i18n/downloads";
import "../../i18n/suche";
import { useContentSearch } from "./contents/useContents";
import { explicitQuery, useCoordSearch } from "./contents/coords";
import { CoordSection } from "./contents/CoordSection";
import type { ContentHit, ContentScope } from "./contents/engine";

// Inhaltssuche: Abschnitt und Fundstellen-Leiste erst laden, wenn sie gebraucht werden
const ContentsSection = nachladen("inhalte-treffer", () => import("./contents/ContentsSection").then((m) => ({ default: m.ContentsSection })));
const FindBar = nachladen("im-text-suchen", () => import("./contents/FindBar").then((m) => ({ default: m.FindBar })));
/** So viele Namen stehen über dem Abschnitt „In Inhalten“, bis man alle aufklappt */
const NAMES_WITH_CONTENTS = 8;
import { pushLayer, useBackLayer } from "@bergwork/schliff/touch/backStack";
import { LONG_PRESS_MS } from "@bergwork/schliff/touch/longPress";
import { SelectionMode } from "@bergwork/schliff/touch/SelectionMode";
import { FilesBar, FilesFab, FolderPicker, MobileFullView, NewSheet } from "./MobileFiles";
import "../../i18n/mobil3";
import "../../i18n/mobil";
import { clickSelect, hasMods, keySelect, modsOf, type Selection } from "../../ui/selection";
import { adoptDeviceFavorites, favoriteKey, favoritesOf, isFavorite, missingFavorites, setFavorite } from "../../domain/file-favorites";
import { firstReadPending } from "../m365/useProjectCheck";
import { isCanceled } from "../../platform/transfers";
import "../../i18n/auswahl";

/** Rechtsklick auf Ordner: als „Einzusortieren“ markieren (Häkchen) */
function intakeEntry(node: FileNode): MenuEntry {
  const on = isIntakeFolder(getState(), node.id);
  return {
    label: tr("intake.mark"),
    icon: <InboxIcon size={16} />,
    checked: on,
    onSelect: () => {
      mutate(on ? tr("intake.unmarked", { name: node.name }) : tr("intake.marked", { name: node.name }), (d) => setIntakeFolder(d, node.id, !on));
      toast(on ? tr("intake.unmarked", { name: node.name }) : tr("intake.marked", { name: node.name }));
    },
  };
}

const DND = FILES_MIME;
/** Einträge eines tragbaren Geräts beim Ziehen (nur innerhalb des Fensters; ablegen = herauskopieren) */
const DEVICE_DND = "application/x-bergwork-device-entries";
const DEVICE_NODE = "@dev:";
/** Eintrag auf einem Gerät zum Kopieren: Gerät + Pfad aus relativen Namen (#233: nie ein absoluter Shell-Pfad) */
interface DeviceItem {
  device: string;
  path: string[];
  name: string;
  folder: boolean;
}
const isDeviceNode = (id: ID) => id.startsWith(DEVICE_NODE);

type DialogState =
  | { type: "conflict"; names: string[]; mode: "move" | "copy" | "upload" | "extract"; targetName: string; run: (r: Resolution) => void; onClose?: () => void }
  | { type: "props"; node: FileNode | null; rootId: ID; many?: FileNode[] }
  | { type: "move"; ids: ID[] }
  | { type: "location"; rootId: ID }
  | { type: "share"; node: FileNode }
  | { type: "versions"; node: FileNode }
  | { type: "extract"; zipId: ID; paths?: string[]; strip?: string }
  | { type: "device-copy"; items: DeviceItem[] };

interface Prefs {
  view: ViewMode;
  sort: SortKey;
  dir: 1 | -1;
  /** Gruppieren nach (Explorer): keine bzw. Änderungsdatum (domain/files-groups.ts) */
  group?: FileGrouping;
  preview: boolean;
  /** Suche: Abschnitt „In Inhalten“ zeigen (Umschalter, gemerkt) */
  contents?: boolean;
}

const FILE_PREFS: Prefs = { view: "details", sort: "name", dir: 1, preview: true };

/** Reihenfolge einer Liste – im Downloads-Ordner eigene, gemerkte (Explorer merkt sie je Ordner) */
type OrderPrefs = Required<Pick<Prefs, "sort" | "dir" | "group">>;
/** Downloads wie im Explorer: neueste zuerst, nach Tagen gruppiert (Rückmeldung 24.11.2026) */
const DOWNLOADS_ORDER: OrderPrefs = { sort: "modified", dir: -1, group: "date" };

/**
 * Ansicht, Sortierung, Vorschau – je Fenster bzw. Tab (ui/ansicht.ts); gemerkt übers Konto (je PC/Handy) als Startwert.
 * Geändert wird nur der Stand dieser Fläche, nie der eines anderen Fensters (Rückmeldung 24.11.2026).
 */
function usePrefs(): [Prefs, (p: Partial<Prefs>) => void] {
  const [raw, set] = useViewPref<Partial<Prefs> | undefined>("files:prefs", undefined);
  const prefs = useMemo(() => ({ ...FILE_PREFS, ...raw }), [raw]);
  const update = useCallback((p: Partial<Prefs>) => set((prev) => ({ ...FILE_PREFS, ...prev, ...p })), [set]);
  return [prefs, update];
}

/**
 * Breite eines Elements. Über das Element selbst (Callback-Ref), nicht nur beim ersten Einhängen: die Adresszeile fällt in
 * der Handy-Darstellung weg und kommt als neues Element zurück – sonst bliebe die schmale Breite stehen und die Vorschau
 * käme nie wieder (#223)
 */
function useWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  // aufgeklappte Tab-Leiste: Anordnung der zugeklappten Breite behalten (store/nav.ts `usePaneSlack`)
  return [setEl, width + usePaneSlack()] as const;
}

const isTyping = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']");
const isVirtual = (id: ID) => id.startsWith("@");
const NO_DRIVES: never[] = [];


/** Mindestbreite der Liste neben der Vorschau: knapp über der Grenze zur zweizeiligen Darstellung (420 px). Mit offenem
 * Baum braucht die Vorschau damit eine Dateiansicht von Baum + 440 + 260 px (Standardbaum 248 px ≈ 950 px Dateiansicht, mit Seitenleiste ≈ 1200 px Fenster). */
const LIST_MIN_WITH_PEEK = 440;
export default function FilesView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate, selectItem } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const s = useAppState();
  const mobile = useMobile();
  const clip = useClipboard();
  const menu = useMenu();
  const [prefs, setPrefs] = usePrefs();
  // „Dieser PC“: Laufwerke (live), auch für „Senden an › USB-Stick“ in Projekten
  const driveList = useDrives();
  // Windows (#248): Windows-Kontextmenü, Standard-App, Explorer-Eintrag – das Modul lädt erst beim Klick (Startpfad)
  const winShell = isNative && platform.info.platform === "win32" && !mobile;
  const drives = driveList ?? NO_DRIVES;
  // tragbare Geräte ohne Buchstaben (TSC5 per USB, platform/devices.ts)
  const deviceList = useDevices();

  // ------------------------------------------------------------ Ablagen dieses Kontexts
  const scopeRoots = useMemo(() => rootsFor(s, scope, projectId), [s, scope, projectId]);
  const ownRoots = useMemo(() => (projectId || scope === "personal" ? scopeRoots : scopeRoots.filter((r) => r.kind === "company")), [scopeRoots, projectId, scope]);
  const projRoots = useMemo(() => (!projectId && scope === "company" ? projectRoots(s) : []), [s, projectId, scope]);
  const rootIds = useMemo(() => scopeRoots.map((r) => r.id), [scopeRoots]);
  // Datei-Favoriten übers Konto (domain/file-favorites.ts): die dieses Gerät bisher am Knoten hatte, einmal übernehmen –
  // erst nach dem ersten Abgleich (persönliche Einrichtung gelesen) bzw. ohne Microsoft 365
  const synced = !!s.graph?.lastSync || getMode() !== "real";
  useEffect(() => {
    if (synced && getState().files.some((f) => f.favorite && favoriteKey(getState(), f))) mutate(tr("files.pinnedToQuickAccess"), (d) => void adoptDeviceFavorites(d), { undoable: false, quiet: "silent" });
  }, [synced]);
  // … und die, die dieses Gerät noch nicht kennt (Ordner nie gezeigt), aus dem Datei-Index holen
  const favList = s.personalSetup?.[s.me]?.fileFavorites;
  useEffect(() => {
    const api = fileIndex();
    if (!api || !favList?.length) return;
    const byRoot = new Map<ID, string[]>();
    for (const m of missingFavorites(getState(), rootIds)) if (hasLocalFiles(m.rootId)) byRoot.set(m.rootId, [...(byRoot.get(m.rootId) ?? []), m.rel]);
    for (const [rootId, rels] of byRoot)
      void api
        .stats(rootId, rels)
        .then((items) => materialize(rootId, items.filter((x): x is NonNullable<typeof x> => !!x)))
        .catch(() => undefined);
  }, [favList, rootIds]);
  const pickRoots = useMemo(() => [...s.fileRoots.filter((r) => r.id === personalRootId(s.me) || r.id === COMPANY_ROOT), ...projectRoots(s)], [s]);
  const rootName = useCallback((r: FileRoot | undefined) => rootLabel(s, r), [s]);
  // Desktop arbeitet im lokal synchronisierten Ordner, mobil direkt online (OneDrive/SharePoint)
  const device = currentDevice(s, mobile);
  // „Pfad kopieren“: dieses Gerät (echte App: dieselbe Geräte-ID wie der Dateiabgleich)
  const here = (!mobile && s.devices?.find((d) => d.id === platform.info?.deviceId)) || device;
  const pcRoots = scope === "personal" && !projectId && !mobile && platform.drives ? thisPcRoots(s, platform.info.deviceId) : undefined;
  const [pcSel, setPcSel] = useState<ID | null>(null);
  const homeLoc: Loc = ownRoots[0] ? { kind: "folder", rootId: ownRoots[0].id, folderId: null } : { kind: "quick" };

  const locFor = (id: ID | null): { loc: Loc; select: ID[] } => {
    // Laufwerk bzw. andere Wurzel und „Dieser PC“ (Tab aus dem Rechtsklick, Konzept 1.10; Adresse beim Navigieren)
    if (id === THIS_PC_ITEM && pcRoots) return { loc: { kind: "thispc" }, select: [] };
    if (id && rootById(s, id)) return { loc: { kind: "folder", rootId: id, folderId: null }, select: [] };
    const node = nodeById(s, id);
    if (!node) return { loc: homeLoc, select: [] };
    if (node.kind === "folder" && !node.trashedAt) return { loc: { kind: "folder", rootId: node.rootId, folderId: node.id }, select: [] };
    return { loc: { kind: "folder", rootId: node.rootId, folderId: node.parentId }, select: [node.id] };
  };

  /**
   * Ordner, der eine andere Ablage ist (Projektordner in der Unternehmensablage, domain/mounts.ts): deren oberste Ebene
   * betreten und den Weg merken (`via`), damit die Adresszeile den Pfad der äußeren Ablage zeigt. Fehlt `via`, gilt der
   * Weg des Herkunftsorts, solange man in derselben Ablage bleibt.
   */
  const enterLoc = (next: Loc, from: Loc): Loc => {
    if (next.kind !== "folder") return next;
    let l: Loc & { kind: "folder" } = next;
    if (!l.via && from.kind === "folder" && from.rootId !== l.rootId && mountedRoot(s, from.rootId, from.folderId) === l.rootId) l = { ...l, via: [...(from.via ?? []), { rootId: from.rootId, folderId: from.folderId }] };
    else if (!l.via && from.kind === "folder" && from.via?.length && l.rootId === from.rootId) l = { ...l, via: from.via };
    for (let i = 0; i < 8; i += 1) {
      const inner = mountedRoot(s, l.rootId, l.folderId);
      if (!inner || inner === l.rootId) break;
      l = { kind: "folder", rootId: inner, folderId: null, via: [...(l.via ?? []), { rootId: l.rootId, folderId: l.folderId }] };
    }
    if (l.via && !l.via.length) {
      const { via: _drop, ...rest } = l; // eslint-disable-line @typescript-eslint/no-unused-vars
      l = rest;
    }
    return l;
  };
  const mountsV = useSyncExternalStore(onMountsChange, mountsVersion);

  // ------------------------------------------------------------ Ansichtszustand
  const initial = useMemo(() => locFor(item), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [loc, setLoc] = useState<Loc>(() => enterLoc(initial.loc, initial.loc));
  const locRef = useRef(loc);
  locRef.current = loc;
  // Reihenfolge: im Downloads-Ordner eigene (neueste zuerst, nach Tagen gruppiert), sonst die der Dateiansicht.
  // Ordner stehen nur dort nicht oben, wo man nach Datum gruppiert oder Downloads nach Änderung sortiert – sonst wie
  // im Explorer Ordner zuerst.
  const atDownloads = loc.kind === "folder" && loc.folderId === null && loc.rootId === downloadsRoot(s)?.id;
  // je Fenster bzw. Tab wie die übrige Ansicht (ui/ansicht.ts)
  const [downloadsOrder, setDownloadsOrder] = useViewPref<Partial<OrderPrefs> | undefined>("files:prefs:downloads", undefined);
  const arrange: OrderPrefs = atDownloads ? { ...DOWNLOADS_ORDER, ...downloadsOrder } : { sort: prefs.sort, dir: prefs.dir, group: prefs.group ?? "none" };
  const setArrange = (p: Partial<OrderPrefs>) => (atDownloads ? setDownloadsOrder((prev) => ({ ...DOWNLOADS_ORDER, ...prev, ...p })) : setPrefs(p));
  const grouped = arrange.group === "date";
  const mixed = grouped || (atDownloads && arrange.sort === "modified");
  // zugeklappte Datumsgruppen, je Downloads bzw. übrige Ordner gemerkt
  const [collapsedList, setCollapsedList] = useViewPref<string[]>(`files:collapsed:${atDownloads ? "downloads" : "files"}`, []);
  const collapsedGroups = useMemo(() => new Set(collapsedList), [collapsedList]);
  const toggleGroup = (key: string) => setCollapsedList((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const listGroupsOf = useCallback(
    (parts: { key: DateGroup; count: number }[]): ListGroup[] => parts.filter((g) => g.count > 0).map((g) => ({ key: g.key, label: tr(`fgroup.${g.key}`), count: g.count, collapsed: collapsedGroups.has(g.key) })),
    [collapsedGroups],
  );
  // Ordner dieser Ablage fehlt auf der Platte (platform/filesync.ts) bzw. der Projektordner in Microsoft 365 (#353,
  // graph/auftrag-hinweis.ts): Hinweis mit Ausweg hier statt leerer Liste
  const rootProject = loc.kind === "folder" ? s.fileRoots.find((r) => r.id === loc.rootId && r.kind === "project" && !r.linked)?.projectId : undefined;
  const rootHint = useHinweise().find((h) => loc.kind === "folder" && (h.key === `ordner:${loc.rootId}` || (!!rootProject && h.key === `projektordner:${rootProject}`)));
  // Einhängepunkte kommen beim Start nach (Rust meldet die Orte): offenen Einhängepunkt nachträglich betreten
  useEffect(() => {
    if (loc.kind === "folder" && mountedRoot(s, loc.rootId, loc.folderId)) setLoc(enterLoc(loc, loc));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountsV]);
  // Scrollstelle je Ordner bleibt gemerkt (Rückmeldung 20.11.: die Scrollposition immer merken)
  const listScroll = useRememberedScroll(`files:${JSON.stringify(loc)}`);
  // Pos1/Ende bewegen hier den Cursor (Explorer, onKeyDown unten) – die Liste folgt ihm
  const toTop = useListJump({ keys: false });
  const [hist, setHist] = useState<{ back: Loc[]; fwd: Loc[] }>({ back: [], fwd: [] });
  const [selected, setSelected] = useState<ID[]>(initial.select);
  // Handy: mit Häkchen bleibt der große Titel eingeklappt – sonst klappte er beim Wechsel von einer auf zwei Dateien
  // (Adresse Datei → Ordner) auf und die Zeilen sprangen unter dem Finger weg (#257)
  const selecting = mobile && selected.length > 0;
  useEffect(() => (selecting ? holdLargeTitle() : undefined), [selecting]);
  /** Vorschau zurückgehalten: Auswahl entstand mit Strg/Umschalt bzw. Rahmen, solange die Vorschau zu war */
  const [peekHeld, setPeekHeld] = useState(false);
  useEffect(() => {
    if (!selected.length) setPeekHeld(false);
  }, [selected.length]);
  const [anchor, setAnchor] = useState<ID | null>(initial.select[0] ?? null);
  // Projektordner wurde gerade angelegt/verknüpft: direkt hinein statt im Schnellzugriff zu bleiben
  const firstRoot = projectId ? ownRoots[0]?.id : undefined;
  useEffect(() => {
    if (firstRoot && loc.kind === "quick") setLoc({ kind: "folder", rootId: firstRoot, folderId: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstRoot]);
  const [cursor, setCursor] = useState<ID | null>(initial.select[0] ?? null);
  /** `many`: Mehrfach-Umbenennen (F2 auf einer Auswahl) – alle Ausgewählten bekommen den Namen mit Nummer */
  const [renaming, setRenaming] = useState<{ id: ID; attempt: number; many?: ID[] } | null>(null);
  const [query, setQuery] = useState("");
  const [full, setFull] = useState<{ ids: ID[]; id: ID } | null>(null);
  // Handy: Vorschau ist eine Ebene über der Dateiliste (Zurück schließt sie)
  useBackLayer(mobile && !!full, () => setFull(null));
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [editPath, setEditPath] = useState<string | null>(null);
  const [mobileTree, setMobileTree] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Handy (Etappe 3): Blatt „Neu“, Ordner-Zielwähler für Verschieben/Kopieren aus dem Auswahlmodus
  const [newOpen, setNewOpen] = useState(false);
  const [picker, setPicker] = useState<{ ids: ID[]; mode: "move" | "copy" } | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [listDrop, setListDrop] = useState(false);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const marqueeMoved = useRef(false);
  const [treeW, setTreeW, resetTreeW] = usePaneSize("files-tree", 248, 170, 440);
  const [peekW, setPeekW, resetPeekW] = usePaneSize("files-peek", 380, 260, 760);
  const surface = useViewSurface();
  /** Baum schon einmal gemerkt (dann beim Öffnen nichts von selbst aufklappen, #252) */
  const treeRemembered = useRef(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      // je Fenster bzw. Tab (ui/ansicht.ts), Startwert der zuletzt gemerkte Baum – Ordner über ihren Pfad (treeKeys.ts)
      const stored = readView<string[]>(surface, `files:tree:${projectId ?? scope}`, deviceBackend);
      treeRemembered.current = !!stored;
      const { keys, dropped } = stableKeys(getState(), stored ?? ["quick", "projects", "thispc"]);
      // i18n-ignore (Protokoll, ohne Pfade)
      if (dropped > TREE_DROP_LOG) appLog("info", "dateien", `folder tree: ${dropped} remembered folder states dropped (unknown or over ${MAX_KEYS})`);
      const set = new Set<string>(keys);
      // „Dieser PC“ ist wie im Explorer aufgeklappt, bis man ihn einmal zuklappt (auch bei gemerktem Baum von vorher)
      if (!set.has("thispc:seen")) set.add("thispc").add("thispc:seen");
      return set;
    } catch {
      return new Set(["quick", "projects", "thispc", "thispc:seen"]);
    }
  });
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const currentTargetRef = useRef<Target | null>(null);
  const goRef = useRef<(next: Loc) => void>(() => undefined);
  // Gemeinsames Ziehen: Mails (.eml + Anhänge), Mailanhänge, Notizseiten (.md), Kontakte (.vcf) in einen Ordner
  const zone = useDropZone<HTMLDivElement>({
    resolve: (target, p) => {
      if (p.kind === "file" || p.kind === "os") return null;
      const st = getState();
      const tree = target.closest<HTMLElement>("[data-drop-root]");
      if (tree) {
        const t: Target = { rootId: tree.dataset.dropRoot!, parentId: tree.dataset.dropFolder || null };
        // Ordner federn beim Verweilen auf (Explorer), auch wenn das Objekt dort nicht abgelegt werden kann
        const spring = () => goRef.current({ kind: "folder", rootId: t.rootId, folderId: t.parentId });
        const a = folderDrop(t, p, `tree:${t.rootId}:${t.parentId}`);
        return a ? { ...a, el: tree, spring } : { key: `tree:${t.rootId}:${t.parentId}`, label: "", el: tree, spring };
      }
      const item = target.closest<HTMLElement>(".fx-item[data-kind=folder]");
      const node = item && nodeById(st, item.dataset.id);
      if (item && node && !node.trashedAt) {
        const spring = () => goRef.current({ kind: "folder", rootId: node.rootId, folderId: node.id });
        const a = folderDrop({ rootId: node.rootId, parentId: node.id }, p, `item:${node.id}`);
        return a ? { ...a, el: item, spring } : { key: `item:${node.id}`, label: "", el: item, spring };
      }
      const body = target.closest<HTMLElement>(".fx-body");
      const a = body && currentTargetRef.current ? folderDrop(currentTargetRef.current, p, "body") : null;
      if (a) return { ...a, el: body };
      return null;
    },
  });
  const setRoot = (el: HTMLDivElement | null) => {
    (rootRef as { current: HTMLDivElement | null }).current = el;
    zone(el);
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const folderUploadRef = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<Target | null>(null);
  const typeAhead = useRef({ text: "", at: 0 });
  const [bodyRef, bodyWidth] = useWidth<HTMLDivElement>();
  const [navRef, fxW] = useWidth<HTMLDivElement>();

  useEffect(() => writeView(surface, `files:tree:${projectId ?? scope}`, [...expanded], deviceBackend), [expanded, projectId, scope, surface]);

  const expandTo = useCallback(
    (l0: Loc) => {
      const zipFile = l0.kind === "zip" ? nodeById(s, l0.fileId) : undefined;
      const l: Loc = zipFile ? { kind: "folder", rootId: zipFile.rootId, folderId: zipFile.parentId } : l0;
      if (l.kind === "device") return setExpanded((old) => (old.has("thispc") ? old : new Set([...old, "thispc"])));
      if (l.kind !== "folder") return;
      const node = nodeById(s, l.folderId);
      const keys = [...(node ? ancestorsOf(s, node).map((a) => folderKey(s, a)) : [])];
      // über Einhängepunkte betreten: der Weg in der äußeren Ablage klappt auf, nicht die innere unter „Projekte“
      if (l.via?.length) {
        keys.push(`root|${l.via[0]!.rootId}`);
        for (const v of l.via) {
          const m = nodeById(s, v.folderId);
          if (m) keys.push(...ancestorsOf(s, m).map((a) => folderKey(s, a)), folderKey(s, m));
        }
      } else {
        keys.push(`root|${l.rootId}`);
        if (rootById(s, l.rootId)?.kind === "project" && !projectId) keys.push("projects");
        if (isDriveRoot(rootById(s, l.rootId))) keys.push("thispc");
      }
      setExpanded((old) => (keys.every((k) => old.has(k)) ? old : new Set([...old, ...keys])));
    },
    [s, projectId],
  );
  // beim Öffnen der Ansicht nur aufklappen, wenn es noch keinen gemerkten Baum gibt: sonst klappte jeder Wechsel zurück
  // zu den Dateien (Projekt, Bereich, Neustart) zugeklappte Ordner über dem Ort wieder auf (#252)
  useEffect(() => {
    if (!treeRemembered.current) expandTo(loc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Ordner gelöscht/verschoben → zum nächsten lebenden Ort; Gerät abgezogen → „Dieser PC“
  useEffect(() => {
    if (loc.kind === "device") {
      if (deviceList && !deviceList.some((d) => d.id === loc.device)) setLoc({ kind: "thispc" });
      return;
    }
    if (loc.kind === "zip") {
      const z = nodeById(s, loc.fileId);
      if (!z || z.trashedAt || ancestorsOf(s, z).some((a) => a.trashedAt)) setLoc(z ? { kind: "folder", rootId: z.rootId, folderId: z.parentId } : homeLoc);
      return;
    }
    if (loc.kind !== "folder") return;
    const node = nodeById(s, loc.folderId);
    if (loc.folderId && (!node || node.trashedAt || ancestorsOf(s, node).some((a) => a.trashedAt))) {
      const alive = node ? [...ancestorsOf(s, node)].reverse().find((a) => !a.trashedAt && !ancestorsOf(s, a).some((x) => x.trashedAt)) : undefined;
      setLoc({ kind: "folder", rootId: node?.rootId ?? loc.rootId, folderId: alive?.id ?? null });
    } else if (node && node.rootId !== loc.rootId) setLoc({ kind: "folder", rootId: node.rootId, folderId: node.id });
    else if (!rootById(s, loc.rootId)) setLoc(homeLoc);
  }, [s, loc, deviceList]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ URL (Deep-Link) synchronisieren
  const written = useRef<ID | null>(item);
  useEffect(() => {
    // Wurzel außer der ersten eigenen (Laufwerk, Unternehmen …) und „Dieser PC“ stehen in der Adresse wie ein Ordner
    const rootItem = (l: Loc & { kind: "folder" }) => l.folderId ?? (homeLoc.kind === "folder" && l.rootId === homeLoc.rootId ? null : l.rootId);
    const want = selected.length === 1 && !isVirtual(selected[0]!) ? selected[0]! : loc.kind === "folder" ? rootItem(loc) : loc.kind === "zip" ? loc.fileId : loc.kind === "thispc" || loc.kind === "device" ? THIS_PC_ITEM : null;
    if (want !== written.current) {
      written.current = want;
      selectItem(want);
    }
  }, [selected, loc]);
  useEffect(() => {
    if (item === written.current) return;
    written.current = item;
    const next = locFor(item);
    setLoc(next.loc);
    setSelected(next.select);
    setCursor(next.select[0] ?? null);
    setQuery("");
    expandTo(next.loc);
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ Inhalt
  // Geöffnetes Archiv (wie ein Ordner, nur lesend)
  const zipFile = loc.kind === "zip" ? nodeById(s, loc.fileId) : undefined;
  const [zipVersuch, setZipVersuch] = useState(0);
  const zipData = useZip(zipFile, zipVersuch);
  // Ordner auf einem tragbaren Gerät: eine Ebene, beim Öffnen gelesen
  const devicePath = useMemo(() => (loc.kind === "device" ? loc.trail.map((t) => t.key) : []), [loc]);
  const deviceDir = useDeviceDir(loc.kind === "device" ? loc.device : null, devicePath);
  const deviceEntries = useMemo(() => new Map((deviceDir.entries ?? []).map((e) => [DEVICE_NODE + e.key, e] as const)), [deviceDir.entries]);
  /** Eintrag der gezeigten Ebene als Kopierquelle */
  // Vorschau einer Gerätedatei (#263, features/files/deviceView.tsx): Knoten → Gerät, Pfad und Stand
  const deviceRef = useCallback(
    (node: FileNode): DeviceRef | null => {
      const e = deviceEntries.get(node.id);
      return e && loc.kind === "device" ? { device: loc.device, deviceName: loc.name, path: [...devicePath, e.key], size: e.size, modified: e.modified } : null;
    },
    [deviceEntries, loc, devicePath],
  );
  const deviceItem = (e: DeviceEntry): DeviceItem => ({ device: loc.kind === "device" ? loc.device : "", path: [...devicePath, e.key], name: e.name, folder: e.folder });
  const currentRoot = loc.kind === "folder" ? rootById(s, loc.rootId) : zipFile ? rootById(s, zipFile.rootId) : undefined;
  const needsSetup = !!currentRoot && currentRoot.kind !== "project" && !currentRoot.location;
  const searching = query.trim().length > 0;

  // Desktop: im Zustand steht nur, was gezeigt wird (geöffneter und aufgeklappte Ordner, Suchtreffer); Suche und sehr
  // große Ordner kommen aus dem Datei-Index (platform/fileindex). Ohne lokale Ordner bleibt alles wie im Zustand.
  const folderRel = useMemo(() => {
    const node = loc.kind === "folder" ? nodeById(s, loc.folderId) : undefined;
    return node ? [...ancestorsOf(s, node), node].map((n) => n.name).join("/") : "";
  }, [s, loc]);
  const shown = useShownFolder(loc.kind === "folder" ? loc.rootId : null, loc.kind === "folder" ? loc.folderId : null);
  // Ordner ohne Zugriff (#235, platform/filesync.ts): Zeilen und Baum zeichnen neu, sobald einer bekannt wird
  useSyncExternalStore(onDeniedChange, deniedStamp, deniedStamp);
  const shownDenied = loc.kind === "folder" && (!!shown.denied || folderDenied(loc.rootId, loc.folderId));
  // Laufwerk ohne Wächter: gezeigter Ordner wird nachgelesen, solange er zu sehen ist (platform/filesync.ts)
  useEffect(() => {
    if (!(loc.kind === "folder" && browseOnly(rootById(getState(), loc.rootId)))) stopWatchingShown();
  }, [loc]);
  useEffect(() => stopWatchingShown, []);
  useShownFolders(useMemo(() => [...expanded].flatMap((k): { rootId: ID; folderId: ID | null }[] => {
    if (k.startsWith("root|")) return [{ rootId: k.slice(5), folderId: null }];
    const n = folderOfKey(s, k);
    return n ? [{ rootId: n.rootId, folderId: n.id }] : [];
  }), [expanded, s]));
  const [fulltext, setFulltext] = useFulltext();
  // Laufwerk ohne Index: Suche nur in dem, was schon gelesen ist (wie bisher ohne Index)
  const browseHere = loc.kind === "folder" && browseOnly(rootById(s, loc.rootId));
  const indexed = useIndexSearch(searching && loc.kind !== "zip" && loc.kind !== "trash" && loc.kind !== "device" && !browseHere ? query : "", loc.kind === "folder" ? [loc.rootId] : rootIds, loc.kind === "folder" && loc.folderId ? { rootId: loc.rootId, rel: folderRel } : null);
  // Inhalte: parallel zu den Namen, nach kurzer Tipp-Pause; Namen warten nie darauf
  const contentScope = useMemo<ContentScope | null>(
    () => (loc.kind === "zip" || loc.kind === "trash" || loc.kind === "device" ? null : loc.kind === "folder" ? { rootIds: [loc.rootId], under: { rootId: loc.rootId, folderId: loc.folderId, rel: folderRel } } : { rootIds }),
    [loc, folderRel, rootIds],
  );
  const contents = useContentSearch(searching ? query : "", contentScope);
  // Koordinate eingegeben (#181): Dateien mit Koordinaten an dieser Stelle, geratenes System sichtbar und wählbar
  const coords = useCoordSearch(searching && contentScope ? query : "", contentScope?.rootIds ?? []);
  const contentsOn = !!prefs.contents && !!contents;
  const [allNames, setAllNames] = useState(false);
  useEffect(() => setAllNames(false), [query]);
  /** Inhaltstreffer in der großen Vorschau: Fundstellen-Leiste für diese Datei */
  const [find, setFind] = useState<{ nodeId: ID; hit: ContentHit; spot: number } | null>(null);

  // Suchtreffer aus dem Index stehen nur während der Suche im Zustand: danach wieder aufräumen, was nur dafür geholt
  // wurde und weder benutzt noch angeheftet ist (domain/files-search). Gezeigte Ordner spiegelt der Abgleich weiter.
  useEffect(() => {
    if (loc.kind === "folder" && !shown.big) SHOWN.add(shownFolderKey(loc.rootId, loc.folderId));
    for (const k of expanded) {
      if (k.startsWith("root|")) SHOWN.add(shownFolderKey(k.slice(5), null));
      else {
        const n = folderOfKey(getState(), k);
        if (n) SHOWN.add(shownFolderKey(n.rootId, n.id));
      }
    }
  }, [loc, expanded, shown.big]);
  const searchNodes = useRef(new Set<ID>());
  const usedNodes = useRef(new Set<ID>());
  useEffect(() => {
    if (!indexed?.ids.length) return;
    for (const id of searchCandidates(getState(), indexed.ids, SHOWN)) searchNodes.current.add(id);
  }, [indexed]);
  useEffect(() => {
    for (const id of selected) usedNodes.current.add(id);
    if (item) usedNodes.current.add(item);
  }, [selected, item]);
  const pruneSearch = useCallback(() => {
    const c = searchNodes.current;
    if (!c.size) return;
    searchNodes.current = new Set();
    applyExternal((d) => pruneSearchNodes(d, c, usedNodes.current).length > 0);
  }, []);
  useEffect(() => {
    if (!searching) pruneSearch();
  }, [searching, pruneSearch]);
  useEffect(() => pruneSearch, [pruneSearch]);

  const virtualRoot = useCallback(
    (r: FileRoot): FileNode => {
      const p = s.projects.find((x) => x.id === r.projectId);
      const latest = s.files.reduce((m, f) => (f.rootId === r.id && f.modifiedAt > m ? f.modifiedAt : m), p?.createdAt ?? "");
      return { id: `@${r.id}`, rootId: r.id, parentId: null, name: rootLabel(s, r), kind: "folder", createdAt: p?.createdAt ?? latest, modifiedAt: latest, modifiedBy: p?.ownerId ?? s.me };
    },
    [s],
  );

  const allItems = useMemo(() => {
    let list: FileNode[];
    if (loc.kind === "device") {
      const hit = matcher(query);
      const when = (ms?: number) => (ms ? new Date(ms).toISOString() : "");
      list = (deviceDir.entries ?? [])
        .filter((e) => !searching || hit(e.name))
        .map((e) => ({ id: DEVICE_NODE + e.key, rootId: "", parentId: null, name: e.name, kind: e.folder ? "folder" : "file", size: e.size, mime: e.folder ? undefined : mimeFor(e.name), createdAt: when(e.modified), modifiedAt: when(e.modified), modifiedBy: "" }));
    } else if (loc.kind === "zip") {
      if (!zipFile || !zipData) return [];
      const hit = matcher(query);
      list = zipNodes(zipFile, zipData.entries, searching ? zipData.entries.filter((e) => !e.folder && e.path.startsWith(loc.dir) && hit(e.name)) : zipChildren(zipData.entries, loc.dir));
    } else if (searching) {
      const hits = indexed ? indexed.ids.map((id) => nodeById(s, id)).filter((n): n is FileNode => !!n && !n.trashedAt) : [];
      if (loc.kind === "folder") list = indexed ? hits : searchFiles(s, [loc.rootId], loc.folderId, query, { names: true });
      else if (loc.kind === "trash") list = trashOf(s, rootIds).filter((f) => matcher(query)(f.name));
      else list = [...hits, ...searchFiles(s, indexed ? rootIds.filter((r) => !indexed.roots.includes(r)) : rootIds, null, query, { names: true })];
    } else if (loc.kind === "folder") list = childrenOf(s, loc.rootId, loc.folderId);
    else if (loc.kind === "projects") list = projRoots.map(virtualRoot);
    else if (loc.kind === "quick") list = favoritesOf(s, rootIds);
    else if (loc.kind === "recent") list = recentFiles(s, rootIds);
    else list = trashOf(s, rootIds);
    const sorted = loc.kind === "recent" ? list : sortNodes(s, list, arrange.sort, arrange.dir, !mixed);
    return grouped ? groupByDate(sorted).flatMap((g) => g.items) : sorted;
  }, [s, loc, query, searching, rootIds, projRoots, virtualRoot, arrange.sort, arrange.dir, mixed, grouped, zipFile, zipData, indexed, mountsV, deviceDir.entries]);
  // Mit Abschnitt „In Inhalten“: zuerst nur die ersten Namen, damit die Inhalte ohne langes Scrollen sichtbar sind
  const namesLimited = searching && contentsOn && !allNames && allItems.length > NAMES_WITH_CONTENTS;
  const items = useMemo(() => (namesLimited ? allItems.slice(0, NAMES_WITH_CONTENTS) : allItems), [allItems, namesLimited]);
  const namesTotal = Math.max(indexed?.total ?? 0, allItems.length);
  // Datumsgruppen der gezeigten Liste; Einträge zugeklappter Gruppen bleiben in `items`, zählen aber nicht für Tastatur
  const dateGroups = useMemo(() => (grouped ? groupByDate(items) : null), [grouped, items]);
  const listGroups = useMemo(() => (dateGroups ? listGroupsOf(dateGroups.map((g) => ({ key: g.key, count: g.items.length }))) : undefined), [dateGroups, listGroupsOf]);
  const hiddenIds = useMemo(() => new Set(dateGroups?.filter((g) => collapsedGroups.has(g.key)).flatMap((g) => g.items.map((n) => n.id))), [dateGroups, collapsedGroups]);

  const byId = useMemo(() => new Map(items.map((n) => [n.id, n] as const)), [items]);
  const nodeOf = (id: ID) => byId.get(id) ?? nodeById(s, id);
  const selNodes = selected.map(nodeOf).filter((n): n is FileNode => !!n);
  const selSet = useMemo(() => new Set(selected), [selected]);

  // Auswahl bereinigen, wenn Elemente verschwinden
  useEffect(() => {
    const keep = selected.filter((id) => byId.has(id));
    if (keep.length !== selected.length) setSelected(keep);
  }, [byId]); // eslint-disable-line react-hooks/exhaustive-deps

  const inTrash = loc.kind === "trash";
  const showLocation = (searching && loc.kind !== "zip" && loc.kind !== "device") || loc.kind === "quick" || loc.kind === "recent" || inTrash;
  // Laufwerk steckt nicht: nichts dorthin anlegen oder ablegen
  const driveAbsent = loc.kind === "folder" && !!currentRoot?.drive && !!driveList && !driveHere(currentRoot, driveList);
  const currentTarget: Target | null = loc.kind === "folder" && !needsSetup && !driveAbsent ? { rootId: loc.rootId, parentId: loc.folderId } : null;
  currentTargetRef.current = currentTarget;

  // Spaltenbreiten (Explorer: Kopfrand ziehen, Doppelklick passt) – gemerkt wie Ansicht und Sortierung
  const [colWidths, setColWidths] = useViewPref<Partial<Record<Column["key"], number>>>("files:colwidths", {});
  // Spalten nur, soweit sie alle hineinpassen (columns.ts, #296)
  const columns: Column[] = useMemo(() => pickColumns(bodyWidth, { showLocation, inTrash, colWidths, dateWidth: dateColumnWidth() }), [bodyWidth, showLocation, inTrash, colWidths]);

  // ------------------------------------------------------------ Navigation
  // Am Handy sind Häkchen ein eigener Modus. Ein Navigationsziel bzw. ein neuer Eintrag
  // bekommt nur den Cursor (Scrollziel), die Mehrfachauswahl bleibt eine bewusste Aktion.
  const zeigeErgebnis = useCallback((ids: ID[], navigation = false) => {
    setSelected(mobile ? [] : ids);
    setCursor(ids[0] ?? null);
    if (mobile || navigation) setAnchor(mobile ? null : ids[0] ?? null);
  }, [mobile]);
  const go = useCallback(
    (next0: Loc, options: { select?: ID[]; history?: boolean; reveal?: boolean } = {}) => {
      const next = enterLoc(next0, loc);
      // ohne Zugriff (Rechte): nicht betreten, wie der Explorer – Meldung, man bleibt, wo man ist (#235)
      if (next.kind === "folder" && next.folderId && folderDenied(next.rootId, next.folderId)) {
        toast(tr("files.noAccessTo", { name: nodeById(s, next.folderId)?.name ?? "" }));
        return;
      }
      if (options.history !== false && !sameLoc(next, loc)) setHist((h) => ({ back: [...h.back, loc].slice(-50), fwd: [] }));
      setLoc(next);
      setQuery("");
      zeigeErgebnis(options.select ?? [], true);
      setRenaming(null);
      setEditPath(null);
      setMobileTree(false);
      // Baum zum Ort nur, wenn man ausdrücklich dorthin springt (Pfadleiste, Adresse, Suche, „Im Ordner zeigen“) – nicht
      // beim Öffnen in der Liste, Zurück/Vor oder beim Federn: sonst ging ein zugeklapptes Elternteil wieder auf (#252)
      if (options.reveal) expandTo(next);
      requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    },
    [loc, expandTo, s, zeigeErgebnis], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // für das Federn beim Ziehen (die Zone wird einmal angelegt)
  goRef.current = go;
  const back = () => {
    const prev = hist.back.at(-1);
    if (!prev) return;
    setHist({ back: hist.back.slice(0, -1), fwd: [loc, ...hist.fwd] });
    go(prev, { history: false });
  };
  const forward = () => {
    const next = hist.fwd[0];
    if (!next) return;
    setHist({ back: [...hist.back, loc], fwd: hist.fwd.slice(1) });
    go(next, { history: false });
  };
  const upLoc = (): Loc | null => {
    if (loc.kind === "device") return loc.trail.length ? { ...loc, trail: loc.trail.slice(0, -1) } : { kind: "thispc" };
    if (loc.kind === "zip") {
      if (loc.dir) return { kind: "zip", fileId: loc.fileId, dir: loc.dir.replace(/[^/]+\/$/, "") };
      return zipFile ? { kind: "folder", rootId: zipFile.rootId, folderId: zipFile.parentId } : null;
    }
    if (loc.kind !== "folder") return null;
    if (loc.folderId) return { kind: "folder", rootId: loc.rootId, folderId: nodeById(s, loc.folderId)?.parentId ?? null, via: loc.via ?? [] };
    // oberste Ebene einer über einen Einhängepunkt betretenen Ablage: zurück in den Elternordner des Einhängepunkts
    const last = loc.via?.at(-1);
    if (last?.folderId) return { kind: "folder", rootId: last.rootId, folderId: nodeById(s, last.folderId)?.parentId ?? null, via: loc.via!.slice(0, -1) };
    if (pcRoots?.some((r) => r.id === loc.rootId)) return { kind: "thispc" };
    return projRoots.some((r) => r.id === loc.rootId) ? { kind: "projects" } : null;
  };
  const up = () => {
    const u = upLoc();
    const from = loc.kind === "folder" ? (loc.folderId ?? loc.via?.at(-1)?.folderId ?? `@${loc.rootId}`) : null;
    if (u) go(u, { select: loc.kind === "folder" ? [from!] : loc.kind === "zip" ? [loc.dir ? `@zip:${loc.fileId}:${loc.dir}` : loc.fileId] : loc.kind === "device" && loc.trail.length ? [DEVICE_NODE + loc.trail.at(-1)!.key] : [] });
  };
  // betreten, bevor der fehlende Zugriff bekannt war (#235): zurück in den Elternordner, Ordner ausgewählt – wie der
  // Explorer, der ihn gar nicht erst öffnet
  useEffect(() => {
    if (!shownDenied || loc.kind !== "folder" || !loc.folderId) return;
    const folderId = loc.folderId;
    toast(tr("files.noAccessTo", { name: nodeById(s, folderId)?.name ?? "" }));
    const u = upLoc();
    if (!u) return;
    setHist((h) => ({ back: h.back.length && sameLoc(h.back.at(-1)!, u) ? h.back.slice(0, -1) : h.back, fwd: h.fwd }));
    go(u, { select: [folderId], history: false });
  }, [shownDenied]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Öffnen (Doppelklick, Enter, Antippen): Ordner betreten, ZIP wie einen Ordner, Datei auf dem Desktop im
   * Standardprogramm (echte Datei im Sync-Ordner), sonst in der Vollansicht. Papierkorb: Eigenschaften.
   */
  const open = (target: FileNode) => {
    cancelSlowRename();
    const node = isVirtual(target.id) ? target : nodeById(getState(), target.id);
    if (!node || (node.trashedAt && !target.trashedAt)) {
      appLog("warn", "dateien", "Öffnen verworfen: Eintrag nicht mehr verfügbar"); // i18n-ignore (Protokoll)
      return;
    }
    // abgelegter Mailanhang ohne Inhalt: liegt noch nicht im Ordner (bis 0.1.23 öffnete Windows ins Leere, os error
    // 1223, Rückmeldung 24.11.2026). Gleich laden, dann von selbst öffnen; geht das nicht, „Zur E-Mail“
    if (node.kind === "file" && node.sourceMailId && !node.content && !node.trashedAt) {
      toast(tr("files.attachmentLoading", { name: node.name }));
      void openWhenFilled(node.id).then((ok) => ok || toast(tr("files.attachmentPendingOpen", { name: node.name }), { label: tr("files.goToEmail"), run: () => jumpToMail(node) }));
      return;
    }
    if (node.kind === "file" && !node.trashedAt && !isVirtual(node.id) && !parseZipNodeId(node.id) && !isZip(node) && opensLocally(node.rootId) && !mobile) {
      announceDownload(node);
      noteFileOpen(getState(), node);
      // ohne Standardprogramm, aber mit eigener Vorschau: Vollansicht statt „Wählen Sie eine App aus“ (#314)
      void openOnDesktop(node, quickLook);
      return;
    }
    const inZip = parseZipNodeId(node.id);
    if (inZip) return node.kind === "folder" ? go({ kind: "zip", fileId: inZip.fileId, dir: inZip.path }) : void previewZipEntry(inZip.fileId, inZip.path);
    const onDevice = deviceEntries.get(node.id);
    if (onDevice && loc.kind === "device") return onDevice.folder ? go({ ...loc, trail: [...loc.trail, { key: onDevice.key, name: onDevice.name }] }) : void openDeviceFile(onDevice);
    if (isVirtual(node.id)) return go({ kind: "folder", rootId: node.rootId, folderId: null });
    if (node.trashedAt) return setDialog({ type: "props", node, rootId: node.rootId });
    if (node.kind === "folder") return go({ kind: "folder", rootId: node.rootId, folderId: node.id }, { reveal: searching });
    // Doppelklick auf ein ZIP öffnet es wie einen Ordner (Windows-Explorer)
    if (isZip(node) && node.content?.type === "blob") return go({ kind: "zip", fileId: node.id, dir: "" });
    quickLook(node);
  };
  /** Schnellansicht (Leertaste): Vollansicht in der App, blättert durch die Dateien des Ordners */
  const quickLook = (node: FileNode) => {
    const inZip = parseZipNodeId(node.id);
    if (inZip) return node.kind === "file" ? void previewZipEntry(inZip.fileId, inZip.path) : undefined;
    // #435: Index, Menü und Standardprogramm können erst nach dem Klick antworten. Die Liste von damals
    // kennt die Datei womöglich noch nicht. Sie bestimmt nur die Blätterfolge, nie das Ziel.
    const state = getState();
    const file = nodeById(state, node.id);
    if (!file || file.kind !== "file" || file.trashedAt) {
      appLog("warn", "dateien", "Schnellansicht verworfen: Datei nicht mehr verfügbar"); // i18n-ignore (Protokoll)
      return;
    }
    noteFileOpen(state, file);
    const ids = items.filter((n) => n.kind === "file" && !n.trashedAt).map((n) => n.id);
    setFull({ id: file.id, ids: ids.includes(file.id) ? ids : [file.id] });
  };
  /** Inhaltstreffer: Datei in der großen Vorschau an der Fundstelle öffnen (nur online bei Microsoft 365: im Browser) */
  const openHit = async (hit: ContentHit, spot: number) => {
    const { resolveHit } = await import("./contents/engine");
    const id = await resolveHit(getState(), hit);
    if (!id || !nodeById(getState(), id)) {
      if (hit.webUrl) openAppLink(hit.webUrl);
      return;
    }
    setFind({ nodeId: id, hit, spot });
    setSelected([id]);
    setCursor(id);
    setFull({ ids: [id], id });
  };
  // Treffer aus Strg K an der Fundstelle (#246, contents/jump.ts): große Vorschau mit Fundstellen-Leiste, PDF auf der Seite
  const openHitSignal = useOpenHitSignal();
  useEffect(() => {
    if (!openHitSignal) return;
    const v = takeOpenHit();
    if (!v || !nodeById(getState(), v.nodeId)) return;
    setFind({ nodeId: v.nodeId, hit: v.hit, spot: v.spot });
    setSelected([v.nodeId]);
    setCursor(v.nodeId);
    setFull({ ids: [v.nodeId], id: v.nodeId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openHitSignal]);
  /** Dateispeicherort öffnen */
  const reveal = (node: FileNode) => {
    setFull(null);
    go({ kind: "folder", rootId: node.rootId, folderId: node.parentId }, { select: [node.id], reveal: true });
  };

  // ------------------------------------------------------------ Auswahl (gemeinsamer Baustein ui/selection.ts)
  const selectOnly = (id: ID | null) => {
    // einzelne Auswahl (Klick, Pfeiltasten): Vorschau wie gewohnt
    setPeekHeld(false);
    setSelected(id ? [id] : []);
    setAnchor(id);
    setCursor(id);
  };
  const selection = (): Selection => ({ ids: selected, anchor, cursor });
  const applySelection = (next: Selection) => {
    setSelected(next.ids);
    setAnchor(next.anchor);
    setCursor(next.cursor);
  };
  const order = useMemo(() => items.filter((n) => n && !hiddenIds.has(n.id)).map((n) => n.id), [items, hiddenIds]);
  // Klickverhalten wie Explorer/Finder: Einfachklick wählt sofort aus (kein Warten auf einen Doppelklick),
  // Doppelklick öffnet, ein langsamer zweiter Klick auf den Namen der schon ausgewählten Datei benennt um.
  // Touch: Antippen öffnet, langes Drücken wählt aus (danach tippen = Auswahl umschalten) bzw. öffnet das Menü.
  const renameTimer = useRef<ReturnType<typeof setTimeout>>();
  const lastClick = useRef<{ id: ID; at: number }>({ id: "", at: 0 });
  const pointer = useRef<"mouse" | "touch" | "pen">("mouse");
  const press = useRef<{ id: ID; timer: ReturnType<typeof setTimeout>; x: number; y: number; long: boolean } | null>(null);
  const cancelSlowRename = () => clearTimeout(renameTimer.current);
  const touchLike = () => mobile || pointer.current === "touch";
  const longPress = (node: FileNode, row: HTMLElement) => {
    if (!press.current) return;
    clearTimeout(press.current.timer);
    press.current.long = true;
    navigator.vibrate?.(10);
    if (selSet.has(node.id)) {
      menu.openBelow(row, () => itemEntries(node));
      swallowReleaseClick();
    } else toggleOne(node);
  };
  const onItemPointerDown = (e: ReactPointerEvent, node: FileNode) => {
    pointer.current = e.pointerType === "touch" ? "touch" : e.pointerType === "pen" ? "pen" : "mouse";
    if (e.pointerType !== "touch" || renaming) return;
    if (press.current) clearTimeout(press.current.timer);
    const row = e.currentTarget as HTMLElement;
    const timer = setTimeout(() => longPress(node, row), LONG_PRESS_MS);
    press.current = { id: node.id, timer, x: e.clientX, y: e.clientY, long: false };
    const move = (ev: PointerEvent) => {
      if (press.current && Math.hypot(ev.clientX - press.current.x, ev.clientY - press.current.y) > 10) clearTimeout(press.current.timer);
    };
    const end = () => {
      if (press.current) clearTimeout(press.current.timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const onItemClick = (e: ReactMouseEvent, node: FileNode, listOrder?: ID[], listAnchor?: ID) => {
    e.stopPropagation();
    cancelSlowRename();
    if (renaming) return;
    if (press.current?.long) {
      // langes Drücken hat schon ausgewählt bzw. das Menü geöffnet
      press.current = null;
      return;
    }
    press.current = null;
    const mods = modsOf(e);
    if (touchLike() && !hasMods(mods)) {
      if (!selected.length) return open(node);
      return toggleOne(node);
    }
    const now = Date.now();
    const prev = lastClick.current;
    lastClick.current = { id: node.id, at: now };
    if (hasMods(mods)) {
      // Mehrfachauswahl mit Strg/Umschalt öffnet die Vorschau nicht (Explorer; Rückmeldung 26.11.: ein Klick mit Strg
      // auf eine Datei darf keine Vorschau öffnen); war sie schon offen, bleibt sie
      if (!peekReady) setPeekHeld(true);
      // sehr große Ordner (IndexList) geben ihre eigene Reihenfolge und ihren Anker mit
      applySelection(clickSelect(selection(), node.id, listOrder ?? order, mods, listAnchor));
    } else {
      const alreadyOnly = selected.length === 1 && selected[0] === node.id;
      const onName = !!(e.target as HTMLElement).closest(".fx-name");
      if (alreadyOnly && onName && e.detail === 1 && !(prev.id === node.id && now - prev.at < 600) && !isVirtual(node.id) && !node.trashedAt && !parseZipNodeId(node.id))
        renameTimer.current = setTimeout(() => startRename(node), 520);
      selectOnly(node.id);
    }
  };
  const onItemDoubleClick = (node: FileNode) => {
    cancelSlowRename();
    if (renaming || touchLike()) return;
    open(node);
  };
  useEffect(() => cancelSlowRename, [loc]);
  const toggleOne = (node: FileNode) => {
    // Häkchen = Mehrfachauswahl: Vorschau nicht erst öffnen
    if (!peekReady) setPeekHeld(true);
    setSelected((sel) => (sel.includes(node.id) ? sel.filter((x) => x !== node.id) : [...sel, node.id]));
    setAnchor(node.id);
    setCursor(node.id);
  };

  useEffect(() => {
    if (cursor) listRef.current?.querySelector(`[data-id="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  // ------------------------------------------------------------ Befehle
  const real = (nodes: FileNode[]) => nodes.filter((n) => !isVirtual(n.id));

  /** Was sich umbenennen lässt (keine Archivinhalte, nichts im Papierkorb, keine Bereichswurzeln) */
  const renamable = (n: FileNode) => !isVirtual(n.id) && !n.trashedAt && !parseZipNodeId(n.id);
  const startRename = (node: FileNode) => {
    if (!renamable(node)) return;
    // Explorer: F2 auf einer Auswahl benennt alle um („Name (1)“, „Name (2)“ …), die Auswahl bleibt
    const group = selSet.has(node.id) ? order.filter((id) => selSet.has(id)).map(nodeOf).filter((n): n is FileNode => !!n && renamable(n)) : [];
    if (group.length > 1) {
      setRenaming({ id: node.id, attempt: Date.now(), many: [node.id, ...group.map((n) => n.id).filter((id) => id !== node.id)] });
      return;
    }
    selectOnly(node.id);
    setRenaming({ id: node.id, attempt: Date.now() });
  };
  const commitRename = (node: FileNode, name: string | null) => {
    const many = renaming?.many;
    if (many && name !== null && name.trim()) {
      // i18n-ignore (Protokoll): nur Anzahlen
      appLog("info", "files", `Umbenennen mehrerer: ${many.length} Einträge, Name ${name.trim() === node.name ? "unverändert" : "neu"}`);
      let result: ReturnType<typeof renameMany> = { error: "" };
      mutate(tr("files.renamed"), (d) => {
        result = renameMany(d, many, name);
      });
      if ("error" in result) {
        toast(result.error);
        setRenaming({ ...renaming!, attempt: Date.now() });
        return;
      }
      setRenaming(null);
      toast(tr("auswahl.renamedMany", { count: many.length }), { label: tr("common.undo"), run: undoThis() });
      listRef.current?.focus({ preventScroll: true });
      return;
    }
    if (name === null || name.trim() === node.name) {
      setRenaming(null);
      listRef.current?.focus({ preventScroll: true });
      return;
    }
    const err = validateName(name) ?? (childrenOf(s, node.rootId, node.parentId).some((f) => f.id !== node.id && f.name.toLowerCase() === name.trim().toLowerCase()) ? tr("files.alreadyExistsInThisFolder2", { trim: name.trim() }) : null);
    if (err) {
      toast(err);
      setRenaming({ id: node.id, attempt: Date.now() });
      return;
    }
    const apply = () => {
      mutate(tr("files.renamed"), (d) => {
        renameNode(d, node.id, name);
      });
      listRef.current?.focus({ preventScroll: true });
    };
    setRenaming(null);
    // Endung geändert (auch weg oder neu): erst fragen wie der Explorer; „Nein“ lässt den alten Namen
    if (node.kind === "file" && extOf(name.trim()) !== extOf(node.name)) {
      confirmAction(tr("files.changeExtension"), tr("common.yes"), apply, {
        body: `${node.name} → ${name.trim()}`,
        cancel: tr("common.no"),
        onCancel: () => listRef.current?.focus({ preventScroll: true }),
      });
      return;
    }
    apply();
  };

  const newFolder = (target = currentTarget) => {
    if (!target) return;
    let id = "";
    mutate(tr("common.newFolder"), (d) => {
      id = createFolder(d, target.rootId, target.parentId).id;
    });
    if (sameTarget(target)) {
      setQuery("");
      if (mobile) zeigeErgebnis([id]);
      else selectOnly(id);
      setRenaming({ id, attempt: Date.now() });
    }
  };
  const NEW_FILES: { label: string; icon: ReactNode; name: string; content: FileContent }[] = [
    { label: tr("files.textDocument"), icon: <FileText size={16} />, name: tr("files.newTextDocumentTxt"), content: { type: "text", text: "" } },
    { label: tr("files.csvSpreadsheet"), icon: <Sheet size={16} />, name: tr("files.newSpreadsheetCsv"), content: { type: "text", text: tr("files.pointEastingNorthingHeight") } },
    { label: tr("files.wordDocument"), icon: <FileText size={16} />, name: tr("files.newWordDocumentDocx"), content: { type: "generated", preview: "doc", seed: 0, title: tr("files.newWordDocument") } },
    { label: tr("files.excelWorkbook"), icon: <FileSpreadsheet size={16} />, name: tr("files.newExcelWorkbookXlsx"), content: { type: "generated", preview: "sheet", seed: 0, title: tr("files.newWorkbook") } },
  ];
  const newFile = (spec: (typeof NEW_FILES)[number], target = currentTarget) => {
    if (!target) return;
    let id = "";
    mutate(tr("files.new", { label: spec.label }), (d) => {
      id = createFile(d, { rootId: target.rootId, parentId: target.parentId, name: spec.name, content: spec.content }).id;
    });
    if (sameTarget(target)) {
      setQuery("");
      if (mobile) zeigeErgebnis([id]);
      else selectOnly(id);
      setRenaming({ id, attempt: Date.now() });
    }
  };
  const sameTarget = (t: Target) => loc.kind === "folder" && loc.rootId === t.rootId && loc.folderId === t.parentId;
  const targetName = (t: Target) => (t.parentId ? nodeById(s, t.parentId)?.name ?? "" : rootName(rootById(s, t.rootId)));

  /** Nach dem Löschen steht die Auswahl auf dem nächsten Eintrag (Explorer), sonst auf dem vorigen */
  const selectAfter = (gone: ID[]) => {
    const set = new Set(gone);
    const at = order.findIndex((x) => set.has(x));
    const rest = order.filter((x) => !set.has(x));
    selectOnly(at < 0 ? null : (rest[Math.min(at, rest.length - 1)] ?? null));
  };
  const trash = (nodes: FileNode[]) => {
    const ids = real(nodes).filter((n) => !n.trashedAt).map((n) => n.id);
    if (!ids.length) return;
    // leerer Ordner wie im Explorer ohne Rückfrage – aber nicht als bestätigt: die Platte prüft selbst, ob er leer ist
    const run = (asked: boolean, forGood = false) => {
      allowDelete(asked ? ids : ids.filter((id) => nodeOf(id)?.kind === "file"), forGood);
      mutate(forGood ? tr("common.permanentlyDeleted") : ids.length === 1 ? tr("files.moveToTrash") : tr("files.moveItemsToTrash", { count: ids.length }), (d) => trashNodes(d, ids));
      selectAfter(ids);
      // ohne Papierkorb gibt es keinen Rückweg
      if (forGood) return toast(tr("common.permanentlyDeleted"));
      toast(ids.length === 1 ? tr("files.movedToTrash", { name: nodeOf(ids[0]!)?.name }) : tr("files.itemsMovedToTrash", { count: ids.length }), { label: tr("common.undo"), run: undoThis() });
    };
    // Kein Papierkorb (USB-Stick, Netzlaufwerk, Freigabe): wie der Explorer immer erst fragen, dann endgültig. Rust prüft
    // selbst noch einmal (fsops.rs `has_bin`) und löscht ohne „Endgültig löschen“ dort nichts.
    const noBin = (n: FileNode | undefined) => {
      const r = n && rootById(s, n.rootId);
      return !!r && hasLocalFiles(r.id) && ((!!r.drive && r.drive.kind !== "fixed") || r.storage?.kind === "network" || /^\\\\/.test(nodeLocalPath(n!) ?? ""));
    };
    const onNoBin = ids.map((id) => nodeOf(id)).find(noBin);
    const stick = onNoBin && rootById(s, onNoBin.rootId);
    if (stick)
      return confirmAction(ids.length === 1 ? tr("files.permanentlyDelete", { name: nodeOf(ids[0]!)?.name }) : tr("files.permanentlyDeleteItems", { count: ids.length }), tr("common.deletePermanently"), () => run(true, true), { danger: true, body: tr("drives.noRecycleBin", { name: rootName(stick) }) });
    // Ordner mit (unbekanntem) Inhalt und größere Mengen nur nach Rückfrage (domain/delete-guard)
    const list = ids.map((id) => nodeOf(id)).filter((n): n is FileNode => !!n);
    const contentKnown = (n: Pick<FileNode, "id" | "rootId">) => (hasLocalFiles(n.rootId) ? isLocalListed(n.rootId, n.id) : !nodeOf(n.id)?.graph);
    if (list.length === ids.length && deleteWithoutAsking(s, list, contentKnown)) return run(false);
    confirmAction(ids.length === 1 ? tr("files.trashAsk", { name: nodeOf(ids[0]!)?.name }) : tr("files.trashItemsAsk", { count: ids.length }), tr("files.moveToTrash"), () => run(true), { danger: true });
  };
  const purge = (nodes: FileNode[]) => {
    const ids = real(nodes).map((n) => n.id);
    if (!ids.length) return;
    confirmAction(ids.length === 1 ? tr("files.permanentlyDelete", { name: nodeOf(ids[0]!)?.name }) : tr("files.permanentlyDeleteItems", { count: ids.length }), tr("common.deletePermanently"), () => {
      allowDelete(ids);
      let keys: string[] = [];
      mutate(tr("common.permanentlyDeleted"), (d) => {
        keys = purgeNodes(d, ids);
      });
      void deleteBlobs(keys);
      selectAfter(ids);
    }, { danger: true, body: tr("files.contentsAreRemovedFromStorage") });
  };
  const restore = (nodes: FileNode[]) => {
    const ids = nodes.filter((n) => n.trashedAt).map((n) => n.id);
    if (!ids.length) return;
    mutate(tr("common.restored"), (d) => restoreNodes(d, ids));
    selectAfter(ids);
    toast(ids.length === 1 ? tr("files.restored", { name: nodeOf(ids[0]!)?.name }) : tr("files.itemsRestored", { count: ids.length }));
  };
  const clearTrash = () => {
    const count = trashOf(s, rootIds).length;
    if (!count) return;
    confirmAction(tr("files.emptyTrashItems", { count }), tr("files.emptyTrash"), () => {
      allowDelete(trashOf(getState(), rootIds).map((f) => f.id));
      let keys: string[] = [];
      mutate(tr("files.trashEmptied"), (d) => {
        keys = emptyTrash(d, rootIds);
      });
      void deleteBlobs(keys);
    }, { danger: true });
  };

  // Im Explorer kopiert, seit hier kopiert wurde: Strg V gehört dem Explorer-Inhalt
  useEffect(() => onForeignCopy(() => setClipboard(null)), []);
  const toClipboard = (mode: "copy" | "cut", nodes: FileNode[]) => {
    const ids = real(nodes).filter((n) => !n.trashedAt).map((n) => n.id);
    if (!ids.length) return;
    setClipboard({ mode, ids });
    const clipNodes = ids.map((id) => nodeById(s, id)!).filter(Boolean);
    const written = publishClip("file", mode, ids, { label: ids.length === 1 ? tr("common.file") : tr("files.items2", { count: ids.length }), text: clipNodes.map((n) => displayPath(s, n, n.rootId)).join("\n") });
    // Windows-App: auch als Dateien für den Explorer (Strg V dort fügt eine Kopie ein)
    void copyFilesOut(clipNodes, written);
  };

  /** Kopieren/Verschieben mit Kollisionsdialog */
  const transfer = (ids: ID[], target: Target, mode: "move" | "copy", after?: () => void) => {
    // Lokale Ablage: erst Ziel und gleichnamige Ordner (werden zusammengeführt) einlesen, sonst sähe der Kollisionsdialog
    // vorhandene Dateien nicht und nicht Eingelesenes bliebe still in der Quelle (platform/filesync listForTransfer;
    // überschrieben würde trotzdem nie: Rust kopiert nur auf freie Namen, löscht Ordner unbestätigt nur leer)
    const s0 = getState();
    if (opensLocally(target.rootId) || ids.some((id) => { const n = nodeById(s0, id); return !!n && opensLocally(n.rootId); })) {
      void listForTransfer(ids, target, mode).then(() => transferNow(ids, target, mode, after));
      return;
    }
    transferNow(ids, target, mode, after);
  };
  const transferNow = (ids: ID[], target: Target, mode: "move" | "copy", after?: () => void) => {
    const s = getState();
    const clean = ids.filter((id) => !isVirtual(id) && nodeById(s, id));
    if (!clean.length) return;
    if (!canTransfer(s, clean, target, mode)) {
      if (clean.some((id) => id === target.parentId || ancestorsOf(s, nodeById(s, target.parentId) ?? ({} as FileNode)).some((a) => a.id === id))) toast(tr("files.theDestinationFolderIsInside"));
      return;
    }
    if (mode === "move" && nurKopieren(s, clean, target)) return toast(`${tr("sync.notMoved")} · ${tr("sync.onlyCopyBetweenStorages")}`);
    const run = (r: Resolution) => {
      let result: ID[] = [];
      const daneben = mode === "copy" && r === "replace" ? bleibtDaneben(s, clean, target) : undefined;
      mutate(mode === "move" ? tr("files.moved") : tr("files.copied"), (d) => {
        // aus Downloads in ein Projekt kopiert: einsortiert (domain/downloads-edit.ts)
        result = transferSorting(d, clean, target, mode, r);
      });
      after?.();
      setDialog(null);
      if (sameTarget(target)) {
        zeigeErgebnis(result);
      } else setSelected((sel) => (mode === "move" ? sel.filter((x) => !clean.includes(x)) : sel));
      // Man bleibt, wo man ist (Rückmeldung 20.11.); wer hinein will, wechselt über den Knopf. Wer per Verweilen schon
      // hineingewechselt ist, steht dort bereits (sameTarget) und bekommt nur Rückgängig.
      const into = !sameTarget(target) ? { label: tr("files.goTo", { name: targetName(target) }), run: () => goRef.current({ kind: "folder", rootId: target.rootId, folderId: target.parentId }) } : undefined;
      if (result.length) toast(tr("files.to", { value: tr("files.items2", { count: result.length }), value2: mode === "move" ? tr("files.moved2") : tr("common.copied"), targetName: targetName(target) }), { label: tr("common.undo"), run: undoThis() }, into);
      if (daneben) toast(tr("platform.savedUnderOtherName", daneben));
    };
    const conflicts = findConflicts(s, clean, target);
    if (conflicts.length) setDialog({ type: "conflict", names: conflicts.map((c) => c.source.name), mode, targetName: targetName(target), run });
    else run("keep-both");
  };
  const paste = (target = currentTarget) => {
    const c = getClipboard();
    // Geräteansicht: auf das Gerät kopieren (Ausschneiden kopiert dort auch, die Quelle bleibt)
    if (c && loc.kind === "device") return void copyToDevice(c.ids);
    if (!c || !target) return;
    transfer(c.ids, target, c.mode === "cut" ? "move" : "copy", c.mode === "cut" ? () => setClipboard(null) : undefined);
  };
  const duplicate = (nodes: FileNode[]) => {
    const ids = real(nodes).map((n) => n.id);
    if (!ids.length) return;
    let result: ID[] = [];
    mutate(tr("files.duplicated"), (d) => {
      result = duplicateNodes(d, ids);
    });
    if (mobile) zeigeErgebnis(result);
    else setSelected(result);
  };
  const favorite = (nodes: FileNode[], fav: boolean) => {
    const ids = real(nodes).map((n) => n.id);
    mutate(fav ? tr("files.pinnedToQuickAccess") : tr("files.unpinnedFromQuickAccess"), (d) => setFavorite(d, ids, fav));
    if (fav) setExpanded((e) => new Set([...e, "quick"]));
  };
  const copyText = (text: string, msg: string) => {
    navigator.clipboard?.writeText(text).then(
      () => toast(msg),
      () => toast(tr("common.clipboardNotAvailable")),
    );
  };
  // dazu Unterordner-Sync und der Rückgriff der Unternehmensablage auf die Hauptablage (platform/localfs.ts)
  const localOf = (r: FileRoot) => {
    if (!device) return null;
    const direct = localPathOf(s, r.id, device.id);
    if (direct || isMobileDevice(device)) return direct;
    const path = rootLocalPath(r, device);
    return path ? { path, source: "sync" as const } : null;
  };
  const storageUrlOf = (r: FileRoot) => r.storage!.url + (r.storage!.path ? `/${r.storage!.path.split("/").map(encodeURIComponent).join("/")}` : "");
  /** Dezent: lokal synchronisiert (Desktop) bzw. online (mobil); Klick kopiert den Pfad oder öffnet den Ort */
  const syncStatus = (root: FileRoot) => {
    // Laufwerk: Pfad auf diesem Gerät, Klick kopiert ihn
    if (root.drive) {
      const path = root.localPaths?.[platform.info.deviceId] ?? root.location;
      return path ? (
        <button type="button" className="fx-status-loc" onClick={() => copyText(path, tr("common.pathCopied"))}>
          <HardDrive size={13} />
          <span className="app-ellipsis">{path}</span>
        </button>
      ) : null;
    }
    if (mobile)
      return (
        <button type="button" className="fx-status-loc is-mobile" onClick={() => openAppLink(root.storage ? storageUrlOf(root) : rootWebUrl(s, root))}>
          <Cloud size={13} />
          <span>{root.kind === "personal" ? "OneDrive" : "SharePoint"}</span>
        </button>
      );
    const local = localOf(root);
    const state = syncState(device, root.storage);
    if (local)
      return (
        <button type="button" className="fx-status-loc is-synced" onClick={() => copyText(local.path, tr("common.pathCopied"))} data-tip={tr("files.synced", { value: root.location ?? "" })}>
          <CircleCheck size={13} />
          <span className="app-ellipsis">{local.path}</span>
        </button>
      );
    if (root.storage && device && !isMobileDevice(device) && state === "missing")
      return (
        <button type="button" className="fx-status-loc is-missing" onClick={() => openAppLink(oneDriveSyncUrl(root.storage!))} data-tip={root.location}>
          <CloudOff size={13} />
          <span>{tr("common.sync")}</span>
        </button>
      );
    return root.location ? (
      <button type="button" className="fx-status-loc" onClick={() => openAppLink(root.storage ? storageUrlOf(root) : rootWebUrl(s, root))} data-tip={root.kind === "personal" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")}>
        <Cloud size={13} />
        <span className="app-ellipsis">{root.location}</span>
      </button>
    ) : null;
  };
  /** Dasselbe als Menüeinträge (Leerraum und „…“): Schliff hat keine Statuszeile mehr, die Sync-Aktionen bleiben hier */
  const syncEntries = (root: FileRoot, folder: FileNode | null): MenuEntry[] => {
    if (mobile) return [];
    // lokal vorhanden: „Pfad kopieren“ darüber liefert schon den lokalen Pfad (mit Hinweis „synchronisiert“)
    if (localOf(root)) return [];
    if (root.storage && device && !isMobileDevice(device) && syncState(device, root.storage) === "missing")
      return [{ label: tr("files.syncWithOnedrive"), icon: <CloudOff size={16} />, hint: "↗", onSelect: () => openAppLink(oneDriveSyncUrl(root.storage!)) }];
    return [];
  };
  // geräteübergreifend (domain/object-link.ts): Datei über Microsoft 365 bzw. Pfad im Projektordner, sonst der Reiter
  const linkFor = (node: FileNode) => {
    const pid = rootById(s, node.rootId)?.projectId ?? null;
    return (!isVirtual(node.id) && fileLink(s, node)) || viewLink(s, pid, node.rootId === COMPANY_ROOT ? "company" : "personal", "files");
  };
  const download = async (nodes: FileNode[]) => {
    if (!nodes.length) return;
    const expanded = nodes.flatMap((n) => (isVirtual(n.id) ? childrenOf(s, n.rootId, null) : [n]));
    const zip = nodes.length > 1 || nodes[0]!.kind === "folder";
    if (zip) toast(tr("files.creatingZip"));
    try {
      await downloadNodes(s, expanded, nodes.length === 1 ? `${nodes[0]!.name}.zip` : undefined);
    } catch (err) {
      // abgebrochen: kein Fehler
      if (isCanceled(err)) return;
      meldeFehler(err, { key: "dateien:download", bereich: "dateien", was: tr("files.downloadFailed"), erneut: () => download(nodes), laut: true });
    }
  };
  const sendByMail = (nodes: FileNode[]) => {
    const files = real(nodes).filter((n) => n.kind === "file");
    if (!files.length) return;
    void nodesToAttachments(files).then((attachments) => attachments.length && requestCompose({ subject: files.length === 1 ? files[0]!.name : tr("common.files2", { count: files.length }), attachments, projectId: rootById(s, files[0]!.rootId)?.projectId ?? null }));
    navigate({ tab: "mail", item: null });
  };
  /** Anhang-Inhalt gleich laden lassen, dann öffnen wie jede Datei (true = geöffnet) */
  const openWhenFilled = async (id: ID): Promise<boolean> => {
    await (await import("../../graph/boot")).graphSync()?.fillAttachmentsNow?.();
    const fresh = nodeById(getState(), id);
    if (!fresh?.content || fresh.trashedAt) return false;
    if (opensLocally(fresh.rootId) && !mobile) await openOnDesktop(fresh, quickLook);
    else quickLook(fresh);
    return true;
  };
  const jumpToMail = (node: FileNode) => {
    const mail = s.mails.find((m) => m.id === node.sourceMailId);
    if (!mail) return toast(tr("common.emailNoLongerExists"));
    navigate({ projectId: rootById(s, node.rootId)?.projectId ?? s.conversations[mail.conversationId] ?? null, tab: "mail", item: mail.id });
  };

  // ------------------------------------------------------------ Hochladen
  const upload = async (incoming: Incoming[], target: Target | null, quelle: "ziehen" | "einfuegen" | "auswahl" = "auswahl") => {
    // je Vorgang ein eigener Eintrag (#305: sonst „Hochladen fehlgeschlagen (2)“ für zwei verschiedene Vorgänge)
    const key = uploadKey();
    if (!incoming.length || !target) return;
    const n = incoming.filter((i) => !i.path.endsWith("/")).length;
    // Eintrag in den Aktivitäten mit Fortschritt an den Zeilen (#296): Einlesen und Schreiben in den Ordner zählen
    // mit; statt „hochgeladen“ vorab (stimmte nie: erst danach schreibt der Abgleich, dann lädt OneDrive hoch)
    const progress = await startImportFor(incoming, target, targetName(target));
    let prepared: Prepared[];
    try {
      const some = await prepareSome(incoming, progress);
      prepared = some.prepared;
      if (progress.canceled) return progress.stop();
      if (some.failed.length) {
        // nicht lesbare Teile beim Namen nennen, der Rest wird trotzdem angelegt
        const names = unreadableNames(some.failed);
        // genau eine Meldung (Wache 00:40): nichts anzulegen → nur der Fehler in den Aktivitäten, sonst nur der Hinweis
        // „Ordner bitte hineinziehen statt einfügen“ nur beim Einfügen (#305): beim Ziehen stimmt der Rat nicht
        const warum = tr(quelle === "einfuegen" ? "files.uploadUnreadable" : "files.notReadable", { names });
        if (!somethingToCreate(prepared)) return progress.stop(new Error(warum));
        meldeFehler(some.failed[0]!.error, { key, bereich: "dateien", was: tr("files.uploadFailed"), warum, wer: "du", erneut: () => upload(incoming, target, quelle), laut: true });
      }
    } catch (err) {
      progress.stop(err);
      meldeFehler(err, { key, bereich: "dateien", was: tr("files.uploadFailed"), erneut: () => upload(incoming, target, quelle), laut: true });
      return;
    }
    let started = false;
    const run = (r: Resolution) => {
      started = true;
      let tops: ID[] = [];
      const made = new Map<ID, { top: ID; size: number }>();
      mutate(n === 1 ? tr("files.uploaded") : tr("files.filesUploaded", { count: n }), (d) => {
        tops = importPrepared(d, prepared, target, r, made);
      });
      setDialog(null);
      if (sameTarget(target)) {
        setQuery("");
        zeigeErgebnis(tops);
      }
      void finishImport(progress, made, target);
    };
    // gleichnamige Ordner werden zusammengeführt (upload.ts): gefragt wird nur nach gleichnamigen Dateien darin – auf
    // einer lokalen Ablage die beteiligten Ordner vorher einlesen
    await listForUpload(target, prepared.map((p) => p.path));
    const clashes = uploadClashes(getState(), prepared.map((p) => p.path), target);
    if (clashes.length) setDialog({ type: "conflict", names: clashes, mode: "upload", targetName: targetName(target), run, onClose: () => !started && progress.stop() });
    else run("keep-both");
  };
  /** Vorbereitete Inhalte (z. B. aus einem Archiv) anlegen; bei gleichen Namen erst fragen */
  const importWithDialog = (prepared: Prepared[], target: Target, label: string, done: (tops: ID[]) => string) => {
    const run = (r: Resolution) => {
      let tops: ID[] = [];
      mutate(label, (d) => {
        tops = importPrepared(d, prepared, target, r);
      });
      setDialog(null);
      if (sameTarget(target)) {
        setQuery("");
        zeigeErgebnis(tops);
      }
      toast(done(tops), { label: tr("common.undo"), run: undoThis() });
    };
    const clashes = uploadClashes(getState(), prepared.map((p) => p.path), target);
    if (clashes.length) setDialog({ type: "conflict", names: clashes, mode: "extract", targetName: targetName(target), run });
    else run("keep-both");
  };

  // ------------------------------------------------------------ ZIP
  const parentTarget = (n: FileNode): Target => ({ rootId: n.rootId, parentId: n.parentId });
  /** Auswahl als ZIP im Ordner der Elemente ablegen */
  const compress = async (nodes: FileNode[]) => {
    const list = real(nodes).filter((n) => !n.trashedAt);
    if (!list.length) return;
    const target = loc.kind === "folder" && list.every((n) => n.rootId === loc.rootId && n.parentId === loc.folderId) ? { rootId: loc.rootId, parentId: loc.folderId } : parentTarget(list[0]!);
    const folderName = target.parentId ? nodeById(s, target.parentId)?.name ?? null : rootName(rootById(s, target.rootId));
    if (list.length > 3 || list.some((n) => n.kind === "folder")) toast(tr("files.compressing"));
    try {
      const id = await compressNodes(s, list, target, folderName);
      if (sameTarget(target)) {
        setQuery("");
        selectOnly(id);
      }
      toast(tr("files.created", { value: nodeById(getState(), id)?.name ?? tr("common.archive") }), { label: tr("common.undo"), run: undoThis() });
    } catch (err) {
      meldeFehler(err, { key: "dateien:zip", bereich: "dateien", was: tr("files.compressionFailed"), erneut: () => compress(nodes), laut: true });
    }
  };
  /**
   * Entpacken: `into` = neuer Ordner (Name des Archivs), sonst direkt ins Ziel. `paths`/`strip`: nur diese Einträge,
   * Präfix abgeschnitten (Einzeldatei aus einem Unterordner landet direkt im Ziel).
   */
  const extract = async (zip: FileNode, target: Target, opts: { paths?: string[]; strip?: string; into?: boolean } = {}) => {
    const data = await readZip(zip);
    if (!data) return toast(tr("files.canTReadArchive"));
    let strip = opts.strip;
    let into: string | undefined;
    if (opts.into) {
      into = extractFolderName(getState(), target.rootId, target.parentId, zip.name);
      // „Plan.zip“ mit einem einzigen Ordner „Plan/“ nicht doppelt verschachteln
      const top = singleTopFolder(data.entries);
      if (!opts.paths && top && top.replace(/\/$/, "").toLowerCase() === zip.name.replace(/\.zip$/i, "").toLowerCase()) strip = top;
    }
    try {
      const prepared = await zipPrepared(data.bytes, { paths: opts.paths, strip, into });
      const n = prepared.filter((p) => p.name).length;
      importWithDialog(prepared, target, tr("files.extracted", { name: zip.name }), () => tr("files.extractedTo", { value: n === 1 ? `„${prepared.find((p) => p.name)?.name}“` : tr("files.files2", { count: n }), value2: into ?? targetName(target) }));
    } catch (err) {
      meldeFehler(err, { key: "dateien:entpacken", bereich: "dateien", was: tr("files.extractionFailed"), erneut: () => extract(zip, target, opts), laut: true });
    }
  };
  /** Datei im Archiv ansehen (Vollansicht, nur lesend) */
  const [zipView, setZipView] = useState<FileNode | null>(null);
  const previewZipEntry = (fileId: ID, path: string) => {
    const hit = items.find((n) => n.id === `@zip:${fileId}:${path}`);
    if (hit) setZipView(hit);
  };
  const closeZipView = () => {
    setZipView(null);
    requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
  };
  const downloadFromZip = async (zip: FileNode, paths: string[]) => {
    const data = await readZip(zip);
    if (!data) return toast(tr("files.canTReadArchive"));
    if (paths.length === 1 && !paths[0]!.endsWith("/")) {
      const blob = zipFileBlob(data.bytes, paths[0]!);
      if (blob) saveBlob(blob, paths[0]!.split("/").pop()!);
      return;
    }
    const strip = loc.kind === "zip" ? loc.dir : "";
    saveBlob(new Blob([zipBuild(zipExtract(data.bytes, paths, strip)) as BlobPart], { type: "application/zip" }), paths.length === 1 ? `${paths[0]!.replace(/\/$/, "").split("/").pop()}.zip` : `${tr("files.selectionZip")}.zip`);
  };
  const zipActions: ZipActions = {
    open: (zip, dir = "") => {
      setFull(null);
      go({ kind: "zip", fileId: zip.id, dir });
    },
    extract: (zip, paths) => {
      const strip = paths?.length === 1 ? paths[0]!.slice(0, paths[0]!.replace(/\/$/, "").lastIndexOf("/") + 1) : undefined;
      void extract(zip, parentTarget(zip), paths ? { paths, strip } : { into: true });
    },
    download: (zip, path) => void downloadFromZip(zip, [path]),
  };

  // ------------------------------------------------------------ Tragbare Geräte (MTP, platform/devices.ts)
  const deviceName = loc.kind === "device" ? loc.name : "";
  /** Datei vom Gerät öffnen: als Zwischendatei im Standardprogramm (wie der Explorer) */
  const openDeviceFile = (entry: DeviceEntry) => {
    const api = platform.devices;
    if (!api?.open || loc.kind !== "device") return;
    toast(tr("drives.copyingFrom", { name: deviceName }));
    api.open(loc.device, [...devicePath, entry.key], { modified: entry.modified, size: entry.size }).catch((err: unknown) => meldeFehler(err, { key: "dateien:geraet", bereich: "dateien", was: deviceCopyText(deviceName, err), laut: true }));
  };
  /** Vom Gerät in einen Ordner der App: Desktop kopiert Rust (nie überschreiben), die Web-Vorschau legt Beispieldaten an */
  const copyFromDevice = async (items: DeviceItem[], target: Target) => {
    const api = platform.devices;
    if (!api || !items.length) return;
    const device = items[0]!.device;
    const name = targetName(target);
    appLog("info", "devices", `copy out: ${items.length} entries`); // i18n-ignore (Protokoll)
    try {
      // Ordner vom Gerät in eine Ablage, die der OneDrive-Client führt: neue Ordner online zuerst (#346) – einlesen statt
      // über Rust auf die Platte kopieren
      if (api.copyOut && !(api.read && items.some((i) => i.folder) && ordnerOnlineZuerst(target.rootId))) {
        const dest = targetDirPath(target.rootId, target.parentId);
        if (!dest) throw new Error("no local folder"); // i18n-ignore (Protokoll)
        // Eintrag in den Aktivitäten mit Abschluss bzw. Fehler (#296); die Bytes meldet das Gerät nicht, der Balken läuft
        const { startTransfer } = await import("../../platform/transfers");
        const entry = startTransfer({ name: tr("drives.copyingTo", { target: name }), kind: "copy" });
        try {
          await api.copyOut(device, items.map((i) => i.path), dest);
        } catch (err) {
          entry.fail(err);
          throw err;
        }
        entry.done();
        await rescanFolder(target.rootId, target.parentId);
        toast(tr("drives.copiedTo", { target: name }));
        return;
      }
      const read = api.read;
      if (!read) return;
      const prepared: Prepared[] = [];
      const walk = async (list: { path: string[]; name: string; folder: boolean; modified?: number }[], prefix: string) => {
        for (const e of list) {
          if (e.folder) {
            prepared.push({ path: `${prefix}${e.name}/`, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });
            const kids = await api.children(device, e.path);
            await walk(kids.map((k) => ({ path: [...e.path, k.key], name: k.name, folder: k.folder, modified: k.modified })), `${prefix}${e.name}/`);
            continue;
          }
          const data = await read(device, e.path);
          const mime = mimeFor(e.name);
          prepared.push({ path: prefix + e.name, name: e.name, size: data.length, mime, modified: new Date(e.modified ?? Date.now()).toISOString(), content: await storedBytes(data, isTextLike(e.name, mime), mime) });
        }
      };
      await walk(items, "");
      importWithDialog(prepared, target, tr("drives.copiedTo", { target: name }), () => tr("drives.copiedTo", { target: name }));
    } catch (err) {
      appLog("warn", "devices", `copy out failed: ${err instanceof Error ? err.message.slice(0, 60) : "?"}`); // i18n-ignore (Protokoll; Schritt und HRESULT, keine Namen)
      meldeFehler(err, { key: "dateien:geraet", bereich: "dateien", was: deviceCopyText(deviceName, err), erneut: () => copyFromDevice(items, target), laut: true });
    }
  };
  /** Dateien der App auf das Gerät (in den gezeigten Ordner bzw. einen Ordner darin); nie überschreiben */
  const copyToDevice = async (ids: ID[], into?: DeviceEntry) => {
    const api = platform.devices;
    if (!api || loc.kind !== "device") return;
    const device = loc.device;
    const folder = into?.folder ? [...devicePath, into.key] : devicePath;
    if (!folder.length) return;
    const nodes = ids.map(nodeOf).filter((n): n is FileNode => !!n && !isVirtual(n.id) && !n.trashedAt);
    if (!nodes.length) return;
    appLog("info", "devices", `copy in: ${nodes.length} entries`); // i18n-ignore (Protokoll)
    try {
      if (api.copyIn) {
        await settled();
        const paths = nodes.map(nodeLocalPath).filter((p): p is string => !!p);
        if (paths.length < nodes.length) toast(tr("drives.notHereSkipped", { count: nodes.length - paths.length }));
        if (!paths.length) return;
        await api.copyIn(paths, device, folder);
      } else if (api.put) await api.put(device, folder, nodes.filter((n) => n.kind === "file").map((n) => ({ name: n.name, size: n.size ?? 0 })));
      else return;
      deviceDir.reload();
      toast(tr("drives.copiedOnto", { target: into?.folder ? into.name : (loc.trail.at(-1)?.name ?? deviceName) }));
    } catch (err) {
      appLog("warn", "devices", `copy in failed: ${err instanceof Error ? err.message.slice(0, 60) : "?"}`); // i18n-ignore (Protokoll; Schritt und HRESULT, keine Namen)
      meldeFehler(err, { key: "dateien:geraet", bereich: "dateien", was: deviceCopyText(deviceName, err), erneut: () => copyToDevice(ids, into), laut: true });
    }
  };
  /** Ablegen in der Geräteansicht: nur Dateien der App, nicht in die oberste Ebene (dort liegen nur Speicher) */
  const deviceDropOk = (e: DragEvent, into?: DeviceEntry) =>
    loc.kind === "device" && (into?.folder || loc.trail.length > 0) && !e.dataTransfer.types.includes(DEVICE_DND) && (e.dataTransfer.types.includes(DND) || draggedFileIds().length > 0) && !!(platform.devices?.copyIn || platform.devices?.put);
  const deviceDrop = (e: DragEvent, into?: DeviceEntry) => {
    if (!deviceDropOk(e, into)) return;
    e.preventDefault();
    void copyToDevice(droppedIds(e), into);
  };
  const deviceEntryMenu = (node: FileNode, group: FileNode[]): MenuEntry[] => {
    const entries = group.map((n) => deviceEntries.get(n.id)).filter((x): x is DeviceEntry => !!x);
    const one = entries.length === 1 ? entries[0]! : null;
    const items = entries.map(deviceItem);
    return [
      { label: tr("common.open2"), icon: node.kind === "folder" ? <FolderOpen size={16} /> : <Eye size={16} />, shortcut: "Enter", disabled: !one || (!one.folder && !platform.devices?.open), onSelect: () => open(node) },
      "divider",
      { label: tr("drives.copyTo"), icon: <FolderInput size={16} />, opens: true, disabled: !entries.length, onSelect: () => setDialog({ type: "device-copy", items }) },
    ];
  };

  const pickUpload = (target = currentTarget, folder = false) => {
    if (!target) return;
    uploadTarget.current = target;
    (folder ? folderUploadRef : uploadRef).current?.click();
  };

  // Einfügen von Dateien aus dem Betriebssystem (Strg V mit Bildern/Dateien)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!paneHasFocus()) return;
      if (isTyping(e.target) || !e.clipboardData?.files.length || !currentTarget || dialog || full) return;
      if (!listRef.current?.closest(".fx")?.contains(document.activeElement) && document.activeElement !== document.body) return;
      e.preventDefault();
      // wie beim Ziehen über die Einträge: ein eingefügter Ordner kommt sonst als nicht lesbare leere „Datei“
      const target = currentTarget;
      void fromDataTransfer(e.clipboardData).then((list) => upload(list, target, "einfuegen"), () => upload(fromFileList(e.clipboardData!.files), target, "einfuegen"));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  // ------------------------------------------------------------ Drag & Drop
  // Von der anderen Seite (Hauptansicht ↔ Tab rechts) zählt wie von einem anderen Fenster: kopieren, Umschalt verschiebt
  // (Konzept 4.5). Die Seite des Ziehens merkt ui/dnd.ts beim Start.
  const paneId = usePane()?.id ?? null;
  const fromElsewhere = () => dragFromOtherWindow() || dragFromOtherPane(paneId);
  // Dateien aus einem anderen Fenster dieser App (Projekt-, Bereichs- oder Hauptfenster) zählen wie eigene
  const canDrop = (e: DragEvent) => e.dataTransfer.types.includes(DND) || e.dataTransfer.types.includes(DEVICE_DND) || e.dataTransfer.types.includes("Files") || (isForeignDrag(e.dataTransfer) && draggedFileIds().length > 0);
  /** Gezogene Dateien der Ablage (eigenes oder anderes Fenster); leer bei Dateien aus dem Betriebssystem */
  const droppedIds = (e: DragEvent): ID[] => {
    const own = e.dataTransfer.types.includes(DND) ? (JSON.parse(e.dataTransfer.getData(DND) || "[]") as ID[]) : [];
    return own.length ? own : draggedFileIds();
  };
  /**
   * Über einem Ziel: im selben Fenster wie der Explorer (dieselbe Ablage verschieben, sonst kopieren), aus einem anderen
   * Fenster immer kopieren; Umschalt/Strg schalten um (domain/drop-mode.ts). Zeiger und Hinweis zeigen es.
   */
  const dragOverAt = (e: DragEvent, target: Target | "trash") => {
    // vom Gerät: immer kopieren, nie in den Papierkorb
    if (e.dataTransfer.types.includes(DEVICE_DND)) {
      e.dataTransfer.dropEffect = target === "trash" ? "none" : "copy";
      if (target !== "trash") dragHint(tr("dnd.copyTo", { name: targetName(target) }), e);
      return;
    }
    if (target === "trash") {
      e.dataTransfer.dropEffect = "move";
      return;
    }
    const ids = draggedFileIds();
    const mode = ids.length ? dropMode(s, ids, target, e, device?.id, { otherWindow: fromElsewhere() }) : "copy";
    // das eigene Hinausziehen (Windows) erlaubt nur Kopieren: der Zeiger zeigt es, verschoben wird trotzdem nach `mode`
    e.dataTransfer.dropEffect = allowed(e.dataTransfer, mode);
    dragHint(tr(mode === "copy" ? "dnd.copyTo" : "dnd.moveTo", { name: targetName(target) }), e);
  };
  const dropTo = (e: DragEvent, target: Target | "trash") => {
    if (e.dataTransfer.types.includes(DEVICE_DND)) {
      if (target !== "trash") void copyFromDevice(JSON.parse(e.dataTransfer.getData(DEVICE_DND) || "[]") as DeviceItem[], target);
      return;
    }
    const ids = droppedIds(e);
    if (ids.length) {
      if (target === "trash") return trash(ids.map(nodeOf).filter((n): n is FileNode => !!n));
      transfer(ids, target, dropMode(s, ids, target, e, device?.id, { otherWindow: fromElsewhere() }));
    } else if (e.dataTransfer.types.includes("Files") && target !== "trash") {
      // Windows-App: echte Pfade an Rust (#305), sonst wie bisher Einlesen in der Seite; beides muss im Ereignis beginnen
      const viaPfad = postDrop(e.dataTransfer);
      const pending = fromDataTransfer(e.dataTransfer);
      // `nur`: nur diese obersten Einträge (die ohne echten Pfad), sonst alle
      const seite = (nur?: string[]) =>
        pending.then(
          (list) => upload(nur ? list.filter((i) => nur.includes(i.path.split("/")[0]!)) : list, target, "ziehen"),
          (err: unknown) => meldeFehler(err, { key: uploadKey(), bereich: "dateien", was: tr("files.uploadFailed"), laut: true }),
        );
      if (!viaPfad) return void seite();
      void import("./pfad-import")
        .then((m) =>
          m.importDropped(viaPfad.id, viaPfad.names, target, {
            bySeite: (names) => void seite(names),
            ask: (names) => new Promise((resolve) => setDialog({ type: "conflict", names, mode: "upload", targetName: targetName(target), run: (r) => (setDialog(null), resolve(r)), onClose: () => resolve(null) })),
            select: (names) => {
              if (!sameTarget(target)) return;
              const ids = m.nodesNamed(target, names);
              setQuery("");
              zeigeErgebnis(ids);
            },
          }),
        )
        .then((done) => (done ? undefined : seite()), (err: unknown) => meldeFehler(err, { key: uploadKey(), bereich: "dateien", was: tr("files.uploadFailed"), laut: true }));
    }
  };
  // gezogene Einträge gedimmt, bis das Ziehen sicher vorbei ist (ui/dnd.ts `useDragSource`, #236)
  const drag = useDragSource<ID>();
  const dragging = useMemo(() => new Set(drag.ids), [drag.ids]);
  const onDragStart = (e: DragEvent, node: FileNode) => {
    // vom Gerät: nur innerhalb der App (ablegen auf einem Ordner = herauskopieren)
    if (isDeviceNode(node.id)) {
      const picked = selSet.has(node.id) ? selected : [node.id];
      if (!selSet.has(node.id)) selectOnly(node.id);
      const items = picked.map((x) => deviceEntries.get(x)).filter((x): x is DeviceEntry => !!x).map(deviceItem);
      e.dataTransfer.setData(DEVICE_DND, JSON.stringify(items));
      e.dataTransfer.setData("text/plain", items.map((x) => x.name).join("\n"));
      e.dataTransfer.effectAllowed = "copy";
      return;
    }
    const ids = (selSet.has(node.id) ? selected : [node.id]).filter((x) => !isVirtual(x));
    if (!selSet.has(node.id)) selectOnly(node.id);
    const nodes = ids.map((x) => nodeOf(x)).filter((n): n is FileNode => !!n);
    const payload = { kind: "file" as const, items: nodes.map((n) => ({ kind: "file" as const, id: n.id, title: n.name, folder: n.kind === "folder" })) };
    // Windows: das Betriebssystem zieht (hinaus in Explorer, Desktop, Outlook; innen wie gewohnt)
    if (nativeDragOut() && nodes.length) {
      e.preventDefault();
      beginNative(e, payload);
      drag.start(ids);
      void startDragOut(nodes, onDragEnd);
      return;
    }
    addUriList(e.dataTransfer, nodes);
    e.dataTransfer.setData(DND, JSON.stringify(ids));
    e.dataTransfer.setData("text/plain", ids.map((x) => nodeOf(x)?.name).join("\n"));
    e.dataTransfer.effectAllowed = "copyMove";
    beginNative(e, { kind: "file", items: ids.map((x) => nodeOf(x)).filter((n): n is FileNode => !!n).map((n) => ({ kind: "file" as const, id: n.id, title: n.name, folder: n.kind === "folder" })) });
    drag.start(ids);
  };
  const onDragEnd = () => {
    drag.end();
    endNative();
  };

  // ------------------------------------------------------------ Menüs
  /** „Neu aus Vorlage …“ (Dokumentvorlagen mit Platzhaltern, Werte aus dem Projekt des Ordners) */
  const fromTemplateEntry = (target: Target | null): MenuEntry => ({
    label: tr("docTemplates.menu"),
    icon: <FileText size={16} />,
    opens: true,
    disabled: !target,
    onSelect: () => target && openDialog({ type: "doc-from-template", target, projectId: rootById(s, target.rootId)?.projectId ?? projectId ?? null }),
  });
  const newEntries = (target: Target | null): MenuEntry[] => [
    { label: tr("common.folder"), icon: <FolderPlus size={16} />, shortcut: kbd("Mod ⇧ N"), disabled: !target, onSelect: () => newFolder(target) },
    fromTemplateEntry(target),
    "divider",
    ...NEW_FILES.map((f) => ({ label: f.label, icon: f.icon, disabled: !target, onSelect: () => newFile(f, target) })),
  ];

  /** Einträge in einem geöffneten Archiv: öffnen, extrahieren, herunterladen */
  const zipEntryMenu = (node: FileNode, group: FileNode[]): MenuEntry[] => {
    const many = group.length > 1;
    const paths = group.map((n) => parseZipNodeId(n.id)!.path);
    const parent = zipFile ? (zipFile.parentId ? nodeById(s, zipFile.parentId)?.name : rootName(rootById(s, zipFile.rootId))) : "";
    const strip = loc.kind === "zip" && !searching ? loc.dir : undefined;
    return [
      { label: tr("common.open2"), icon: node.kind === "folder" ? <FolderOpen size={16} /> : <Eye size={16} />, shortcut: "Enter", disabled: many, onSelect: () => open(node) },
      "divider",
      zipFile && { label: tr("files.extractTo", { parent }), icon: <PackageOpen size={16} />, onSelect: () => void extract(zipFile, parentTarget(zipFile), { paths, strip: strip ?? (paths.length === 1 ? paths[0]!.slice(0, paths[0]!.replace(/\/$/, "").lastIndexOf("/") + 1) : undefined) }) },
      zipFile && { label: tr("files.extractTo2"), icon: <FolderInput size={16} />, onSelect: () => setDialog({ type: "extract", zipId: zipFile.id, paths, strip }) },
      zipFile && { label: many || node.kind === "folder" ? tr("files.downloadAsZip") : tr("common.download"), icon: <Download size={16} />, onSelect: () => void downloadFromZip(zipFile, paths) },
    ];
  };

  /**
   * Downloads (domain/downloads.ts): Wege aus der Zahl am Namen – in ein Projekt verschieben (Eingangsordner nach dem
   * Muster der Unternehmenseinstellung, fehlt er: angelegt) oder „Erledigt“, ohne zu verschieben.
   */
  const downloadsEntries = (group: FileNode[]): MenuEntry[] => {
    const list = real(group);
    if (!list.length || !list.every((n) => inDownloadsTop(s, n))) return [];
    const done = list.every((n) => isDownloadDone(s, n));
    const projects = s.projects.filter((p) => !p.archived && projectDropTarget(s, p.id)).sort((a, b) => a.number.localeCompare(b.number, "de", { numeric: true }));
    const ids = list.map((n) => n.id);
    return [
      projects.length > 0 && {
        label: tr("downloads.moveToProject"),
        icon: <FolderKanban size={16} />,
        opens: true,
        // gemeinsame Projektwahl (ui/projectPick.tsx): Tippsuche, Zuletzt
        onSelect: () =>
          openProjectPick({
            title: tr("downloads.moveToProject"),
            subtitle: list.length === 1 ? list[0]!.name : undefined,
            projects: projects.map((p) => p.id),
            onPick: (id) => {
              const target = projectInbox(id);
              if (target) transfer(ids, target, "move");
            },
          }),
      },
      {
        label: tr("downloads.done"),
        icon: <CircleCheck size={16} />,
        checked: done,
        onSelect: () => {
          const msg = done ? tr("downloads.reopened", { count: list.length }) : tr("downloads.markedDone", { count: list.length });
          mutate(msg, (d) => setDownloadsDone(d, list, !done));
          toast(msg, { label: tr("common.undo"), run: undoThis() });
        },
      },
    ];
  };
  const searchEntry = (node: FileNode) => {
    const on = inSearch(s, rootById(s, node.rootId), node);
    return {
      label: tr("files.inSearch"),
      icon: <Search size={16} />,
      checked: on,
      onSelect: () => mutate(tr(on ? "files.searchExcluded" : "files.searchIncluded"), (d) => setInSearch(d, node.rootId, node.id, !on)),
    };
  };
  const itemEntries = (target: FileNode): MenuEntry[] => {
    const node = isVirtual(target.id) ? target : nodeById(getState(), target.id);
    if (!node || !!node.trashedAt !== !!target.trashedAt) return [];
    const group = selSet.has(node.id) ? selNodes : [node];
    const many = group.length > 1;
    if (isDeviceNode(node.id)) return deviceEntryMenu(node, group);
    if (parseZipNodeId(node.id)) return zipEntryMenu(node, group);
    const virtual = isVirtual(node.id);
    const zip = !many && isZip(node) && node.content?.type === "blob" ? node : null;
    if (node.trashedAt) {
      return [
        { label: tr("common.restore"), icon: <RotateCcw size={16} />, onSelect: () => restore(group) },
        { label: tr("common.deletePermanently"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("⇧ Del"), onSelect: () => purge(group) },
        "divider",
        { label: tr("common.properties"), icon: <Info size={16} />, shortcut: "Alt Enter", onSelect: () => setDialog({ type: "props", node, rootId: node.rootId }) },
      ];
    }
    const folderTarget: Target | null = node.kind === "folder" ? { rootId: node.rootId, parentId: virtual ? null : node.id } : null;
    const root = rootById(s, node.rootId);
    const office = node.kind === "file" && root ? officeAppOf(node.name) : null;
    return [
      { label: tr("common.open2"), icon: many ? <Eye size={16} /> : openIcon(node, node.kind === "folder" ? <FolderOpen size={16} /> : <Eye size={16} />), shortcut: "Enter", disabled: many, onSelect: () => open(node) },
      // Windows: „Öffnen mit ›“ wie im Explorer (empfohlene Programme + Windows-Dialog mit „Immer diese App verwenden“)
      !many && !virtual && node.kind === "folder" && folderTabEntry(node.rootId, node.id),
      !many && !mobile && openWithEntry(node),
      node.kind === "file" && !many && !virtual && hasLocalFiles(node.rootId) && !mobile && { label: tr("files.quickLook"), icon: <Eye size={16} />, shortcut: kbd("Space"), onSelect: () => quickLook(node) },
      // App mit lokalem Ordner: echte Datei im Standardprogramm bzw. im Explorer
      !many && !virtual && opensLocally(node.rootId) && node.kind === "folder" && { label: tr("files.openWithDefaultApp"), icon: <SquareArrowOutUpRight size={16} />, onSelect: () => void openLocal(node) },
      !many && !virtual && opensLocally(node.rootId) && { label: platform.info.platform === "win32" ? tr("files.showInExplorer") : tr("files.showInFileManager"), icon: <FolderSearch size={16} />, onSelect: () => void revealLocal(node) },
      !many && office && root && !mobile && { label: tr("common.openIn", { APP_NAMES: APP_NAMES[office] }), icon: <AppMark app={office} />, onSelect: () => openAppLink(officeDesktopUrl(s, root, node)!) },
      !many && office && root && { label: tr("files.openInForTheWeb", { APP_NAMES: APP_NAMES[office] }), icon: <AppMark app={office} />, hint: "↗", onSelect: () => openAppLink(officeWebUrl(s, root, node)!) },
      !many && root && !office && openInEntry(root.kind === "personal" ? "onedrive" : "sharepoint", virtual ? rootWebUrl(s, root) : fileWebUrl(s, root, node), root.kind === "personal" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")),
      showLocation && !virtual && { label: tr("files.openFileLocation"), icon: <FolderInput size={16} />, disabled: many, onSelect: () => reveal(node) },
      !!node.sourceMailId && !many && { label: tr("files.goToEmail"), icon: <Mail size={16} />, onSelect: () => jumpToMail(node) },
      { label: many || node.kind === "folder" ? tr("files.downloadAsZip") : tr("common.download"), icon: <Download size={16} />, onSelect: () => void download(group) },
      "divider",
      zip && { label: tr("files.extractHere"), icon: <PackageOpen size={16} />, onSelect: () => void extract(zip, parentTarget(zip)) },
      zip && { label: tr("files.extractTo3", { extractFolderName: extractFolderName(s, zip.rootId, zip.parentId, zip.name) }), icon: <PackageOpen size={16} />, onSelect: () => void extract(zip, parentTarget(zip), { into: true }) },
      zip && { label: tr("files.extractTo4"), icon: <FolderInput size={16} />, onSelect: () => setDialog({ type: "extract", zipId: zip.id }) },
      !virtual && { label: tr("files.compressToZip"), icon: <FileArchive size={16} />, onSelect: () => void compress(group) },
      "divider",
      !virtual && { label: tr("common.cut"), icon: <Scissors size={16} />, shortcut: kbd("Mod X"), onSelect: () => toClipboard("cut", group) },
      !virtual && { label: tr("common.copy"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => toClipboard("copy", group) },
      folderTarget && !many && { label: tr("files.paste"), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), disabled: !clip, onSelect: () => paste(folderTarget) },
      !virtual && { label: tr("common.duplicate"), icon: <FilePlus2 size={16} />, shortcut: kbd("Mod D"), onSelect: () => duplicate(group) },
      !virtual && { label: tr("files.moveOrCopyTo"), icon: <FolderInput size={16} />, onSelect: () => setDialog({ type: "move", ids: real(group).map((n) => n.id) }) },
      ...(!virtual ? downloadsEntries(group) : []),
      "divider",
      !virtual && { label: tr("common.rename"), icon: <Pencil size={16} />, shortcut: "F2", onSelect: () => startRename(node) },
      !virtual && { label: tr("common.delete"), icon: <Trash2 size={16} />, shortcut: kbd("Del"), danger: true, onSelect: () => trash(group) },
      "divider",
      folderTarget && !many && { label: tr("common.new"), icon: <Plus size={16} />, items: newEntries(folderTarget) },
      folderTarget && !many && fromTemplateEntry(folderTarget),
      // beliebiger Ordner (Unternehmen, eigene Ablage) → Projekt; der Ordner bleibt, wo er ist
      !virtual && !many && node.kind === "folder" && !folderProjectProblem(s, node.id) && hasRight(s, "createProjects") && { label: tr("folderProjects.asProject"), icon: <FolderKanban size={16} />, opens: true, onSelect: () => openDialog({ type: "new-project", nodeId: node.id }) },
      !virtual && !many && node.kind === "folder" && node.rootId === COMPANY_ROOT && hasRight(s, "editTemplates") && {
        label: tr("docTemplates.useAsFolder"),
        icon: <FileText size={16} />,
        checked: s.setup?.docTemplatesFolder?.toLowerCase() === companyPathOf(s, node).toLowerCase(),
        onSelect: () => {
          const on = s.setup?.docTemplatesFolder?.toLowerCase() === companyPathOf(s, node).toLowerCase();
          mutate(tr("docTemplates.folderChosen"), (d) => setDocTemplatesFolder(d, on ? undefined : companyPathOf(d, node)));
        },
      },
      !virtual && { label: isFavorite(s, node) ? tr("files.unpinFromQuickAccess") : tr("files.pinToQuickAccess"), icon: <Star size={16} />, onSelect: () => favorite(group, !isFavorite(s, node)) },
      // Ordner auf einem Laufwerk (USB-Stick …) unter „Meine Dateien“ anheften: bleibt mit „Nicht eingesteckt“
      !virtual && !many && node.kind === "folder" && isDriveRoot(root) && { label: tr("drives.pin"), icon: <Pin size={16} />, onSelect: () => pinFolder(node) },
      // Ordner „Einzusortieren“ (z. B. Scan-Eingang): Dateien darin zählen am eigenen Namen bzw. am Unternehmen
      !virtual && !many && node.kind === "folder" && canMarkIntake(s, node) && intakeEntry(node),
      // Programm-, Cache-, Systemordner liest der Index nur beim Öffnen; einzeln wieder aufnehmen (domain/search-scope.ts)
      !virtual && !many && node.kind === "folder" && hasLocalFiles(node.rootId) && !mobile && !browseOnly(rootById(s, node.rootId)) && searchEntry(node),
      { label: tr("files.copyPath"), icon: <Copy size={16} />, onSelect: () => copyText(joinPaths(group.map((n) => pathToCopy(s, n, here, isVirtual(n.id))), here), tr(many ? "common.pathsCopied" : "common.pathCopied")) },
      { label: tr("common.copyLink"), icon: <Link2 size={16} />, disabled: many, onSelect: () => copyText(linkFor(node), tr("common.linkCopied")) },
      !virtual && !many && { label: tr("files.share"), icon: <Share2 size={16} />, opens: true, onSelect: () => setDialog({ type: "share", node }) },
      !virtual && node.kind === "file" && { label: tr("files.sendByEmail"), icon: <Send size={16} />, onSelect: () => sendByMail(group) },
      !virtual && sendEntry(group),
      !virtual && !many && node.kind === "file" && { label: tr("files.versionHistory"), icon: <History size={16} />, opens: true, onSelect: () => setDialog({ type: "versions", node }) },
      !many && !mobile && printEntry(node),
      ...(!many && !mobile && !virtual ? offlineEntries(node) : []),
      // Automationen „von Hand“ für Dateien/Ordner (features/automations/menu.tsx)
      !many && !virtual && automationEntry(s, "file", node.id),
      "divider",
      // Windows-Kontextmenü der Auswahl mit den Einträgen anderer Programme (#248, src-tauri/src/shellmenu.rs)
      !virtual && winShell && real(group).every((n) => opensLocally(n.rootId)) && { label: tr("shell.moreOptions"), icon: <MoreHorizontal size={16} />, onSelect: () => void showWindowsMenu(group) },
      { label: tr("common.properties"), icon: <Info size={16} />, shortcut: "Alt Enter", onSelect: () => setDialog({ type: "props", node: virtual ? null : node, rootId: node.rootId, many: many ? real(group) : undefined }) },
    ];
  };

  const sortEntries = (): MenuEntry[] => [
    ...(
      [
        ["name", "Name"],
        ["modified", tr("files.dateModified")],
        ["type", tr("common.type2")],
        ["size", tr("files.size")],
      ] as [SortKey, string][]
    ).map(([k, l]) => ({ label: l, checked: arrange.sort === k, onSelect: () => setArrange({ sort: k }) })),
    "divider",
    { label: tr("files.ascending"), checked: arrange.dir === 1, onSelect: () => setArrange({ dir: 1 }) },
    { label: tr("files.descending"), checked: arrange.dir === -1, onSelect: () => setArrange({ dir: -1 }) },
  ];
  /** Explorer „Gruppieren nach“: Änderungsdatum (im Papierkorb Löschdatum) oder keine */
  const groupEntries = (): MenuEntry[] => [
    { label: inTrash ? tr("files.dateDeleted") : tr("files.dateModified"), checked: grouped, onSelect: () => setArrange({ group: "date" }) },
    { label: tr("fgroup.none"), checked: !grouped, onSelect: () => setArrange({ group: "none" }) },
  ];
  const groupEntry = (): MenuEntry => ({ label: tr("fgroup.groupBy"), icon: <Group size={16} />, items: groupEntries() });
  /** Sortieren-Knopf, Handy und Spaltenkopf: Sortierung und darunter „Gruppieren nach“ */
  const arrangeEntries = (): MenuEntry[] => [...sortEntries(), "divider", groupEntry()];
  const viewEntries = (): MenuEntry[] => [
    { label: tr("common.details"), icon: <Rows3 size={16} />, checked: prefs.view === "details", onSelect: () => setPrefs({ view: "details" }) },
    { label: tr("files.list"), icon: <List size={16} />, checked: prefs.view === "list", onSelect: () => setPrefs({ view: "list" }) },
    { label: tr("files.tiles"), icon: <LayoutGrid size={16} />, checked: prefs.view === "tiles", onSelect: () => setPrefs({ view: "tiles" }) },
    !mobile && "divider",
    !mobile && { label: tr("files.previewPane"), icon: <PanelRight size={16} />, shortcut: "Alt P", checked: prefs.preview, onSelect: () => setPrefs({ preview: !prefs.preview }) },
    // Desktop: Suche auch in Inhalten lokaler Textdateien (Index im Hintergrund)
    fulltext !== null && { label: tr("files.searchFileContents"), icon: <Search size={16} />, checked: fulltext, onSelect: () => setFulltext(!fulltext) },
  ];

  const backgroundEntries = (): MenuEntry[] => {
    if (loc.kind === "device")
      return [
        { label: tr("common.view"), icon: <LayoutGrid size={16} />, items: viewEntries() },
        { label: tr("files.sortBy"), icon: <ArrowDownUp size={16} />, items: sortEntries() },
        "divider",
        { label: tr("files.paste"), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), disabled: !clip || !loc.trail.length || !(platform.devices?.copyIn || platform.devices?.put), onSelect: () => paste() },
        { label: tr("drives.reload"), icon: <RefreshCw size={16} />, shortcut: "F5", onSelect: () => deviceDir.reload() },
        { label: tr("common.selectAll"), shortcut: kbd("Mod A"), disabled: !items.length, onSelect: () => setSelected(items.map((n) => n.id)) },
      ];
    if (loc.kind === "zip" && zipFile)
      return [
        { label: tr("common.view"), icon: <LayoutGrid size={16} />, items: viewEntries() },
        { label: tr("files.sortBy"), icon: <ArrowDownUp size={16} />, items: sortEntries() },
        groupEntry(),
        "divider",
        { label: tr("files.extractAll"), icon: <PackageOpen size={16} />, onSelect: () => void extract(zipFile, parentTarget(zipFile), { into: true }) },
        { label: tr("files.extractTo4"), icon: <FolderInput size={16} />, onSelect: () => setDialog({ type: "extract", zipId: zipFile.id }) },
        { label: tr("common.selectAll"), shortcut: kbd("Mod A"), disabled: !items.length, onSelect: () => setSelected(items.map((n) => n.id)) },
        "divider",
        { label: tr("files.closeArchive"), icon: <X size={16} />, onSelect: () => go({ kind: "folder", rootId: zipFile.rootId, folderId: zipFile.parentId }, { select: [zipFile.id] }) },
      ];
    if (inTrash)
      return [
        { label: tr("files.restoreAll"), icon: <RotateCcw size={16} />, disabled: !items.length, onSelect: () => restore(items) },
        { label: tr("files.emptyTrash"), icon: <Trash2 size={16} />, danger: true, disabled: !items.length, onSelect: clearTrash },
        "divider",
        { label: tr("files.sortBy"), icon: <ArrowDownUp size={16} />, items: sortEntries() },
        groupEntry(),
      ];
    const folderNode = loc.kind === "folder" ? nodeById(s, loc.folderId) ?? null : null;
    return [
      { label: tr("common.view"), icon: <LayoutGrid size={16} />, items: viewEntries() },
      { label: tr("files.sortBy"), icon: <ArrowDownUp size={16} />, items: sortEntries() },
      groupEntry(),
      "divider",
      { label: tr("files.paste"), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), disabled: !clip || !currentTarget, onSelect: () => paste() },
      { label: tr("common.new"), icon: <Plus size={16} />, items: newEntries(currentTarget) },
      fromTemplateEntry(currentTarget),
      { label: tr("files.uploadFiles"), icon: <Upload size={16} />, disabled: !currentTarget, onSelect: () => pickUpload() },
      { label: tr("files.uploadFolder"), icon: <FolderInput size={16} />, disabled: !currentTarget, onSelect: () => pickUpload(currentTarget, true) },
      "divider",
      { label: tr("common.selectAll"), shortcut: kbd("Mod A"), disabled: !items.length, onSelect: () => setSelected(items.map((n) => n.id)) },
      loc.kind === "folder" && { label: tr("files.downloadFolderAsZip"), icon: <Download size={16} />, disabled: !items.length, onSelect: () => void downloadNodes(s, items, `${folderNode?.name ?? rootName(currentRoot)}.zip`).catch((e) => isCanceled(e) || console.warn(e)) },
      loc.kind === "folder" && { label: tr("files.copyPath"), icon: currentRoot && localOf(currentRoot) ? <CircleCheck size={16} /> : <Copy size={16} />, hint: currentRoot && localOf(currentRoot) ? tr("files.synced2") : undefined, onSelect: () => copyText(folderNode ? pathToCopy(s, folderNode, here) : currentRoot ? rootPathToCopy(s, currentRoot, here) : "", tr("common.pathCopied")) },
      loc.kind === "folder" && currentRoot && openInEntry(currentRoot.kind === "personal" ? "onedrive" : "sharepoint", folderNode ? fileWebUrl(s, currentRoot, folderNode) : rootWebUrl(s, currentRoot), currentRoot.kind === "personal" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")),
      ...(loc.kind === "folder" && currentRoot ? syncEntries(currentRoot, folderNode) : []),
      loc.kind === "folder" && currentRoot?.kind !== "project" && { label: tr("files.changeLocation"), icon: <Settings2 size={16} />, onSelect: () => setDialog({ type: "location", rootId: loc.rootId }) },
      linkEntry(),
      loc.kind === "folder" && { label: tr("common.properties"), icon: <Info size={16} />, onSelect: () => setDialog({ type: "props", node: folderNode, rootId: loc.rootId }) },
    ];
  };
  /** Projekt: weitere Ordner (NAS, CAD …) als zusätzliche Wurzeln */
  const linkEntry = (): MenuEntry => (projectId && !mobile ? { label: tr("folderProjects.linkMenu"), icon: <FolderSymlink size={16} />, opens: true, onSelect: () => void linkFolderInteractive(projectId, mobile) } : null);

  // ------------------------------------------------------------ Weitere Ordner in „Meine Dateien“ (Downloads, Desktop …)
  const personalScope = scope === "personal" && !projectId;
  const addFolder = async (preset: FolderPreset) => {
    const api = platform.files;
    const desk = device && !isMobileDevice(device) && api ? device : null;
    let id: ID | null = null;
    const finish = (label: string) => {
      if (!id) return;
      go({ kind: "folder", rootId: id, folderId: null });
      setExpanded((old) => new Set(old).add(`root|${id}`));
      toast(tr("files.addedToMyFiles", { label }), { label: tr("common.undo"), run: undoThis() });
    };
    if (desk && api) {
      // Desktop: echter Ordner (bekannter Systemordner, sonst Ordnerauswahl)
      const known = preset !== "custom" ? await api.knownFolder?.(preset) : null;
      const path = known ?? (await api.pickFolder(preset === "custom" ? tr("files.addFolderToMyFiles") : PRESETS.find((x) => x.preset === preset)?.label));
      if (!path) return;
      const label = preset === "custom" ? path.split(/[\\/]/).filter(Boolean).pop() ?? tr("common.folder") : PRESETS.find((x) => x.preset === preset)!.label;
      mutate(tr("files.folderAdded"), (d) => void (id = addExtraRoot(d, { preset, label, location: path, device: { id: desk.id, path }, auto: !!known })));
      return finish(label);
    }
    if (preset !== "custom") {
      // Web-Vorschau: typischer Inhalt (simuliert)
      const label = PRESETS.find((x) => x.preset === preset)!.label;
      mutate(tr("files.folderAdded"), (d) => void (id = addExtraRoot(d, { preset, simulate: getMode() === "demo" })));
      return finish(label);
    }
    // Web: beliebigen Ordner über die Ordnerauswahl des Browsers einlesen
    const input = document.createElement("input");
    input.type = "file";
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = () => {
      const list = fromFileList(input.files ?? []);
      if (!list.length) return;
      const label = list[0]!.path.split("/")[0] || tr("common.folder");
      mutate(tr("files.folderAdded"), (d) => void (id = addExtraRoot(d, { preset: "custom", label, location: tr("files.thisPc", { label }) })));
      if (!id) return;
      void upload(list.map((x) => ({ ...x, path: x.path.split("/").slice(1).join("/") || x.file.name })), { rootId: id, parentId: null }).then(() => finish(label));
    };
    input.click();
  };
  const addFolderEntry = (): MenuEntry => ({
    label: tr("files.addFolder"),
    icon: <FolderPlus size={16} />,
    items: [
      ...PRESETS.filter((x) => !extraRoots(s).some((r) => r.extra!.preset === x.preset)).map((x) => ({ label: x.label, onSelect: () => void addFolder(x.preset) })),
      "divider" as const,
      { label: tr("common.otherFolder"), opens: true, onSelect: () => void addFolder("custom") },
    ],
  });
  const unlinkRoot = (r: FileRoot) => {
    const wasHere = loc.kind === "folder" && loc.rootId === r.id;
    mutate(tr("folderProjects.unlinked"), (d) => unlinkFolder(d, r.id));
    if (wasHere) go(homeLoc);
    toast(tr("folderProjects.unlinkedToast", { label: r.label }), { label: tr("common.undo"), run: undoThis() });
  };
  const removeFolder = (r: FileRoot) => {
    const wasHere = loc.kind === "folder" && loc.rootId === r.id;
    mutate(tr("files.folderRemoved"), (d) => removeExtraRoot(d, r.id));
    if (wasHere) go(homeLoc);
    toast(tr("files.removedFromMyFilesThe", { label: r.label }), { label: tr("common.undo"), run: undoThis() });
  };

  // ------------------------------------------------------------ Dieser PC
  const deviceHere = platform.info.deviceId;
  const driveEntries = (r: FileRoot): MenuEntry[] => {
    const ref = r.drive!;
    const present = driveHere(r, drives);
    const name = rootName(r);
    return [
      { label: tr("drives.pin"), icon: <Pin size={16} />, checked: !!ref.pinned, onSelect: () => {
        const on = !ref.pinned;
        const wasHere = loc.kind === "folder" && loc.rootId === r.id;
        mutate(on ? tr("drives.pinned", { name }) : tr("drives.unpinned", { name }), (d) => setDrivePinned(d, r.id, on, deviceHere));
        if (!on && !present && wasHere) go(pcRoots ? { kind: "thispc" } : homeLoc);
        toast(on ? tr("drives.pinned", { name }) : tr("drives.unpinned", { name }), { label: tr("common.undo"), run: undoThis() });
      } },
      !ref.sub && { label: tr("files.inSearch"), icon: <Search size={16} />, checked: !!ref.search, onSelect: () => {
        const on = !ref.search;
        mutate(on ? tr("drives.searchOn", { name }) : tr("drives.searchOff", { name }), (d) => setDriveSearch(d, r.id, on));
        toast(on ? tr("drives.searchOn", { name }) : tr("drives.searchOff", { name }));
      } },
      !ref.sub && present && ref.kind !== "fixed" && ref.kind !== "network" && !!platform.drives?.eject && { label: tr("drives.eject"), icon: <Usb size={16} />, onSelect: () => void eject(r, present.path) },
    ];
  };
  /** Windows-Kontextmenü der markierten Dateien am Mauszeiger (Hilfsprozess; nur Dateien mit Pfad auf diesem PC) */
  const showWindowsMenu = async (group: FileNode[]) => {
    const { settled } = await import("../../platform/filesync");
    await settled();
    const paths = real(group).map(nodeLocalPath).filter((p): p is string => !!p);
    if (!paths.length) return;
    // still: Menü des Hilfsprozesses; Ausgang steht im Protokoll ([shell])
    const { shellApi } = await import("../shell/shell");
    shellApi()?.menu?.(paths).catch(() => undefined);
  };
  const pinFolder = (node: FileNode) => {
    const sub = [...ancestorsOf(s, node), node].map((n) => n.name).join("/");
    mutate(tr("drives.pinned", { name: node.name }), (d) => void pinDriveFolder(d, node.rootId, sub, node.name, deviceHere, platform.info.sep));
    toast(tr("drives.pinned", { name: node.name }), { label: tr("common.undo"), run: undoThis() });
  };
  const eject = async (r: FileRoot, path: string) => {
    const name = rootName(r);
    // nichts mehr offen halten: Liste und Nachlesen auf dem Stick beenden, laufende Kopien abwarten
    if (loc.kind === "folder" && loc.rootId === r.id) go(pcRoots ? { kind: "thispc" } : homeLoc);
    stopWatchingShown();
    const { settled } = await import("../../platform/filesync");
    await settled();
    try {
      await ejectDrive(path);
      toast(tr("drives.ejected", { name }));
    } catch (error) {
      toast(/busy/.test(String(error)) ? tr("drives.ejectBusy", { name }) : tr("drives.ejectFailed", { name }));
    }
  };
  /** „Senden an ›“: Wechseldatenträger wie im Explorer, dazu die Ziele der App (Mail, Aufgabe …) */
  const sendEntry = (group: FileNode[]): MenuEntry => {
    const base = sendToMenu({ kind: "file", items: real(group).map((n) => ({ kind: "file" as const, id: n.id, title: n.name, folder: n.kind === "folder" })) }, { exclude: ["files"] });
    const sticks = thisPcRoots(s, deviceHere).filter((r) => r.drive!.kind === "removable" && driveHere(r, drives) && !group.some((n) => n.rootId === r.id));
    if (!sticks.length || mobile) return base;
    const ids = real(group).map((n) => n.id);
    const items: MenuEntry[] = [
      ...(base && base !== "divider" && base.items ? base.items : []),
      base ? "divider" : null,
      ...sticks.map((r): MenuEntry => ({ label: rootName(r), icon: <DriveIcon kind={r.drive!.kind} />, onSelect: () => transfer(ids, { rootId: r.id, parentId: null }, "copy") })),
    ];
    return { label: tr("drives.sendTo"), icon: <Send size={16} />, items };
  };

  // ------------------------------------------------------------ In neuem Tab öffnen (Ordner, Laufwerk, „Dieser PC“)
  // Konzept 1.10 (interne Notiz fenster-tabs-konzept): wie im Explorer, immer ein neuer Tab, im Ort, zu dem der
  // Ordner gehört (Projekt, „Ich“, Unternehmen; Laufwerke und „Dieser PC“ stehen unter „Ich“), dort im Reiter Dateien
  const tabsHere = canOpenTabs() && !mobile;
  const tabPlaceOf = (rootId: ID): { scope: Scope; projectId: ID | null } => {
    const r = rootById(s, rootId);
    if (r?.kind === "project" && r.projectId) return { scope, projectId: r.projectId };
    return { scope: r?.kind === "company" ? "company" : "personal", projectId: null };
  };
  const folderTab = (rootId: ID, item: ID, focus = true) => void openInTab(tabPlaceOf(rootId), { folder: true, item, focus });
  const pcTab = (focus = true) => void openInTab({ scope: "personal", projectId: null }, { folder: true, item: THIS_PC_ITEM, focus });
  const folderTabEntry = (rootId: ID, item: ID): MenuEntry | null => (tabsHere ? { label: tr("tabs.open"), icon: <PanelRightOpen size={16} />, onSelect: () => folderTab(rootId, item) } : null);

  const treeContext = (e: ReactMouseEvent, what: { node: FileNode } | { root: FileRoot } | "trash" | "background" | "thispc") => {
    if (what === "thispc") {
      const base: MenuEntry[] = [
        { label: tr("common.open2"), icon: <Monitor size={16} />, onSelect: () => go({ kind: "thispc" }) },
        tabsHere ? { label: tr("tabs.open"), icon: <PanelRightOpen size={16} />, onSelect: () => pcTab() } : null,
      ];
      if (!winShell) return menu.openAt(e, base);
      // Windows (#248): berg:work als Standard-App wählen, „Im Projekt öffnen“ im Explorer-Rechtsklick (Stand nachgeladen)
      const at = { clientX: e.clientX, clientY: e.clientY };
      e.preventDefault();
      void import("../shell/shell").then(async (m) => {
        const on = await m.explorerVerbOn();
        menu.openAt(at, [
          ...base,
          "divider",
          { label: tr("shell.defaultApps"), icon: <Settings2 size={16} />, opens: true, onSelect: () => void m.shellApi()?.defaultApps?.() },
          { label: tr("shell.projectVerb"), checked: on, onSelect: () => void m.toggleExplorerVerb() },
        ]);
      });
      return;
    }
    if (what === "trash") return menu.openAt(e, [{ label: tr("files.emptyTrash"), icon: <Trash2 size={16} />, danger: true, onSelect: clearTrash }]);
    if (what === "background") return personalScope ? menu.openAt(e, [addFolderEntry()]) : projectId ? menu.openAt(e, [linkEntry()]) : undefined;
    if ("node" in what) return menu.openAt(e, () => itemEntries(what.node));
    const r = what.root;
    const t: Target = { rootId: r.id, parentId: null };
    const extras = extraRoots(s);
    const ei = extras.findIndex((x) => x.id === r.id);
    // fehlendes Laufwerk: nur lösen bzw. Eigenschaften
    if (r.drive && driveList && !driveHere(r, driveList)) return menu.openAt(e, [...driveEntries(r), "divider", { label: tr("common.properties"), icon: <Info size={16} />, onSelect: () => setDialog({ type: "props", node: null, rootId: r.id }) }]);
    menu.openAt(e, [
      { label: tr("common.open2"), icon: <FolderOpen size={16} />, onSelect: () => go({ kind: "folder", rootId: r.id, folderId: null }) },
      folderTabEntry(r.id, r.id),
      r.drive && hasLocalFiles(r.id) && { label: platform.info.platform === "win32" ? tr("files.showInExplorer") : tr("files.showInFileManager"), icon: <FolderSearch size={16} />, onSelect: () => void platform.files?.open(r.localPaths![deviceHere]!) },
      ...(r.drive ? ["divider" as const, ...driveEntries(r)] : []),
      personalScope && !isDriveRoot(r) && addFolderEntry(),
      // Downloads als offene Punkte: hier abschaltbar, nicht nur in Meine Einstellungen (Rückmeldung 26.11.: ob
      // Downloads als Aufgabe zählen, soll wählbar sein)
      r.id === downloadsRoot(s)?.id && {
        label: tr("files.countDownloads"),
        checked: downloadsCountMode(s) !== "off",
        onSelect: () => void import("../../domain/downloads-edit").then((m) => mutate(tr("files.countDownloads"), (d) => m.setDownloadsCountMode(d, downloadsCountMode(d) === "off" ? "since" : "off"))),
      },
      r.extra && { label: tr("common.moveUp"), icon: <ArrowUp size={16} />, disabled: ei <= 0, onSelect: () => mutate(tr("files.orderChanged"), (d) => moveExtraRoot(d, r.id, -1)) },
      r.extra && { label: tr("common.moveDown"), icon: <ArrowDown size={16} />, disabled: ei < 0 || ei >= extras.length - 1, onSelect: () => mutate(tr("files.orderChanged"), (d) => moveExtraRoot(d, r.id, 1)) },
      r.extra && !r.drive && { label: tr("files.removeFromMyFiles"), icon: <X size={16} />, onSelect: () => removeFolder(r) },
      !!projectId && !r.linked && linkEntry(),
      r.linked && { label: tr("common.moveUp"), icon: <ArrowUp size={16} />, disabled: linkedRoots(s, projectId ?? "")[0]?.id === r.id, onSelect: () => mutate(tr("files.orderChanged"), (d) => moveLinked(d, r.id, -1)) },
      r.linked && { label: tr("common.moveDown"), icon: <ArrowDown size={16} />, disabled: linkedRoots(s, projectId ?? "").at(-1)?.id === r.id, onSelect: () => mutate(tr("files.orderChanged"), (d) => moveLinked(d, r.id, 1)) },
      r.linked && { label: tr("folderProjects.unlink"), icon: <Unlink size={16} />, onSelect: () => unlinkRoot(r) },
      "divider",
      { label: tr("files.paste"), icon: <ClipboardPaste size={16} />, disabled: !clip, onSelect: () => paste(t) },
      { label: tr("common.new"), icon: <Plus size={16} />, items: newEntries(t) },
      "divider",
      !isDriveRoot(r) && { label: tr("files.downloadAsZip"), icon: <Download size={16} />, onSelect: () => void downloadNodes(s, childrenOf(s, r.id, null), `${rootLabel(s, r)}.zip`).catch((e) => isCanceled(e) || console.warn(e)) },
      { label: tr("files.copyPath"), icon: <Copy size={16} />, onSelect: () => copyText(rootPathToCopy(s, r, here), tr("common.pathCopied")) },
      !r.extra && !r.drive && (!r.linked || r.storage) && openInEntry(r.kind === "personal" ? "onedrive" : "sharepoint", r.storage ? storageUrlOf(r) : rootWebUrl(s, r), r.kind === "personal" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")),
      r.kind !== "project" && !r.extra && !r.drive && { label: tr("files.changeLocation"), icon: <Settings2 size={16} />, onSelect: () => setDialog({ type: "location", rootId: r.id }) },
      // Unternehmensablage gilt fürs Team (.bergwork/ablagen.json): wer sie verwaltet, setzt sie für alle zurück
      r.kind === "company" && r.team === "shared" && getMode() === "real" && canManageCompany(s.people.find((p) => p.id === s.me), s) && {
        label: tr("abl.revert"),
        icon: <RotateCcw size={16} />,
        onSelect: () => confirmAction(tr("abl.revert.title"), tr("abl.revert.confirm"), () => mutate(tr("abl.revert"), (d) => revertCompanyStorage(d)), { body: tr("abl.revert.body") }),
      },
      { label: tr("common.properties"), icon: <Info size={16} />, onSelect: () => setDialog({ type: "props", node: null, rootId: r.id }) },
    ]);
  };

  // ------------------------------------------------------------ Tastatur
  const columnsPerRow = () => {
    const el = listRef.current?.querySelector(".fx-tiles, .fx-listgrid");
    if (!el) return 1;
    const kids = Array.from(el.children) as HTMLElement[];
    const top = kids[0]?.offsetTop;
    const n = kids.findIndex((k) => k.offsetTop !== top);
    return n < 0 ? kids.length || 1 : n;
  };

  /** Zeit der letzten Menütaste bzw. Umschalt+F10 (das folgende contextmenu kommt von der Tastatur) */
  const menuKeyAt = useRef(0);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) menuKeyAt.current = Date.now();
    // F5 = Ordner neu einlesen (Explorer). Die Desktop-App hat das Neuladen der Oberfläche schon abgefangen (defaultPrevented)
    if (e.key === "F5" && !e.ctrlKey && !e.altKey && loc.kind === "device" && !isTyping(e.target) && !dialog && !full) {
      e.preventDefault();
      deviceDir.reload();
      return;
    }
    if (e.key === "F5" && !e.ctrlKey && !e.altKey && loc.kind === "folder" && !isTyping(e.target) && !dialog && !full && rootRef.current && (e.target === document.body || rootRef.current.contains(e.target as Node))) {
      if (hasLocalFiles(loc.rootId)) {
        e.preventDefault();
        void rescanFolder(loc.rootId, loc.folderId);
      }
      return;
    }
    if (e.defaultPrevented || isTyping(e.target) || dialog || full || menu.isOpen || document.querySelector(".app-dialog")) return;
    // markierter Text in der Vorschau: Strg C kopiert ihn (#176), nicht die gewählten Dateien
    if (keyBelongsToText(e)) return;
    cancelSlowRename();
    const root = rootRef.current;
    if (!root || !(e.target === document.body || root.contains(e.target as Node))) return;
    if ((e.target as HTMLElement).closest(".fx-tree, .fx-peek")) {
      if (!["Delete", "F2"].includes(e.key) && !(e.ctrlKey || e.metaKey)) return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const current = cursor ? nodeOf(cursor) : selNodes[0];
    const grid = prefs.view !== "details" && !mobile;
    let handled = true;
    if (mod && e.shiftKey && key === "n") newFolder();
    else if (mod && key === "a") {
      applySelection(keySelect(selection(), order, e)!);
      // sehr großer Ordner (Index-Liste): nicht nur die geladenen Zeilen, alle Einträge aus dem Index
      if (shown.big && loc.kind === "folder" && !searching) {
        const at = loc;
        void allNodesIn(at.rootId, folderRel).then((ids) => {
          if (ids.length && locRef.current === at) setSelected(ids);
        });
      }
    }
    else if (mod && key === "c") toClipboard("copy", selNodes);
    else if (mod && key === "x") toClipboard("cut", selNodes);
    else if (mod && key === "d") duplicate(selNodes);
    else if (mod && key === "v") {
      if (getClipboard()) paste();
      else handled = false;
    } else if (mod && key === "f") focusSearch();
    else if (mod && key === "l") setEditPath(pathText());
    else if (e.key === "F3") focusSearch();
    else if (e.key === "F4" || (e.altKey && key === "d")) setEditPath(pathText());
    else if (e.altKey && e.key === "ArrowLeft") back();
    else if (e.altKey && e.key === "ArrowRight") forward();
    else if (e.altKey && e.key === "ArrowUp") up();
    else if (e.altKey && e.key === "Enter") current && setDialog({ type: "props", node: isVirtual(current.id) ? null : current, rootId: current.rootId, many: selNodes.length > 1 ? real(selNodes) : undefined });
    else if (e.altKey && key === "p") setPrefs({ preview: !prefs.preview });
    else if (e.key === "Backspace") back();
    else if (e.key === "F2") current && startRename(current);
    else if (e.key === "Delete") {
      if (e.shiftKey || inTrash) purge(selNodes);
      else trash(selNodes);
    } else if (e.key === "Enter") {
      // Explorer: Enter auf mehreren Dateien öffnet alle (ab 15 mit Rückfrage); sonst die Fokuszeile
      const files = selNodes.filter((n) => n.kind === "file" && !n.trashedAt && !isVirtual(n.id));
      if (files.length > 1 && files.length === selNodes.length && hasLocalFiles(files[0]!.rootId)) {
        const all = () => files.forEach((n) => open(n));
        if (files.length > 15) confirmAction(tr("auswahl.openManyAsk", { count: files.length }), tr("common.open2"), all);
        else all();
      } else if (current) open(current);
    }
    else if (e.key === "Escape") {
      if (selected.length) setSelected([]);
      else if (searching) setQuery("");
      else handled = false;
    } else if (shown.big && loc.kind === "folder" && !searching && (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || (e.key.length === 1 && !mod && !e.altKey && /\S/.test(e.key)))) {
      // Sehr großer Ordner (#414): die Reihenfolge der Zeilen kennt nur der Index (IndexList); `order` enthält nur die
      // schon angefassten Knoten. Pfeile übernimmt die Liste in Index-Reihenfolge; was sie nicht sicher kann (Pos1/Ende,
      // Strg+Pfeil, Tippen zum Namen), tut nichts – nie eine Datei wählen, die nicht im Bild ist (Entf träfe sie).
      if (!indexKeys.current?.(e)) handled = false;
    } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || (e.key === " " && mod)) {
      // Pfeile, Pos1/Ende: Umschalt erweitert, Strg bewegt nur den Fokus, Strg+Leertaste schaltet um
      const next = keySelect(selection(), order, e, { cols: grid ? columnsPerRow() : 0 });
      if (next) applySelection(next);
      else handled = false;
    }
    else if (e.key === " " && !mod && !e.altKey && current) quickLook(current);
    else if (e.key.length === 1 && !mod && !e.altKey && /\S/.test(e.key)) {
      const t = typeAhead.current;
      t.text = Date.now() - t.at > 900 ? e.key.toLowerCase() : t.text + e.key.toLowerCase();
      t.at = Date.now();
      const hit = items.find((n) => n.name.toLowerCase().startsWith(t.text));
      if (hit) selectOnly(hit.id);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  /** Pfeile in sehr großen Ordnern (IndexList, Index-Reihenfolge) */
  const indexKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const keyRef = useRef(onKeyDown);
  keyRef.current = onKeyDown;
  useEffect(() => {
    const on = (e: KeyboardEvent) => paneHasFocus() && keyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // ------------------------------------------------------------ Adresszeile
  const segments = (): { label: string; loc: Loc; icon?: ReactNode; folderOf?: Target; drop?: Target }[] => {
    if (loc.kind === "projects") return [{ label: tr("common.projects"), loc }];
    if (loc.kind === "quick") return [{ label: tr("files.quickAccess"), loc, icon: <Star size={14} /> }];
    if (loc.kind === "recent") return [{ label: tr("files.recent"), loc }];
    if (loc.kind === "trash") return [{ label: tr("files.trash"), loc, icon: <Trash2 size={14} /> }];
    if (loc.kind === "thispc") return [{ label: tr("drives.thisPc"), loc, icon: <Monitor size={14} /> }];
    if (loc.kind === "device")
      return [
        { label: tr("drives.thisPc"), loc: { kind: "thispc" }, icon: <Monitor size={14} /> },
        { label: loc.name, loc: { ...loc, trail: [] }, icon: <Smartphone size={14} /> },
        ...loc.trail.map((step, i) => ({ label: step.name, loc: { ...loc, trail: loc.trail.slice(0, i + 1) } })),
      ];
    // Archiv: Pfad bis zum Ordner des ZIP, dann das ZIP selbst und die Ordner darin
    const at = loc.kind === "zip" ? (zipFile ? { rootId: zipFile.rootId, folderId: zipFile.parentId } : null) : loc;
    if (!at) return [];
    // über Einhängepunkte betreten: Pfad ab der äußersten Ablage, der Name der inneren entfällt (ihr Ordner steht schon da)
    const via: Via[] = loc.kind === "folder" ? (loc.via ?? []) : [];
    const chain: Via[] = [...via, { rootId: at.rootId, folderId: at.folderId }];
    const head = chain[0]!;
    const root = rootById(s, head.rootId);
    const segs: ReturnType<typeof segments> = [];
    if (projRoots.some((r) => r.id === head.rootId)) segs.push({ label: tr("common.projects"), loc: { kind: "projects" } });
    if (isDriveRoot(root) && pcRoots) segs.push({ label: tr("drives.thisPc"), loc: { kind: "thispc" }, icon: <Monitor size={14} /> });
    const rootTarget = { rootId: head.rootId, parentId: null };
    const rootProject = root?.kind === "project" ? s.projects.find((p) => p.id === root.projectId) : undefined;
    segs.push({ label: rootName(root), loc: { kind: "folder", rootId: head.rootId, folderId: null, via: [] }, folderOf: rootTarget, drop: rootTarget, icon: root?.drive && !root.drive.sub ? <DriveIcon kind={root.drive.kind} size={14} /> : root?.kind === "project" ? rootProject && <ProjectIcon project={rootProject} size={14} /> : root?.location?.match(/^(OneDrive|SharePoint)/) ? <Cloud size={14} /> : <HardDrive size={14} /> });
    chain.forEach((step, i) => {
      const node = nodeById(s, step.folderId);
      if (!node) return;
      for (const a of [...ancestorsOf(s, node), node]) {
        const t = { rootId: step.rootId, parentId: a.id };
        segs.push({ label: a.name, loc: { kind: "folder", rootId: step.rootId, folderId: a.id, via: via.slice(0, i) }, folderOf: t, drop: t });
      }
    });
    if (loc.kind === "zip" && zipFile) {
      segs.push({ label: zipFile.name, loc: { kind: "zip", fileId: zipFile.id, dir: "" }, icon: <FileArchive size={14} /> });
      let dir = "";
      for (const part of loc.dir.split("/").filter(Boolean)) {
        dir += `${part}/`;
        segs.push({ label: part, loc: { kind: "zip", fileId: zipFile.id, dir } });
      }
    }
    return segs;
  };
  const pathText = () => segments().map((x) => x.label).join("\\");
  const submitPath = (text: string) => {
    const parts = text.split(/[\\/›]+/).map((p) => p.trim()).filter(Boolean);
    const first = parts[0]?.toLowerCase();
    if (first === "papierkorb") return go({ kind: "trash" });
    if (first === "schnellzugriff") return go({ kind: "quick" });
    if (first === "zuletzt verwendet") return go({ kind: "recent" });
    if (first === "projekte" && projRoots.length) {
      parts.shift();
      if (!parts.length) return go({ kind: "projects" });
    }
    // Ort → Kontext (domain/locate.ts, features/locate/goTo.ts): lokaler Pfad, Sync-Pfad, SharePoint-/OneDrive-Adresse,
    // Freigabelink, App-Pfad – Projekt, Reiter und Ordner wandern mit, die Projektleiste markiert das Projekt
    void goTo(text, { currentRootId: currentRoot?.id ?? ownRoots[0]?.id ?? null });
  };
  const subfolderMenu = (el: HTMLElement, t: Target) => {
    const kids = childrenOf(s, t.rootId, t.parentId).filter((f) => f.kind === "folder").sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
    menu.openBelow(el, kids.length ? kids.map((k) => ({ label: k.name, icon: <FolderOpen size={16} />, onSelect: () => go({ kind: "folder", rootId: t.rootId, folderId: k.id }, { reveal: true }) })) : [{ label: tr("files.noSubfolders"), disabled: true }], tr("onboarding.subfolder"));
  };

  // ------------------------------------------------------------ Darstellung
  // Die Vorschauspalte erscheint erst nach der Doppelklick-Zeit: sonst wird die Liste beim ersten Klick schmaler
  // und der zweite Klick eines Doppelklicks landet daneben. Die Auswahl selbst ist sofort da.
  const peekWanted = !mobile && prefs.preview && selected.length > 0 && !needsSetup && !peekHeld;
  const [peekReady, setPeekReady] = useState(peekWanted);
  useEffect(() => {
    if (!peekWanted) return setPeekReady(false);
    const timer = setTimeout(() => setPeekReady(true), 450);
    return () => clearTimeout(timer);
  }, [peekWanted]);
  const totalSize = (nodes: FileNode[]) => nodes.reduce((sum, n) => sum + (n.kind === "file" ? n.size ?? 0 : isVirtual(n.id) ? 0 : folderStats(s, n.id).size), 0);
  // Wenig Platz (schmales Fenster, offene Projekteigenschaften): Inhalt behält mind. 280 px. Der Navigationsbereich
  // klappt zu einem Knopf ein, wenn neben ihm kein Inhalt mehr Platz hätte; die Vorschau wird vorher schmaler bzw.
  // entfällt (Doppelklick öffnet groß); Befehle wandern ins „…“.
  const treeCollapsed = mobile || fxW < treeW + 280 + 260;
  const wantPeek = !mobile && prefs.preview && selNodes.length > 0 && !needsSetup && peekReady;
  // Vorschau nur, wenn die Liste daneben in Spalten bleibt (ab 420 px zweizeilig): sonst bricht sie beim Auswählen um
  // und die Zeile unter dem Mauszeiger springt (Rückmeldung 26.11.: die Dateivorschau unter einer gewissen Breite
  // abschalten; vgl. F2-Fehler, der am Umbruch hing)
  // Vorrang (#229, Rückmeldung 27.11.: manchmal war die Vorschau sichtbar, die Ordnerübersicht aber nicht): Liste vor Navigationsbereich vor Vorschau – eingeklappter Navigationsbereich (bzw. aufgeklappt statt
  // der Liste) heißt keine Vorschau
  const peekRoom = fxW - treeW - LIST_MIN_WITH_PEEK;
  const peekWidth = wantPeek && !treeCollapsed && peekRoom >= 260 ? Math.min(peekW, peekRoom) : 0;
  const showPeek = peekWidth > 0;
  // wieder Platz für den Navigationsbereich: der statt der Liste aufgeklappte Baum gilt nicht weiter (sonst fehlte die
  // Liste beim nächsten Verkleinern)
  useEffect(() => {
    if (!treeCollapsed) setMobileTree(false);
  }, [treeCollapsed]);
  const narrowCmds = !mobile && (fxW < 760 || calmUi);
  // Schmal: Suche als Lupe, aufgeklappt ersetzt sie die Adresszeile. Grenze so, dass auch im halben Büro-Fenster
  // (754 px mit Symbolleiste, #320) die Adresse ihre Namen ganz zeigt
  const searchIcon = (mobile || fxW < 720) && !searchOpen && !query;
  const searchWide = (mobile || fxW < 720) && !searchIcon;
  const focusSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  };
  const cutIds = useMemo(() => new Set(clip?.mode === "cut" ? clip.ids : []), [clip]);
  const fullNodes = full ? full.ids.map((id) => nodeById(s, id)).filter((n): n is FileNode => !!n && !n.trashedAt) : [];
  // Auch wenn beim Abgleich eine frühere Datei wegfällt, bleibt dieselbe ID offen. Fehlt sie selbst, schließen.
  const fullIndex = full ? fullNodes.findIndex((n) => n.id === full.id) : -1;
  useEffect(() => {
    if (full && fullIndex < 0) {
      appLog("info", "dateien", "Vollansicht geschlossen: Datei nicht mehr verfügbar"); // i18n-ignore (Protokoll)
      setFull(null);
      setFind(null);
    }
  }, [full, fullIndex]);
  const canUp = !!upLoc();
  // Auch die Systemgeste geht genau eine Ebene hoch. Beim Ordnerwechsel eine neue Ebene
  // anmelden, damit das auch mehrmals hintereinander geht (einschließlich ZIP und Gerät).
  const upRef = useRef(up);
  upRef.current = up;
  useEffect(() => {
    if (mobile && canUp) return pushLayer(() => upRef.current());
  }, [mobile, canUp, loc]);
  const single = selNodes.length === 1 ? selNodes[0]! : null;
  const hasSel = real(selNodes).length > 0;

  const command = (label: string, icon: ReactNode, run: () => void, opts: { disabled?: boolean; shortcut?: string } = {}) => <IconBtn label={label} icon={icon} onClick={run} disabled={opts.disabled} shortcut={opts.shortcut} />;

  const tree = (
    <Tree
      s={s}
      ownRoots={ownRoots}
      projectRoots={projRoots}
      rootName={(r) => rootName(r)}
      favorites={favoritesOf(s, rootIds)}
      trashCount={trashOf(s, rootIds).length}
      loc={loc}
      expanded={expanded}
      onToggle={(k) =>
        setExpanded((old) => {
          const n = new Set(old);
          if (n.has(k)) n.delete(k);
          else n.add(k);
          return n;
        })
      }
      onGo={(l) => go(l)}
      onOpenNode={(n) => (n.kind === "folder" ? go({ kind: "folder", rootId: n.rootId, folderId: n.id }) : reveal(n))}
      onDrop={(e, t) => dropTo(e, t === "trash" ? "trash" : { rootId: t.rootId, parentId: t.folderId })}
      onDragOverTarget={(e, t) => dragOverAt(e, t === "trash" ? "trash" : { rootId: t.rootId, parentId: t.folderId })}
      canDrop={canDrop}
      onContext={treeContext}
      onMiddle={tabsHere ? (w) => (w === "thispc" ? pcTab(false) : "node" in w ? folderTab(w.node.rootId, w.node.id, false) : folderTab(w.root.id, w.root.id, false)) : undefined}
      thisPc={pcRoots && { roots: pcRoots, drives: driveList, devices: platform.devices ? deviceList : null }}
    />
  );

  /** Rahmenauswahl: im Leerraum aufziehen, Strg/Umschalt erweitert die Auswahl */
  const startMarquee = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || mobile || (e.target as HTMLElement).closest(".fx-item, .fx-head, button, input")) return;
    const body = e.currentTarget;
    const r0 = body.getBoundingClientRect();
    const origin = { x: e.clientX - r0.left + body.scrollLeft, y: e.clientY - r0.top + body.scrollTop };
    const base = e.ctrlKey || e.metaKey || e.shiftKey ? selected : [];
    if (!peekReady) setPeekHeld(true);
    marqueeMoved.current = false;
    const move = (ev: MouseEvent) => {
      const r = body.getBoundingClientRect();
      const x = Math.max(0, Math.min(body.scrollWidth, ev.clientX - r.left + body.scrollLeft));
      const y = Math.max(0, Math.min(body.scrollHeight, ev.clientY - r.top + body.scrollTop));
      const box = { x: Math.min(origin.x, x), y: Math.min(origin.y, y), w: Math.abs(x - origin.x), h: Math.abs(y - origin.y) };
      if (!marqueeMoved.current && box.w + box.h < 5) return;
      marqueeMoved.current = true;
      if (ev.clientY > r.bottom - 24) body.scrollTop += 16;
      else if (ev.clientY < r.top + 24) body.scrollTop -= 16;
      setMarquee(box);
      const hit: ID[] = [];
      body.querySelectorAll<HTMLElement>(".fx-item").forEach((el) => {
        const b = el.getBoundingClientRect();
        const ix = b.left - r.left + body.scrollLeft;
        const iy = b.top - r.top + body.scrollTop;
        if (ix < box.x + box.w && ix + b.width > box.x && iy < box.y + box.h && iy + b.height > box.y) hit.push(el.dataset.id!);
      });
      setSelected([...new Set([...base, ...hit])]);
      setCursor(hit.at(-1) ?? null);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setMarquee(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // Gerät: Fehler mit Code bzw. „entsperren“ nur, wenn es der Grund sein kann (features/files/deviceError.ts, #233)
  const deviceNote = loc.kind === "device" ? deviceDirText(deviceName, deviceDir.error, { top: !loc.trail.length, empty: deviceDir.entries?.length === 0 }) : null;
  const ablage = loc.kind === "folder" && !hasLocalFiles(loc.rootId) && currentRoot?.storage ? loc.rootId : undefined;
  const ordner = loc.kind === "folder" && loc.folderId ? nodeById(s, loc.folderId) : undefined;
  // Eine gesperrte Ebene betrifft auch früher gelesene Nachfahren. Bei der Lesegrenze ist
  // der Ordnername bekannt, sein Inhalt jedoch noch nicht.
  const pfad = !items.length && ablage ? [currentRoot, ...(ordner ? [...ancestorsOf(s, ordner), ordner] : [])] : [];
  const grund = shownDenied || pfad.some((n) => n?.graph?.extra?.unlesbarSeit) ? tr("files.noAccess")
    : pfad.some((n) => n?.graph?.extra?.nichtGelesen) ? tr("loading.folder") : null;
  const erneut = () => {
    if (loc.kind !== "folder") return;
    if (ablage) void import("../../graph/boot").then((m) => m.graphSync()?.syncNow());
    else void rescanFolder(loc.rootId, loc.folderId);
  };
  const emptyText = searching ? tr("files.noResultsFor", { trim: query.trim() }) : shownDenied ? tr("files.noAccess") : deviceNote ? deviceNote : inTrash ? tr("files.trashIsEmpty") : loc.kind === "quick" ? tr("files.nothingPinnedYet") : loc.kind === "recent" ? tr("files.noFilesYet") : tr("files.thisFolderIsEmpty");

  // Gemeinsame Listen-Eigenschaften: normale Ordner und sehr große Ordner aus dem Index sind dieselbe Liste
  const listProps: Omit<ComponentProps<typeof FileList>, "items"> = {
    s,
    mode: prefs.view,
    compact: bodyWidth < 420 || mobile,
    columns: columns,
    selected: selSet,
    cursor: cursor,
    renaming: renaming,
    cut: cutIds,
    dragging: dragging,
    sort: { key: arrange.sort, dir: arrange.dir },
    onColumnWidth: (key, px) => setColWidths({ ...colWidths, [key]: px }),
    onSort: (k) => setArrange(arrange.sort === k ? { dir: arrange.dir === 1 ? -1 : 1 } : { sort: k, dir: k === "modified" || k === "size" || k === "trashed" ? -1 : 1 }),
    onHeadMenu: (e) => menu.openAt(e, arrangeEntries),
    onGroupToggle: toggleGroup,
    touch: mobile,
    h: {
      onClick: onItemClick,
      onOpen: onItemDoubleClick,
      onPointerDown: onItemPointerDown,
      onToggle: toggleOne,
      onContext: (e, n) => {
        cancelSlowRename();
        // Touch: das lange Drücken übernimmt Auswahl und Menü (Android meldet es zusätzlich als Kontextmenü)
        if (pointer.current === "touch" && press.current) {
          e.preventDefault();
          if (!press.current.long) longPress(n, e.currentTarget as HTMLElement);
          return;
        }
        if (!selSet.has(n.id)) selectOnly(n.id);
        menu.openAt(e, () => itemEntries(n));
      },
      onMiddle: tabsHere ? (n) => !isVirtual(n.id) && folderTab(n.rootId, n.id, false) : undefined,
      onMenuButton: (el, n) => {
        if (!selSet.has(n.id)) selectOnly(n.id);
        menu.openBelow(el, () => itemEntries(n));
      },
      onDragStart,
      onDragEnd,
      onDropOn: (e, n) => (isDeviceNode(n.id) ? deviceDrop(e, deviceEntries.get(n.id)) : dropTo(e, { rootId: n.rootId, parentId: isVirtual(n.id) ? null : n.id })),
      // gerade aufgesprungen, Zeiger ruhig (#231): Ziel ist der gezeigte Ordner selbst
      dropShown: (e) => (loc.kind === "device" ? deviceDrop(e) : currentTarget ? dropTo(e, currentTarget) : undefined),
      dragOverShown: (e) => {
        if (loc.kind === "device") e.dataTransfer.dropEffect = deviceDropOk(e) ? "copy" : "none";
        else if (currentTarget) dragOverAt(e, currentTarget);
      },
      dragOverFolder: (e, n) => {
        if (!isDeviceNode(n.id)) return dragOverAt(e, { rootId: n.rootId, parentId: isVirtual(n.id) ? null : n.id });
        e.dataTransfer.dropEffect = deviceDropOk(e, deviceEntries.get(n.id)) ? "copy" : "none";
      },
      canDrop,
      onRename: commitRename,
    },
  };
  // Unternehmensablage: Ort fürs Team, wenn ihn jedes Gerät erreicht (platform/ablagen-local.ts); sonst nur dieses Gerät
  const connectHere = (root: FileRoot, path: string) =>
    root.kind === "company" ? void connectCompanyFolder(root.id, path, tr("files.locationConnected")) : mutate(tr("files.locationConnected"), (d) => connectLocalRoot(d, root.id, platform.info.deviceId, path));
  const thisDevice = s.devices?.find((d) => d.id === platform.info.deviceId);
  const suggestion = needsSetup && currentRoot?.kind === "company" ? suggestCompanyFolder(s, thisDevice) : null;
  const derivedFrom = currentRoot?.kind === "company" && isDerivedFromMain(currentRoot) ? rootLocalPath(currentRoot, thisDevice) : null;
  // Laufwerk bzw. angehefteter Ordner darauf, Datenträger steckt nicht: Eintrag bleibt, Inhalt nicht
  const absentRoot = driveAbsent ? currentRoot! : null;
  const body = loc.kind === "thispc" ? (
    <div className="fx-body" tabIndex={0} aria-label={tr("drives.thisPc")} onClick={(e) => !(e.target as HTMLElement).closest(".fx-drive") && setPcSel(null)}>
      {driveList ? (
        <ThisPcView
          roots={pcRoots ?? []}
          drives={driveList}
          devices={deviceList}
          onOpenDevice={(d) => go({ kind: "device", device: d.id, name: d.name || tr("drives.portable"), trail: [] })}
          onSelectDevice={(d) => setPcSel(d.id)}
          selected={pcSel}
          name={(r) => rootName(r)}
          onSelect={(r) => setPcSel(r.id)}
          onOpen={(r) => go({ kind: "folder", rootId: r.id, folderId: null })}
          onContext={(e, r) => treeContext(e, { root: r })}
          onMiddle={tabsHere ? (r) => folderTab(r.id, r.id, false) : undefined}
          empty={platform.devices && !deviceList ? <span role="status"><Loading inline /> {tr("common.loading")}</span> : <Empty>{tr("drives.none")}</Empty>}
        />
      ) : <span role="status"><Loading inline /> {tr("common.loading")}</span>}
    </div>
  ) : absentRoot ? (
    <div className="fx-body" tabIndex={0}>
      <Empty icon={absentRoot.drive!.sub ? <FolderOpen size={22} /> : <DriveIcon kind={absentRoot.drive!.kind} size={22} />}>
        <span data-tip={absentRoot.drive!.lastSeen ? tr("drives.lastSeen", { date: fmtDate(absentRoot.drive!.lastSeen) }) : undefined}>{absentTitle(absentRoot, rootName(absentRoot))}</span>
      </Empty>
    </div>
  ) : needsSetup && currentRoot ? (
    <div className="fx-setup">
      <h2>{currentRoot.kind === "company" ? tr("files.connectCompanyStorage") : tr("files.chooseAFolderForMy")}</h2>
      {getMode() === "real" && platform.files ? (
        // Echter Betrieb: wirklichen Ordner wählen (SharePoint-Bibliothek über den OneDrive-Client synchronisiert,
        // Netzlaufwerk oder lokal) – je Gerät gemerkt; die Auswahl oben ist nur für die Beispieldaten (Audit Projekte P2)
        <div className="fx-location">
          {/* nichts erkannt: Vorschlag aus den OneDrive-Sync-Ordnern dieses PCs (domain/company-storage.ts) */}
          {suggestion && (
            <Btn variant="primary" tip={suggestion} onClick={() => connectHere(currentRoot, suggestion)}>
              {tr("files.useSuggestedFolder", { name: folderName(suggestion) })}
            </Btn>
          )}
          <Btn variant={suggestion ? "default" : "primary"} tip={tr("files.pickRealFolderHint")} onClick={() => pickFolder(tr("files.connectFolder"), suggestion ?? undefined).then((path) => path && connectHere(currentRoot, path))}>
            {tr("files.pickRealFolder")}
          </Btn>
        </div>
      ) : (
        <LocationChooser s={s} root={currentRoot} onPick={(l) => mutate(tr("files.locationConnected"), (d) => setRootLocation(d, currentRoot.id, l))} />
      )}
    </div>
  ) : (
    <div
      ref={mergeRefs(listRef, listScroll, toTop.ref)}
      className={`fx-body${listDrop ? " is-drop" : ""}`}
      tabIndex={0}
      aria-label={tr("files.items")}
      onMouseDown={startMarquee}
      onClick={(e) => {
        if (marqueeMoved.current) {
          marqueeMoved.current = false;
          return;
        }
        cancelSlowRename();
        if (!(e.target as HTMLElement).closest(".fx-item, button, input")) setSelected([]);
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest(".fx-item")) return;
        // Umschalt+F10/Menütaste (Tastatur, kein Zeiger): Menü der Auswahl an ihrer Zeile, wie im Explorer
        const keyboard = Date.now() - menuKeyAt.current < 1000 || (e.clientX === 0 && e.clientY === 0);
        menuKeyAt.current = 0;
        const at = keyboard ? (cursor && selSet.has(cursor) ? nodeOf(cursor) : selNodes[0]) : undefined;
        const row = at && listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(at.id)}"]`);
        if (at && row) {
          e.preventDefault();
          return menu.openBelow(row, () => itemEntries(at));
        }
        setSelected([]);
        menu.openAt(e, backgroundEntries());
      }}
      onDragOver={(e) => {
        if (loc.kind === "device") {
          if (!deviceDropOk(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          dragHint(tr("dnd.copyTo", { name: loc.trail.at(-1)?.name ?? deviceName }), e);
          return setListDrop(true);
        }
        if (!canDrop(e) || !currentTarget) return;
        e.preventDefault();
        dragOverAt(e, currentTarget);
        setListDrop(true);
      }}
      onDragLeave={(e) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && setListDrop(false)}
      onDrop={(e) => {
        setListDrop(false);
        if (loc.kind === "device") return deviceDrop(e);
        if (!currentTarget) return;
        e.preventDefault();
        dropTo(e, currentTarget);
      }}
    >
      {rootHint && <HinweisZeile h={rootHint} />}
      {coords && (
        <CoordSection
          s={s}
          found={coords}
          onOpen={(h) => void openHit({ key: `${h.rootId}|${h.rel}`, rootId: h.rootId, rel: h.rel, name: h.name, source: "local", ocr: false, unit: "none", spots: [], more: 0 }, 0)}
          onPick={(r) => setQuery(explicitQuery(r))}
        />
      )}
      {shown.big && loc.kind === "folder" && !searching ? (
        <IndexList rootId={loc.rootId} rel={folderRel} mixed={mixed} dateGroups={grouped ? listGroupsOf : undefined} anchor={anchor} folderId={loc.folderId} keyNav={indexKeys} {...listProps} />
      ) : items.length ? (
        <>
          {searching && contentsOn && (
            <div className="fx-section-head is-names">
              <span>{tr("suche.names")}</span>
              <span className="app-muted app-num">{namesTotal}</span>
            </div>
          )}
          <FileList items={items} groups={listGroups} {...listProps} />
          {namesLimited && (
            <button type="button" className="fx-allnames app-link" onClick={() => setAllNames(true)}>
              {tr("suche.showAllNames", { count: namesTotal })}
            </button>
          )}
        </>
      ) : (searching && contentsOn && contents.hits.length) || coords?.hits.length ? null : loc.kind === "zip" && zipData === null ? (
        <Empty action={<Btn variant="ghost" onClick={() => setZipVersuch((i) => i + 1)}>{tr("activity.retry")}</Btn>}>{tr("files.canTReadArchive")}</Empty>
      ) : loc.kind === "device" && deviceDir.error ? (
        <Empty action={<Btn variant="ghost" onClick={deviceDir.reload}>{tr("activity.retry")}</Btn>}>{deviceNote ?? tr("loading.failed")}</Empty>
      ) : (searching && (indexed?.pending || (contentsOn && contents.loading))) || (loc.kind === "zip" && zipData === undefined) || (loc.kind === "folder" && shown.pending) || (loc.kind === "device" && !deviceDir.entries && !deviceDir.error) ? (
        // Ordner wird gelesen bzw. Suche läuft: Ladeanzeige statt „leer“/„keine Treffer“ (ui/Loading.tsx, erst nach 300 ms)
        <span role="status"><Loading inline /> {tr("common.loading")}</span>
      ) : rootHint && !searching ? null : (
        <Lesestand mitte ablage={ablage} fehler={grund ? { grund, erneut } : undefined}>
          <Empty
            action={
              currentTarget && !searching && !shownDenied ? (
                <span className="fx-empty-actions">
                  <Btn icon={<Upload size={15} />} onClick={() => pickUpload()}>
                    {tr("files.upload")}
                  </Btn>
                  <Btn variant="ghost" icon={<FolderPlus size={15} />} onClick={() => newFolder()}>
                    {tr("common.newFolder")}
                  </Btn>
                </span>
              ) : searching ? (
                <Btn variant="ghost" onClick={() => setQuery("")}>
                  {tr("files.resetSearch")}
                </Btn>
              ) : undefined
            }
          >
            {emptyText}
          </Empty>
        </Lesestand>
      )}
      {/* ohne Namen und ohne Inhalte: nur der eine Leerzustand oben */}
      {searching && contentsOn && (items.length > 0 || contents.hits.length > 0) && (
        <ContentsSection s={s} result={contents} onOpen={(hit, spot) => void openHit(hit, spot)} />
      )}
      <div className="fx-fill" />
      {marquee && <div className="fx-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
      {toTop.button}
    </div>
  );

  // Projekt ohne Ordner (bewusst später verknüpft): knapp anbieten statt leerem Schnellzugriff
  // erster Abgleich läuft: der Projektordner ist nur noch nicht gelesen (sonst stünde „Ordner anlegen“ neben dem Ordner)
  if (projectId && !ownRoots.length && firstReadPending(s))
    return (
      <div className="fx" ref={setRoot}>
        <Empty laden="projectsDrive" icon={<span className="app-btn-spin" aria-hidden />}>{tr("common.checking")}</Empty>
      </div>
    );
  if (projectId && !ownRoots.length) {
    const candidates = (s.folderCandidates ?? []).filter((c) => !c.ignored);
    const link = (candidateId?: ID) => mutate(candidateId ? tr("files.folderLinked") : tr("common.projectFolderCreated"), (d) => void linkProjectFolder(d, projectId, candidateId));
    return (
      <div className="fx" ref={setRoot}>
        <Empty
          laden="projectsDrive"
          icon={<FolderPlus size={22} />}
          action={
            <span className="fx-nofolder-actions">
              <Btn icon={<FolderPlus size={14} />} onClick={() => link()}>
                {tr("common.createFolder")}
              </Btn>
              {candidates.length > 0 && (
                <Btn variant="ghost" icon={<FolderInput size={14} />} onClick={(e) => menu.openBelow(e.currentTarget, candidates.map((c) => ({ label: c.name, icon: <FolderOpen size={16} />, onSelect: () => link(c.id) })), tr("common.existingFolder"))}>
                  {tr("files.linkExisting")}
                </Btn>
              )}
            </span>
          }
        >
          {tr("common.noProjectFolder")}
        </Empty>
        {menu.element}
      </div>
    );
  }

  const oneBar = calmUi && !mobile && loc.kind !== "zip" && !inTrash;
  const openMore = (el: HTMLElement) =>
    menu.openBelow(
      el,
      selNodes.length
        ? () => [...itemEntries(selNodes[0]!), "divider", { label: tr("common.view"), icon: <LayoutGrid size={16} />, items: viewEntries() }, { label: tr("files.sortBy"), icon: <ArrowDownUp size={16} />, items: sortEntries() }, groupEntry()]
        : backgroundEntries(),
    );
  const moreBtn = <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => openMore(e.currentTarget)} />;
  // Handy: eine Zeile unter dem Titel statt Adress- und Befehlsleiste (nur in Ordnern; Papierkorb/ZIP wie bisher)
  const mobileBar = mobile && loc.kind === "folder";
  const newFolderAt = (t: Target): Target | null => {
    let id = "";
    mutate(tr("common.newFolder"), (d) => {
      id = createFolder(d, t.rootId, t.parentId).id;
    });
    return { rootId: t.rootId, parentId: id };
  };
  const upName = (): string | null => {
    const u = upLoc();
    if (!u) return null;
    if (u.kind === "folder") return u.folderId ? (nodeById(s, u.folderId)?.name ?? "") : rootName(rootById(s, u.rootId));
    return tr("common.projects");
  };
  const sortName = { name: "Name", modified: tr("files.dateModified"), type: tr("common.type2"), size: tr("files.size") }[arrange.sort as string] ?? "Name";

  const searchField = (
        <label className={`app-search fx-search${searching ? " is-active" : ""}${searchWide ? " is-wide" : ""}`}>
          <Search size={15} />
          <input
            ref={searchRef}
            autoFocus={searchWide}
            onBlur={() => !query && setSearchOpen(false)}
            value={query}
            placeholder={loc.kind === "folder" ? tr("files.search", { slice: (nodeById(s, loc.folderId)?.name ?? rootName(currentRoot)).slice(0, 24) }) : tr("common.search")}
            aria-label={tr("common.search")}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected([]);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
                listRef.current?.focus();
              } else if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                listRef.current?.focus();
                if (items[0]) selectOnly(items[0].id);
              }
            }}
          />
          {searching && (
            <button type="button" className="app-icon-btn is-small" aria-label={tr("common.clearSearch2")} data-tip={tr("common.clearSearch2")} onClick={() => (setQuery(""), setSearchOpen(false))}>
              <X size={13} />
            </button>
          )}
        </label>
  );
  return (
    <ZipActionsContext.Provider value={zipActions}>
    <DeviceFiles.Provider value={deviceRef}>
    <div className="fx" ref={setRoot}>
      {/* Handy: eine Zeile (Elternordner, Ordner ▾ bzw. Sortierung, Suche, …); Suche ersetzt sie, solange sie offen ist */}
      {mobileBar &&
        (searchOpen || query ? (
          <div className="app-toolbar fx-msearch">{searchField}</div>
        ) : (
          <FilesBar
            parent={canUp ? upName() : null}
            onUp={up}
            title={loc.kind === "folder" && loc.folderId ? (nodeById(s, loc.folderId)?.name ?? null) : null}
            path={segments().map((x) => ({ label: x.label, run: () => go(x.loc, { reveal: true }) }))}
            sort={`${sortName} ${arrange.dir === 1 ? "↑" : "↓"}`}
            sortEntries={arrangeEntries}
            onSearch={() => setSearchOpen(true)}
            more={openMore}
          />
        ))}
      {/* Adresszeile */}
      {!mobileBar && (
      <div className="app-toolbar fx-nav" ref={navRef}>
        {treeCollapsed && <IconBtn label={tr("common.folder")} icon={<FolderTree size={17} />} on={mobileTree} onClick={() => setMobileTree((v) => !v)} />}
        <IconBtn label={tr("common.back")} shortcut="Alt ←" icon={<ArrowLeft size={16} />} disabled={!hist.back.length} onClick={back} />
        {!mobile && <IconBtn label={tr("files.forward")} shortcut="Alt →" icon={<ArrowRight size={16} />} disabled={!hist.fwd.length} onClick={forward} />}
        <IconBtn label={tr("files.parentFolder")} shortcut="Alt ↑" icon={<ArrowUp size={16} />} disabled={!canUp} onClick={up} />
        {searchWide ? null : editPath !== null ? (
          <form
            className="fx-address is-edit"
            onSubmit={(e) => {
              e.preventDefault();
              setEditPath(null);
              submitPath(editPath);
            }}
          >
            <input
              autoFocus
              className="app-bare"
              value={editPath}
              aria-label={tr("files.path")}
              spellCheck={false}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setEditPath(e.target.value)}
              onBlur={() => setEditPath(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setEditPath(null);
                  listRef.current?.focus();
                }
              }}
            />
          </form>
        ) : (
          <div className="fx-address" onClick={(e) => e.target === e.currentTarget && setEditPath(pathText())} data-tip={tr("files.clickToEnterAPath")}>
            {segments().map((seg, i, all) => (
              <span key={i} className={`fx-crumb-wrap${i === all.length - 1 ? " is-last" : ""}`}>
                <button
                  type="button"
                  className={`fx-crumb${i === all.length - 1 ? " is-last" : ""}`}
                  onClick={() => go(seg.loc, { reveal: true })}
                  onDragOver={(e) => {
                    if (seg.drop && canDrop(e)) {
                      e.preventDefault();
                      dragOverAt(e, seg.drop);
                      e.currentTarget.classList.add("is-drop");
                    }
                  }}
                  onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
                  onDrop={(e) => {
                    e.currentTarget.classList.remove("is-drop");
                    if (seg.drop) {
                      e.preventDefault();
                      dropTo(e, seg.drop);
                    }
                  }}
                >
                  {seg.icon}
                  <span className="app-ellipsis">{seg.label}</span>
                </button>
                {seg.folderOf && (
                  <button type="button" className="fx-crumb-sep" aria-label={tr("files.subfoldersOf", { label: seg.label })} data-tip={tr("files.subfoldersOf", { label: seg.label })} onClick={(e) => subfolderMenu(e.currentTarget, seg.folderOf!)}>
                    <ChevronRight size={14} />
                  </button>
                )}
                {!seg.folderOf && i < all.length - 1 && <ChevronRight size={14} className="fx-crumb-sep is-static" />}
              </span>
            ))}
            <div className="fx-address-fill" onClick={() => setEditPath(pathText())} />
          </div>
        )}
        {searchIcon ? (
          <IconBtn label={tr("common.search")} shortcut={kbd("Mod F")} icon={<Search size={16} />} onClick={() => setSearchOpen(true)} />
        ) : (
          searchField
        )}
        {searching && contents && (
          <button type="button" className={`fx-ctoggle${prefs.contents ? " is-on" : ""}`} aria-pressed={!!prefs.contents} data-tip={tr("suche.contentsTip")} onClick={() => setPrefs({ contents: !prefs.contents })}>
            {tr("suche.contents")}
            <span className="fx-ctoggle-n app-num">{contents.capped ? `${contents.total}+` : contents.total}</span>
            {contents.loading && <span className="fx-ctoggle-busy" aria-hidden />}
          </button>
        )}
        {oneBar && (
          <>
            <IconBtn label={tr("files.upload")} icon={<Upload size={16} />} disabled={!currentTarget} onClick={() => pickUpload()} />
            {moreBtn}
            <button
              type="button"
              className="app-btn is-primary fx-new-icon"
              disabled={!currentTarget}
              aria-haspopup="menu"
              aria-label={tr("common.new")}
              data-tip={tr("common.new")}
              onClick={(e) => menu.openBelow(e.currentTarget, newEntries(currentTarget), tr("common.new"))}
            >
              <Plus size={16} />
            </button>
          </>
        )}
      </div>
      )}

      {/* Befehlsleiste – ruhig (Desktop, normale Ordner): Neu, Hochladen und „…“ stehen als Symbole in der Adresszeile */}
      {!oneBar && !mobileBar && (
      <div className="app-toolbar fx-commands">
        {loc.kind === "zip" && zipFile ? (
          <>
            <Btn variant="primary" icon={<PackageOpen size={15} />} onClick={() => void extract(zipFile, parentTarget(zipFile), { into: true })} tip={tr("files.intoTheFolder", { extractFolderName: extractFolderName(s, zipFile.rootId, zipFile.parentId, zipFile.name) })}>
              {tr("files.extractAll")}
            </Btn>
            {!mobile && (
              <Btn icon={<FolderInput size={15} />} onClick={() => setDialog({ type: "extract", zipId: zipFile.id })}>
                {tr("files.extractTo4")}
              </Btn>
            )}
            {!mobile && !narrowCmds && (
              <>
                <span className="app-sep" />
                {command(tr("files.extract"), <PackageOpen size={16} />, () => void extract(zipFile, parentTarget(zipFile), { paths: selNodes.map((n) => parseZipNodeId(n.id)!.path), strip: searching ? undefined : loc.dir }), { disabled: !selNodes.length })}
                {command(tr("common.download"), <Download size={16} />, () => void downloadFromZip(zipFile, selNodes.map((n) => parseZipNodeId(n.id)!.path)), { disabled: !selNodes.length })}
              </>
            )}
          </>
        ) : inTrash ? (
          <>
            <Btn icon={<RotateCcw size={15} />} disabled={!selNodes.length && !items.length} onClick={() => restore(selNodes.length ? selNodes : items)}>
              {selNodes.length ? tr("common.restore") : tr("files.restoreAll")}
            </Btn>
            <Btn variant="ghost" className="is-danger" icon={<Trash2 size={15} />} disabled={!selNodes.length} onClick={() => purge(selNodes)}>
              {tr("common.deletePermanently")}
            </Btn>
            <span className="app-sep" />
            <Btn variant="ghost" disabled={!items.length} onClick={clearTrash}>
              {tr("files.emptyTrash")}
            </Btn>
          </>
        ) : (
          <>
            <button
              type="button"
              className="app-btn is-primary"
              disabled={!currentTarget}
              aria-haspopup="menu"
              onClick={(e) => menu.openBelow(e.currentTarget, newEntries(currentTarget), tr("common.new"))}
            >
              <Plus size={15} /> {tr("common.new")}
            </button>
            <Btn icon={<Upload size={15} />} disabled={!currentTarget} onClick={() => pickUpload()} tip={tr("files.uploadFilesOrDragThem")}>
              {mobile ? null : tr("files.upload")}
            </Btn>
            {!mobile && !narrowCmds && (
              <>
                <span className="app-sep" />
                {command(tr("common.cut"), <Scissors size={16} />, () => toClipboard("cut", selNodes), { disabled: !hasSel, shortcut: kbd("Mod X") })}
                {command(tr("common.copy"), <Copy size={16} />, () => toClipboard("copy", selNodes), { disabled: !hasSel, shortcut: kbd("Mod C") })}
                {command(tr("files.paste"), <ClipboardPaste size={16} />, () => paste(), { disabled: !clip || !currentTarget, shortcut: kbd("Mod V") })}
                {command(tr("common.rename"), <Pencil size={16} />, () => (single ? startRename(single) : selNodes[0] && startRename(selNodes[0])), { disabled: !hasSel || (!!single && isVirtual(single.id)), shortcut: "F2" })}
                {command(tr("common.delete"), <Trash2 size={16} />, () => trash(selNodes), { disabled: !hasSel, shortcut: kbd("Del") })}
                <span className="app-sep" />
                {command(tr("common.download"), <Download size={16} />, () => void download(selNodes), { disabled: !selNodes.length })}
                {command(tr("files.moveOrCopyTo"), <FolderInput size={16} />, () => setDialog({ type: "move", ids: real(selNodes).map((n) => n.id) }), { disabled: !hasSel })}
                {single && isZip(single) && single.content?.type === "blob"
                  ? command(tr("files.extract2"), <PackageOpen size={16} />, () => void extract(single, parentTarget(single), { into: true }))
                  : command(tr("files.compressToZip"), <FileArchive size={16} />, () => void compress(selNodes), { disabled: !hasSel })}
              </>
            )}
          </>
        )}
        <span className="app-spacer" />
        {!mobile && !narrowCmds && (
          <>
            <button type="button" className="app-btn is-ghost" onClick={(e) => menu.openBelow(e.currentTarget, arrangeEntries(), tr("common.sort"))} aria-haspopup="menu">
              <ArrowDownUp size={15} /> {tr("common.sort")}
            </button>
            <Segments
              label={tr("common.view")}
              value={prefs.view}
              onChange={(v) => setPrefs({ view: v })}
              options={[
                { value: "details", label: <Rows3 size={14} />, tip: tr("common.details") },
                { value: "list", label: <List size={14} />, tip: tr("files.list") },
                { value: "tiles", label: <LayoutGrid size={14} />, tip: tr("files.tiles") },
              ]}
            />
            <IconBtn label={tr("files.previewPane")} shortcut="Alt P" icon={<PanelRight size={16} />} on={prefs.preview} onClick={() => setPrefs({ preview: !prefs.preview })} />
          </>
        )}
        {moreBtn}
      </div>
      )}

      {/* Navigationsbereich | Inhalt | Vorschau */}
      <Panes className="fx-panes">
        {treeCollapsed ? (
          mobileTree ? (
            <Pane className="fx-tree-pane" label={tr("common.folder")}>
              {tree}
            </Pane>
          ) : null
        ) : (
          <>
            <Pane width={treeW} className="fx-tree-pane" label={tr("files.navigationPane")}>
              {tree}
            </Pane>
            <Divider label={tr("files.navigationPane")} value={treeW} min={170} max={440} onChange={setTreeW} onReset={resetTreeW} />
          </>
        )}
        {!(treeCollapsed && mobileTree) && (
          <Pane className="fx-main" label={tr("common.content")}>
            <div ref={bodyRef} className="fx-main-inner">
              {body}
            </div>
            {!needsSetup && (
              <div className="fx-status" role="status">
                <span className="app-num">
                  {tr("files.items2", { count: items.length })}
                </span>
                {selNodes.length > 0 && (
                  <span className="app-num">
                    {selNodes.length} {tr("files.selected")} {fmtSize(totalSize(selNodes))}
                  </span>
                )}
                {selNodes.length === 0 && loc.kind === "folder" && items.length > 0 && <span className="app-num">{fmtSize(totalSize(items))}</span>}
                {/* Unternehmensablage ohne eigenen Ort = Bibliothek der Hauptablage: Herkunft zeigen, selbst wählen lassen */}
                {currentRoot?.kind === "company" && isDerivedFromMain(currentRoot) && (
                  <span className="fx-derived" title={derivedFrom ?? currentRoot.location}>
                    {tr("files.companyDetected", { place: detectedFrom(currentRoot, derivedFrom) })}
                    {getMode() === "real" && platform.files && hasRight(s, "editTemplates") && (
                      <>
                        {" · "}
                        <button type="button" className="fx-derived-change" onClick={() => void pickFolder(tr("files.connectFolder"), derivedFrom ?? undefined).then((path) => path && connectHere(currentRoot, path))}>
                          {tr("files.companyFromMainChange")}
                        </button>
                      </>
                    )}
                    {/* nur die Hauptablage ist hier synchronisiert: der Rest der Bibliothek online */}
                    {onFallback(currentRoot, thisDevice, storageLocalPath) && (
                      <>
                        {" · "}
                        <button type="button" className="fx-derived-change" onClick={() => openAppLink(currentRoot.storage!.url)}>
                          {tr("files.libraryOnline")}
                        </button>
                      </>
                    )}
                  </span>
                )}
                {/* Unternehmensablage fürs Team (.bergwork/ablagen.json): wer sie verwaltet, kann sie ändern */}
                {currentRoot?.kind === "company" && currentRoot.team === "shared" && !isDerivedFromMain(currentRoot) && (
                  <span className="fx-derived" title={currentRoot.location}>
                    {tr("abl.shared")}
                    {getMode() === "real" && platform.files && canManageCompany(s.people.find((p) => p.id === s.me), s) && (
                      <>
                        {" · "}
                        <button type="button" className="fx-derived-change" onClick={() => void pickFolder(tr("files.connectFolder")).then((path) => path && connectHere(currentRoot, path))}>
                          {tr("files.companyFromMainChange")}
                        </button>
                      </>
                    )}
                  </span>
                )}
                {loc.kind === "zip" && zipData && (
                  <span className="app-muted app-num">
                    ZIP · {fmtSize(zipStats(zipData.entries).size)} {tr("files.packed")} {fmtSize(zipStats(zipData.entries).packed)}
                  </span>
                )}
                {clip && <span className="app-muted">{clip.ids.length} {clip.mode === "cut" ? "ausgeschnitten" : tr("common.copied")}</span>}
                <span className="app-spacer" />
                {currentRoot && syncStatus(currentRoot)}
              </div>
            )}
          </Pane>
        )}
        {showPeek && (
          <>
            <Divider label={tr("common.preview")} side="end" value={peekW} min={260} max={760} onChange={setPeekW} onReset={resetPeekW} />
            <Pane width={peekWidth} className="fx-peek-pane" label={tr("common.preview")}>
              <div
                className="fx-peek-menu-host"
                style={{ display: "contents" }}
                onContextMenu={(e) => {
                  // Rechtsklick in die Vorschau = Menü des gezeigten Elements (wie Explorer-Vorschaufenster)
                  if ((e.target as HTMLElement).closest("input, textarea") || selNodes.length !== 1) return;
                  menu.openAt(e, () => itemEntries(selNodes[0]!));
                }}
              >
              <PreviewPane
                nodes={selNodes}
                onClose={() => setSelected([])}
                onFull={open}
                onDownload={(n) => void download(n)}
                onMenu={(el, n) => menu.openBelow(el, () => itemEntries(n))}
                onOpenFolder={reveal}
                onFavorite={(n) => favorite([n], !isFavorite(s, n))}
                onShare={(n) => setDialog({ type: "share", node: n })}
              />
              </div>
            </Pane>
          </>
        )}
      </Panes>

      {full && fullIndex >= 0 && mobile && (
        <MobileFullView
          s={s}
          nodes={fullNodes}
          index={fullIndex}
          onIndex={(i) => {
            setFull({ ids: fullNodes.map((n) => n.id), id: fullNodes[i]!.id });
            selectOnly(fullNodes[i]!.id);
          }}
          onClose={() => setFull(null)}
          onShare={(n) => setDialog({ type: "share", node: n })}
          openIn={(n) => {
            const root = rootById(s, n.rootId);
            const office = n.kind === "file" ? officeAppOf(n.name) : null;
            const web = office && root ? officeWebUrl(s, root, n) : null;
            return [
              web && office ? { label: tr("common.openIn", { APP_NAMES: APP_NAMES[office] }), icon: <AppMark app={office} />, onSelect: () => openAppLink(web) } : null,
              root ? { label: tr("mobil3.openInBrowser"), icon: <Cloud size={16} />, onSelect: () => openAppLink(fileWebUrl(s, root, n)) } : null,
              { label: tr("common.download"), icon: <Download size={16} />, onSelect: () => void download([n]) },
            ];
          }}
          onDelete={(n) => trash([n])}
          onMenu={(el, n) => menu.openBelow(el, () => itemEntries(n))}
          onOpenFolder={reveal}
        />
      )}
      {full && fullIndex >= 0 && !mobile && (
        <FullView
          nodes={fullNodes}
          index={fullIndex}
          onIndex={(i) => {
            setFull({ ids: fullNodes.map((n) => n.id), id: fullNodes[i]!.id });
            selectOnly(fullNodes[i]!.id);
          }}
          onClose={() => {
            setFull(null);
            setFind(null);
            requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
          }}
          find={
            find && find.nodeId === full.id ? (
              <FindBar nodeId={find.nodeId} hit={find.hit} spot={find.spot} onSpot={(spot) => setFind({ ...find, spot })} />
            ) : undefined
          }
          onDownload={(n) => void download(n)}
          onMenu={(el, n) => menu.openBelow(el, () => itemEntries(n))}
          onOpenFolder={reveal}
        />
      )}

      <input
        ref={uploadRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) void upload(fromFileList(e.target.files), uploadTarget.current ?? currentTarget);
          e.target.value = "";
        }}
      />
      <input
        ref={folderUploadRef}
        type="file"
        multiple
        hidden
        {...({ webkitdirectory: "" } as object)}
        onChange={(e) => {
          if (e.target.files) void upload(fromFileList(e.target.files), uploadTarget.current ?? currentTarget);
          e.target.value = "";
        }}
      />

      {mobile && (
        <input
          ref={photoRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            // Kamera liefert „image.jpg“: Name mit Datum vorschlagen (nachher wie jede Datei umbenennbar)
            const list = [...(e.target.files ?? [])].map((f) => (/^(image|photo|img)[\w-]*\.(jpe?g|png|heic)$/i.test(f.name) ? new File([f], `${tr("mobil3.photoName", { date: photoStamp() })}.${f.name.split(".").pop()}`, { type: f.type }) : f));
            if (list.length) void upload(fromFileList(list as unknown as FileList), uploadTarget.current ?? currentTarget);
            e.target.value = "";
          }}
        />
      )}
      {mobileBar && !selected.length && <FilesFab label={tr("common.new")} disabled={!currentTarget} onClick={() => setNewOpen(true)} />}
      {newOpen && currentTarget && (
        <NewSheet
          s={s}
          roots={pickRoots}
          target={currentTarget}
          entries={newEntries}
          onPhoto={(t) => {
            uploadTarget.current = t;
            photoRef.current?.click();
          }}
          onUpload={(t) => pickUpload(t)}
          onNewFolder={newFolderAt}
          onClose={() => setNewOpen(false)}
        />
      )}
      {mobileBar && selected.length > 0 && (
        <SelectionMode
          title={tr("mobil.selected", { count: selected.length })}
          toggleAll={{ label: selected.length === items.length ? tr("mobil.selectNone") : tr("mobil.selectAll"), run: () => setSelected(selected.length === items.length ? [] : items.map((n) => n.id)) }}
          closeLabel={tr("mobil.endSelection")}
          onClose={() => setSelected([])}
          actions={[
            { label: tr("mobil3.share"), icon: <Share2 size={22} />, disabled: selNodes.length !== 1 || isVirtual(selNodes[0]!.id), run: () => selNodes[0] && setDialog({ type: "share", node: selNodes[0] }) },
            { label: tr("mobil3.moveMode"), icon: <FolderInput size={22} />, disabled: !real(selNodes).length, run: () => setPicker({ ids: real(selNodes).map((n) => n.id), mode: "move" }) },
            { label: tr("mobil3.copyMode"), icon: <Copy size={22} />, disabled: !real(selNodes).length, run: () => setPicker({ ids: real(selNodes).map((n) => n.id), mode: "copy" }) },
            { label: tr("common.delete"), icon: <Trash2 size={22} />, danger: true, disabled: !real(selNodes).length, run: () => trash(selNodes) },
            { label: tr("mobil.more"), icon: <MoreHorizontal size={22} />, run: (el) => selNodes[0] && menu.openBelow(el, () => itemEntries(selNodes[0]!)) },
          ]}
        />
      )}
      {(picker || (mobile && dialog?.type === "move")) && (
        <FolderPicker
          s={s}
          roots={pickRoots}
          initial={currentTarget}
          exclude={new Set(picker?.ids ?? (dialog?.type === "move" ? dialog.ids : []))}
          mode={picker?.mode ?? "move"}
          count={(picker?.ids ?? (dialog?.type === "move" ? dialog.ids : [])).length}
          onPick={(t, mode) => transfer(picker?.ids ?? (dialog?.type === "move" ? dialog.ids : []), t, mode)}
          onNewFolder={newFolderAt}
          onClose={() => (setPicker(null), dialog?.type === "move" && setDialog(null))}
        />
      )}
      {dialog?.type === "conflict" && <ConflictDialog names={dialog.names} mode={dialog.mode} targetName={dialog.targetName} onResolve={dialog.run} onClose={() => (dialog.onClose?.(), setDialog(null))} />}
      {dialog?.type === "props" && <PropertiesDialog s={s} node={dialog.node ? nodeById(s, dialog.node.id) ?? dialog.node : null} root={rootById(s, dialog.rootId)} many={dialog.many} onClose={() => setDialog(null)} />}
      {dialog?.type === "move" && !mobile && (
        <MoveDialog
          s={s}
          roots={pickRoots}
          count={dialog.ids.length}
          initial={currentTarget}
          exclude={new Set(dialog.ids)}
          onPick={(t, mode) => {
            const ids = dialog.ids;
            setDialog(null);
            transfer(ids, t, mode);
          }}
          onNewFolder={(t) => {
            let id = "";
            mutate(tr("common.newFolder"), (d) => {
              id = createFolder(d, t.rootId, t.parentId).id;
            });
            return { rootId: t.rootId, parentId: id };
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {zipView && (
        <FullView
          nodes={[zipView]}
          index={0}
          onIndex={() => {}}
          onClose={closeZipView}
          onDownload={(n) => zipFile && void downloadFromZip(zipFile, n.map((x) => parseZipNodeId(x.id)!.path))}
          onMenu={(el, n) => menu.openBelow(el, () => itemEntries(n))}
          onOpenFolder={closeZipView}
        />
      )}
      {dialog?.type === "extract" && nodeById(s, dialog.zipId) && (
        <MoveDialog
          s={s}
          roots={pickRoots}
          count={1}
          title={dialog.paths ? tr("files.extractTo5") : tr("files.extractTo6", { name: nodeById(s, dialog.zipId)!.name })}
          saveLabel={dialog.paths ? tr("files.extract") : tr("files.extract2")}
          initial={parentTarget(nodeById(s, dialog.zipId)!)}
          exclude={new Set()}
          onPick={(t) => {
            const d = dialog;
            setDialog(null);
            void extract(nodeById(s, d.zipId)!, t, d.paths ? { paths: d.paths, strip: d.strip ?? (d.paths.length === 1 ? d.paths[0]!.slice(0, d.paths[0]!.replace(/\/$/, "").lastIndexOf("/") + 1) : undefined) } : {});
          }}
          onNewFolder={(t) => {
            let id = "";
            mutate(tr("common.newFolder"), (d) => {
              id = createFolder(d, t.rootId, t.parentId).id;
            });
            return { rootId: t.rootId, parentId: id };
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "device-copy" && (
        <MoveDialog
          s={s}
          roots={pickRoots}
          count={dialog.items.length}
          title={tr("drives.copyTo")}
          saveLabel={tr("common.copy")}
          initial={homeLoc.kind === "folder" ? { rootId: homeLoc.rootId, parentId: null } : { rootId: pickRoots[0]?.id ?? "", parentId: null }}
          exclude={new Set()}
          onPick={(t) => {
            const items = dialog.items;
            setDialog(null);
            void copyFromDevice(items, t);
          }}
          onNewFolder={(t) => {
            let id = "";
            mutate(tr("common.newFolder"), (d) => {
              id = createFolder(d, t.rootId, t.parentId).id;
            });
            return { rootId: t.rootId, parentId: id };
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "share" && <ShareDialog s={s} node={dialog.node} onClose={() => setDialog(null)} />}
      {dialog?.type === "versions" && <VersionsDialog s={s} node={dialog.node} onClose={() => setDialog(null)} />}
      {dialog?.type === "location" && rootById(s, dialog.rootId) && (
        <LocationDialog
          s={s}
          root={rootById(s, dialog.rootId)!}
          onPick={(l) => {
            mutate(tr("files.locationChanged"), (d) => setRootLocation(d, dialog.rootId, l));
            setDialog(null);
            toast(tr("files.locationConnected"));
          }}
          onDisconnect={() => {
            mutate(tr("files.locationDisconnected"), (d) => setRootLocation(d, dialog.rootId, ""));
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {menu.element}
    </div>
    </DeviceFiles.Provider>
    </ZipActionsContext.Provider>
  );
}


/**
 * Touch: Das Menü nach langem Druck öffnet unter dem Finger; der Klick beim Loslassen darf dort keinen Eintrag
 * auslösen (Geister-Tipp, z. B. „Senden an“). Klicks bis kurz nach dem Loslassen werden verschluckt.
 */
function swallowReleaseClick() {
  const stop = (ev: Event) => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  document.addEventListener("click", stop, true);
  const release = () => {
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    setTimeout(() => document.removeEventListener("click", stop, true), 350);
  };
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
}

/** „2026-11-23 10-12“ für vorgeschlagene Fotonamen (Doppelpunkte sind in Dateinamen nicht erlaubt) */
function photoStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
}
