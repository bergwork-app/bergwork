import { addressName } from "../../domain/address-list";
import { beginMailDragOut, nativeDragOut } from "./dragOut";
import { nachladen } from "../../ui/nachladen";
// Mail (Outlook-Ersatz): Ordner | Nachrichtenliste (nach Konversation) | Lesebereich nur bei Auswahl.
// Persönlich = mein Postfach, Unternehmen = Firmenpostfach, Projekt = alle Konversationen des Projekts.

import { MailZeichen } from "./zeichen";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Archive, MessagesSquare, Rows3, ClipboardPaste, Plus, ArrowDownLeft, ArrowLeftRight, ArrowUpDown, ArrowUpRight, CheckCircle2, ChevronDown, FolderKanban, ListFilter, ChevronRight, File, Flag, FolderClosed, Inbox, Layers, Mail, MailOpen, MoreHorizontal, Paperclip, PenSquare, Search, Send, Settings2, SlidersHorizontal, Trash2, Users, X,
} from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import type { ID, MailFolder, State } from "../../domain/types";
import type { ViewProps } from "../registry";
import { getMode, getState, mutate, useAppState } from "../../store/store";
import { getMainNav, openItem, selectItem, usePane, usePaneGate, usePaneNav } from "../../store/nav";
import { compareMailFolders, folderSuggestion, hiddenMailFolders, linkableFolder, linkOutlookFolder, mailFolderName, setMailFolderHidden, unlinkOutlookFolder } from "../../domain/mail";
import { settledText } from "../../domain/mail-why";
import { startDrag } from "../../ui/dnd";
import { COMPANY_INBOX, companyInboxAddress, companyInboxFolder } from "../../domain/company-inbox";
import { companyInboxCount } from "../../domain/intake";
import { visibleCompanyMailbox } from "../../domain/mailbox-access";
import { Building2 } from "../../ui/icons";
import { EyeOff, Eye, Unlink, Sparkles } from "../../ui/icons";
import { deviceValue, recall, remember, setDeviceValue, useRemembered, useRememberedScroll } from "../../ui/remember";
import { ladeGliederung } from "./gliederungLaden";
import { konversationZu, merke, sitzVon, type Gezeigt } from "./kennung";
import { jetzigeKennung } from "../../domain/kennung-umzug";
import { antwortNonce } from "./antwortAnfrage";
import { LAYOUT_START, STANDARD_DARSTELLUNG, type Darstellung } from "./darstellung";
import { scrollToEdge, useListJump } from "../../ui/scrollJump";
import { focusIfStill, listFocusFollow, whenDrawn } from "../../ui/whenDrawn";
import { contextMailboxes, countIn, hideAssignedInInbox, inboxCount, inFolder, listConversations, unreadIn, type Conversation, type DraftInput, type ProjectFolderKey } from "../../domain/mail-actions";
import { isEmptyQuery, matchesMail, parseMailQuery } from "../../domain/mail-search";
import { categoryColor, conversationCategories, conversationDue, dueState, emptyTrashFolder, mailCategories, forwardAsAttachmentInput, markFolderRead } from "../../domain/mail-tools";
import { outlookCompose } from "../../domain/m365";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { openProjectPick } from "../../store/projectPick";
import "../../i18n/projektwahl";
import { usePopover } from "../../ui/popover";
import { inShell, overlayOpen } from "../../ui/keys";
import { openInEntry } from "../m365/OpenIn";
import { SearchPanel } from "./SearchPanel";
import { OlderSearch } from "./OlderSearch";
import { loadOlderOnce } from "./olderFolder";
import { AeltereLaden, zeigtAeltere } from "./aeltere";
import { platform } from "../../platform";
import { appLog } from "../../platform/applog";
import { countAnyway, mailsCountAsOpen, personalMailboxId, project, projectTitle } from "../../domain/selectors";
import { DAY, fmtRelative, startOfDay, startOfWeek } from "../../domain/dates";
import { CONVERSATION_MIME, conversationsOf, useDropTargets } from "./drag";
import { beginNative, endNative, useDragSource } from "../../ui/dnd";
import { assignConversations, bulk, moveConversations } from "./bulk";
import { Avatar, Checkbox, Empty, IconBtn, ProjectIcon, ProjectTag, Segments, tagClass, useMobile, Btn } from "../../ui/primitives";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { MenuButton, type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "./touchMenu";
import { richSendHere, setRichSendHere } from "./sendMode";
import { archive, convMenu, convState, countAnywayEntries, settledRowTip, fmtDue, flagEntries, markRead, moveTo, outlookSettingsEntries, printConversation, toggleDone, trash, type ConvRef, type ReplyMode } from "./actions";
import { Reader } from "./Reader";
import { setOutlookFolder } from "../../domain/workspace";
import { clipEntries, consumeCut, getAppClipboard, pasteNow, useAppClipboard, useClipTarget } from "../../ui/clipboard";
import { describeConversations } from "./describe";
import { Composer, loadComposer } from "./composer-lazy";
import { loadAttachments } from "./attachments-lazy";
import { whenPainted } from "../../platform/after-paint";
import { mailSignature as signature } from "../../domain/signature";
import { onCompose, takeCompose, type ComposeRequest } from "./outbox";
import { ctxKey, takeParked } from "./draftSession";
import { useDropZone } from "../../ui/dnd";
// Ablageziele nachgeladen, nach dem ersten Bild vorgewärmt (features/dnd/lazyTargets.ts, #264)
import { targetsNow } from "../dnd/lazyTargets";
import { useWidth } from "./useWidth";
import "./mail.css";
import { t as tr } from "../../i18n";
import { useNoticeRefs } from "../../shell/noticeBadge";
import { NoticeDot } from "../../shell/NoticeFlag";
import { flaggedIds } from "../../domain/notice-flags";
import { kbd } from "../../i18n/keys";
import { Windowed } from "../../ui/windowed";
import { prefetchMailViews } from "./mailView";
import { DetailBack } from "../../ui/detail";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { awaitingReplies, markNoReplyDone, noReplyDays } from "../../domain/no-reply";
import { SwipeRow, type SwipeAction } from "@bergwork/schliff/touch/SwipeRow";
import { SelectionMode } from "@bergwork/schliff/touch/SelectionMode";
import { useLongPress } from "@bergwork/schliff/touch/longPress";
import { makeSuggester } from "../../domain/mail-suggest";
import { undoThis } from "../../store/store";
import { Check } from "../../ui/icons";
import "../../i18n/mobil";
import { clickSelect, hasMods, keySelect, modsOf, type Selection } from "../../ui/selection";
import { useViewPref, useViewSurface } from "../../ui/ansicht";
import { DELETE_ASK } from "../../domain/delete-guard";
import "../../i18n/auswahl";
import "../../i18n/verlauf";
import { Loading } from "../../ui/Loading";
import { useLaden } from "../../store/laden";

// Projekt zuordnen am Handy: Zielwähler als Blatt (nachgeladen)
const ProjectSheet = nachladen("mail-projektwahl", () => import("./ProjectSheet"));
// Darstellung „Verlauf“ (Mail als Chat, docs/MAIL-VERLAUF.md): nachgeladen, wenn gewählt
const VerlaufMail = nachladen("mail-verlauf", () => import("./verlauf/VerlaufMail"), { platzhalter: <Loading fill />, beiFehler: "werfen" });

type Filter = "all" | "unread" | "open" | "attachments" | "flagged" | "noreply";
type Sort = "date-desc" | "date-asc" | "from" | "subject";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", get label() { return tr("common.all"); } },
  { value: "unread", get label() { return tr("mail.unread"); } },
  { value: "open", get label() { return tr("common.open"); } },
  { value: "attachments", get label() { return tr("mail.attachments"); } },
  { value: "flagged", get label() { return tr("mail.flagged"); } },
  // eigene Mails an Externe ohne Antwort seit N Tagen (domain/no-reply.ts, Nice-to-have M6)
  { value: "noreply", get label() { return tr("mail.noReply"); } },
];

const SORTS: { value: Sort; label: string }[] = [
  { value: "date-desc", get label() { return tr("mail.newestFirst"); } },
  { value: "date-asc", get label() { return tr("mail.oldestFirst"); } },
  { value: "from", get label() { return tr("common.sender"); } },
  { value: "subject", get label() { return tr("common.subject"); } },
];

const PROJECT_FOLDER_LABEL: Record<ProjectFolderKey, string> = {
  get "project:all"() { return tr("mail.allMessages"); },
  get "project:inbox"() { return tr("mail.inbox2"); },
  get "project:drafts"() { return tr("common.drafts"); },
  get "project:sent"() { return tr("common.sent"); },
  get "project:trash"() { return tr("common.deletedItems"); },
};

/** Projektordner in der Gruppe „Projekte“ (Ordner unter „Projekte“); zugeordnete Ordner anderswo stehen an ihrem Platz */
const inProjectsGroup = (fs: MailFolder[], f: MailFolder) => f.kind === "project" && (f.parentId === null ? false : fs.find((x) => x.id === f.parentId)?.kind === "projects");

function folderIcon(kind: string, size = 16) {
  switch (kind) {
    case "inbox":
    case "project:inbox":
      return <Inbox size={size} />;
    case "drafts":
    case "project:drafts":
      return <File size={size} />;
    case "sent":
    case "project:sent":
      return <Send size={size} />;
    case "archive":
      return <Archive size={size} />;
    case "trash":
    case "project:trash":
      return <Trash2 size={size} />;
    case "project:all":
    case "all":
      return <Layers size={size} />;
    default:
      return <FolderClosed size={size} />;
  }
}

function folderLabel(s: State, folder: ID): string {
  if (folder.startsWith("project:")) return PROJECT_FOLDER_LABEL[folder as ProjectFolderKey];
  if (folder.endsWith(":all")) return tr("mail.allEmails");
  if (folder.endsWith(`:${COMPANY_INBOX}`)) return tr("mailview.companyInbox", { address: companyInboxAddress(s) ?? "" });
  const f = s.mailFolders.find((x) => x.id === folder);
  return f ? mailFolderName(f) : tr("common.folder");
}

/** Vorname (Herkunft geteilter Projektmails) */
const firstName = (s: State, id: ID) => s.people.find((p) => p.id === id)?.name.split(" ")[0] ?? "";

export default function MailView(props: ViewProps) {
  const s = useAppState();
  // Firmenpostfach in Bergwork nicht freigegeben (Unternehmenseinstellungen › Team und Postfach)
  // Ehrlich unterscheiden (Mail #6): noch keins eingerichtet ↔ in berg:work nicht für dich freigegeben
  if (props.scope === "company" && !props.projectId && !contextMailboxes(s, { scope: "company", projectId: null }).length)
    return <Empty laden icon={<Inbox size={22} />}>{s.mailboxes.some((b) => b.id === s.company.sharedMailboxId && b.kind === "shared") ? tr("share.noCompanyMailbox") : tr("share.companyMailboxNotSetUp")}</Empty>;
  return <MailBox {...props} />;
}

function MailBox({ scope, projectId, item }: ViewProps) {
  // Schreiben nachgeladen (#264, composer-lazy.tsx): nach dem ersten Bild im Leerlauf vorwärmen
  useEffect(() => whenPainted(() => void Promise.all([loadComposer(), loadAttachments()]).catch(() => undefined)), []);
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { selectItem, openItem } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const pane = usePane();
  const s = useAppState();
  const mobile = useMobile();
  // fester Knoten für Leser/Entwurf (siehe `rightNode` unten)
  const [rightHost] = useState(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.className = "ml-right-host";
    return el;
  });
  const boxes = useMemo(() => contextMailboxes(s, { scope, projectId }), [s, scope, projectId]);
  const homeBox = projectId ? personalMailboxId(s) : boxes[0]!;
  // Unternehmen ohne lesbares Firmenpostfach, Variante Weiterleitung/Verteiler: Firmen-Eingang im eigenen Postfach
  const companyAddress = companyInboxAddress(s);
  const companyView = scope === "company" && !projectId && !visibleCompanyMailbox(s) && !!companyAddress;

  const gezeigt = useRef<Gezeigt | null>(null);
  const selectedConv = useMemo(() => konversationZu(s.mails, item, gezeigt.current, (id) => jetzigeKennung(getState(), id)), [item, s.mails]);
  const sitz = sitzVon(gezeigt.current, item, selectedConv);
  useEffect(() => {
    gezeigt.current = merke(s.mails, item, selectedConv, sitz);
    // Exchange hat der Konversation eine neue Kennung gegeben: Adresse mitnehmen (Neuladen, zweites Fenster)
    // – nur, solange der Nutzer nicht eben etwas anderes geöffnet hat
    const ort = pane ? pane.get() : getMainNav();
    const nochHier = ort.item === item && ort.tab === "mail" && ort.scope === scope && ort.projectId === projectId;
    if (nochHier && selectedConv && selectedConv !== item && !s.mails.some((m) => m.id === item)) selectItem(selectedConv);
  }, [item, selectedConv, s.mails]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ordner je Projekt/Bereich gemerkt (Rückmeldung 20.11.: je Projekt und je Reiter merken, wo man zuletzt war)
  const folderMemo = `mail:folder:${projectId ? `p:${projectId}` : scope}`;
  const surface = useViewSurface();
  const [folder, setFolder] = useState<ID>(() => {
    const fallback = projectId ? "project:all" : companyView ? companyInboxFolder(homeBox) : `${homeBox}:inbox`;
    const m = item ? s.mails.find((x) => x.id === item || x.conversationId === item) : undefined;
    const last = recall<ID>(folderMemo, surface);
    const usable = !!last && (last.startsWith("project:") ? !!projectId : last === `${homeBox}:all` || s.mailFolders.some((f) => f.id === last));
    if (usable && (!m || inFolder(s, m, last!, projectId))) return last!;
    if (!m || inFolder(s, m, fallback, projectId)) return fallback;
    if (projectId) return m.isDraft ? "project:drafts" : m.folderId.endsWith(":trash") ? "project:trash" : fallback;
    return m.folderId.includes(":p:") ? `${homeBox}:all` : m.folderId;
  });
  // Projektordner (Projektansicht oder Outlook-Projektordner) geöffnet: ältere Mails einmal nachladen (Mail #7)
  useEffect(() => {
    const st = getState();
    const ids = projectId ? st.mailFolders.filter((f) => f.projectId === projectId && f.graph).map((f) => f.id) : st.mailFolders.some((f) => f.id === folder && f.kind === "project") ? [folder] : [];
    if (ids.length) loadOlderOnce(ids);
  }, [projectId, folder]);
  const listScroll = useRememberedScroll(`mail:list:${projectId ?? "me"}:${folder}`);
  // Pos1/Ende wählt die Liste selbst (erste/letzte Konversation), der Baustein liefert nur den Knopf
  const toTop = useListJump({ keys: false });
  useEffect(() => remember(folderMemo, folder, surface), [folderMemo, folder, surface]);
  const [query, setQuery] = useState("");
  const [searchAll, setSearchAll] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchPop = usePopover();
  const [syncOpen, setSyncOpen] = useState(false);
  const [filterPick, setFilter] = useState<Filter>("all");
  // Zählen Mails nicht als offene Arbeit, gibt es keinen Erledigt-Haken in der Zeile und keinen Filter „Offen“
  const doneUi = mailsCountAsOpen(s);
  const filters = (doneUi ? FILTERS : FILTERS.filter((f) => f.value !== "open")).map((f) => (f.value === "noreply" ? { ...f, tip: tr("mail.noReplyTip", { count: noReplyDays(s) }) } : f));
  const filter: Filter = !doneUi && filterPick === "open" ? "all" : filterPick;
  // Sortierung bleibt gemerkt (Outlook)
  const [sort, setSort] = useViewPref<Sort>("mail:sort", "date-desc");
  // Darstellung Verlauf | Klassisch (Rückmeldung 27.11.2026, 10:15: die Chat-Ansicht wird Standard): je Fenster wie die
  // Sortierung, Startwert je Gerät (zuletzt gewählt); wer nie gewählt hat, bekommt den Verlauf
  const [darstellung, setDarstellungView] = useViewPref<Darstellung>("mail:layout", () => deviceValue<Darstellung>(LAYOUT_START, STANDARD_DARSTELLUNG));
  // klassisch: Gliederung des Verlaufs (Zerleger, lazy) schon beim Öffnen der Mail laden, nicht erst mit der Konversation
  useEffect(() => {
    if (darstellung === "classic") void ladeGliederung().catch(() => undefined);
  }, [darstellung]);
  const setDarstellung = (v: Darstellung) => {
    setDarstellungView(v);
    setDeviceValue(LAYOUT_START, v);
  };
  const verlauf = darstellung === "verlauf";
  // ! an der Zeile, zu der eine offene Benachrichtigung führt (#262); öffnen = gesehen (features/notices/live.ts)
  const noticeRefs = useNoticeRefs();
  const noticeConvs = useMemo(() => flaggedIds(noticeRefs, "mail"), [noticeRefs]);
  const [compose, setCompose] = useState<{ input: DraftInput; key: number } | null>(null);
  // Handy: Verfassen ist eine Ebene über Liste bzw. Mail – Zurück schließt es (Entwurf wird geparkt)
  useBackLayer(mobile && !!compose, () => setCompose(null));
  const [replyReq, setReplyReq] = useState<{ mode: ReplyMode; nonce: number } | null>(null);
  // aufgeklappte Projektordner und Scrollstellen bleiben gemerkt (Rückmeldung 20.11.)
  const [projectsOpen, setProjectsOpen] = useRemembered("mail:projectsOpen", true);
  const foldersScroll = useRememberedScroll("mail:folders");
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const drops = useDropTargets();
  // Mehrfachauswahl (Strg/⌘- und Umschalt-Klick); gezogen wird immer die ganze Auswahl
  const [picked, setPicked] = useState<ID[]>([]);
  // gezogene Gespräche gedimmt, bis das Ziehen sicher vorbei ist – auch wenn das Gespräch beim Ablegen die Liste
  // verlässt (ui/dnd.ts `useDragSource`, #236)
  const drag = useDragSource<ID>();
  const dragIds = drag.ids;
  // Handy (Etappe 2): Auswahlmodus (langes Drücken bzw. Tipp auf den Avatar) und Projekt-Blatt
  const [selecting, setSelecting] = useState(false);
  const [assignFor, setAssignFor] = useState<{ ids: ID[]; then?: () => void } | null>(null);
  const [foldersW, setFoldersW, resetFoldersW] = usePaneSize("mail-folders", 216, 160, 380);
  const [listW, setListW, resetListW] = usePaneSize("mail-list", 420, 300, 760);
  const listRef = useRef<HTMLDivElement>(null);
  const [viewRef, viewW] = useWidth<HTMLDivElement>();
  // Dateien, Anhänge, Kontakte auf die Mailliste: neuer Entwurf (bzw. in den offenen)
  const listZone = useDropZone<HTMLDivElement>({ resolve: (_t, p) => targetsNow()?.mailListDrop(p) ?? null });
  const menu = useTouchMenu();

  // Auftrag aus Kontakten/Chat/Dateien („Mail schreiben“, „Per Mail senden“) als neuer Entwurf
  const applyCompose = (req: ComposeRequest) => {
    const cur = getState();
    const box = scope === "company" && !projectId ? (visibleCompanyMailbox(cur) ?? homeBox) : homeBox;
    setCompose({ key: Date.now(), input: { mailboxId: box, to: req.to ?? [], cc: req.cc ?? [], bcc: req.bcc ?? [], subject: req.subject ?? "", body: req.body !== undefined ? (req.signature ? `${req.body}\n\n${signature(cur, box)}` : req.body) : `\n\n${signature(cur, box)}`, attachments: req.attachments ?? [], projectId: req.projectId ?? projectId } });
    selectItem(null);
  };
  // Auftrag aus Kontakten/Chat („Mail schreiben“) bzw. beim Reiterwechsel geparkter Entwurf
  useEffect(() => {
    const req = takeCompose();
    const parked = takeParked(ctxKey(scope, projectId));
    if (!req && parked) {
      const saved = parked.id ? s.mails.find((m) => m.id === parked.id && m.isDraft) : undefined;
      const input = saved ? { ...parked, to: saved.to, cc: saved.cc, bcc: saved.bcc ?? [], subject: saved.subject, body: saved.body, attachments: saved.attachments } : parked;
      setCompose({ key: Date.now(), input });
      selectItem(null);
      return;
    }
    if (req) applyCompose(req);
    // später fertige Aufträge (Anhänge erst geladen) übernimmt die offene Ansicht sofort
    return onCompose(applyCompose);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Suche läuft (wie in Outlook) standardmäßig über alle Ordner des Postfachs bzw. des Projekts
  // Eingabe sofort zeichnen, Liste danach filtern (30 000 Mails: die Taste wartet nicht auf die Suche)
  const deferredQuery = useDeferredValue(query);
  const parsed = useMemo(() => parseMailQuery(deferredQuery), [deferredQuery]);
  const searching = !isEmptyQuery(parsed);
  // „Ältere Mails laden“ (Handy, #409): eine Entscheidung für die klassische Liste und den Verlauf (#411)
  const aeltere = zeigtAeltere({ mobile, searching, folder, projectId });
  // Suche im ganzen Postfach (Microsoft 365, KQL): freie Wörter, Absender, Betreff
  const serverQuery = useMemo(() => [...parsed.words, ...parsed.from.map((f) => `from:${f}`), ...parsed.subject.map((x) => `subject:${x}`)].join(" "), [parsed]);
  // „Ohne Antwort“ sieht wie die Suche über alle Ordner (die eigene Mail liegt in „Gesendet“)
  const noReply = filter === "noreply";
  const listFolder = (searching && searchAll) || noReply ? (projectId ? "project:all" : `${homeBox}:all`) : folder;
  const all = useMemo(() => listConversations(s, boxes, listFolder, projectId), [s, boxes, listFolder, projectId]);
  const waiting = useMemo(() => (noReply ? awaitingReplies(s, all.map((c) => c.id), boxes) : null), [noReply, s, all, boxes]);
  const conversations = useMemo(() => {
    const list = all.filter((c) => {
      if (waiting && !waiting.has(c.id)) return false;
      if (filter === "unread" && !c.unread) return false;
      if (filter === "open" && !c.open) return false;
      if (filter === "attachments" && !c.attachments) return false;
      if (filter === "flagged" && !c.flagged) return false;
      return !searching || c.mails.some((m) => matchesMail(m, parsed));
    });
    const who = (c: Conversation) => (c.latest.direction === "in" ? c.latest.from.name : c.latest.to[0]?.name ?? "");
    if (sort === "date-asc") list.reverse();
    if (sort === "from") list.sort((a, b) => who(a).localeCompare(who(b), "de"));
    if (sort === "subject") list.sort((a, b) => a.subject.localeCompare(b.subject, "de"));
    return list;
  }, [all, parsed, searching, filter, sort, waiting]);

  // Inbox Zero: zugeordnete Konversationen gleiten ruhig aus der Liste, die nächste öffnet sich
  const [leaving, setLeaving] = useState<{ c: Conversation; at: number }[]>([]);
  const prevList = useRef(conversations);
  useLayoutEffect(() => {
    const prev = prevList.current;
    prevList.current = conversations;
    if (prev === conversations) return;
    const still = new Set(conversations.map((c) => c.id));
    const st = getState();
    const gone = prev.filter((c) => !still.has(c.id) && !!st.conversations[c.id] && st.conversations[c.id] !== c.projectId);
    if (!gone.length) return;
    const goneIds = new Set(gone.map((c) => c.id));
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setLeaving((l) => [...l.filter((x) => !goneIds.has(x.c.id)), ...gone.map((c) => ({ c: { ...c, projectId: st.conversations[c.id] }, at: prev.indexOf(c) }))]);
      window.setTimeout(() => setLeaving((l) => l.filter((x) => !goneIds.has(x.c.id))), 520);
    }
    if (selectedConv && goneIds.has(selectedConv) && !projectId) {
      const i = prev.findIndex((c) => c.id === selectedConv);
      const next = mobile ? undefined : (prev.slice(i + 1).find((c) => still.has(c.id)) ?? prev.slice(0, i).reverse().find((c) => still.has(c.id)));
      selectItem(next?.id ?? null);
    }
  }, [conversations]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => {
    if (!leaving.length) return conversations;
    const list = [...conversations];
    for (const g of [...leaving].sort((a, b) => a.at - b.at)) if (!list.some((c) => c.id === g.c.id)) list.splice(Math.min(g.at, list.length), 0, g.c);
    return list;
  }, [conversations, leaving]);
  const clip = useAppClipboard();
  const cutConvs = new Set(clip?.mode === "cut" && clip.kind === "mail" ? clip.ids : []);
  const isLeaving = (id: ID) => leaving.some((x) => x.c.id === id);
  const inboxView = !projectId && folder.endsWith(":inbox");
  // Echter Betrieb: Postfach ohne Graph-Bezug ist noch nie gelesen worden (Mail #11) – dann kein „Posteingang leer ✓“
  const real = getMode() === "real";
  const unreadBox = real && inboxView && !s.mailboxes.find((b) => b.id === folder.slice(0, -":inbox".length))?.graph;
  // Stand wird gelesen (erster Abgleich, Neuladen; store/laden.ts): „Posteingang leer“ erst danach
  const laden = useLaden();

  const ref = (id: ID): ConvRef => ({ id, boxes });

  // Strg C: Betreff, Absender, Link; Strg X im Posteingang + Strg V im Projekt = zuordnen (auch Strg C/V),
  // Strg X im Projekt + Strg V im Posteingang = Zuordnung lösen. Markierter Text im Lesebereich kopiert normal.
  useClipTarget({
    kinds: ["mail"],
    selection: () => (picked.length > 1 ? { kind: "mail", ids: picked } : selectedConv ? { kind: "mail", ids: [selectedConv] } : null),
    describe: (_k, ids) => describeConversations(getState(), ids, boxes, projectId),
    from: () => projectId,
    paste: (own) => {
      if (own?.kind !== "mail") return false;
      if (projectId) assignConversations(own.ids, projectId);
      else if (own.mode === "cut" && own.from && inboxView) assignConversations(own.ids, null);
      else return false;
      consumeCut();
      return true;
    },
  });
  const homeFolders = s.mailFolders.filter((f) => f.mailboxId === homeBox);
  const moveTargets: MailFolder[] = [
    ...homeFolders.filter((f) => ["inbox", "archive", "trash"].includes(f.kind)),
    // eigene Ordner und Unterordner (Mail #8)
    ...homeFolders.filter((f) => f.kind === "custom").sort((a, b) => a.name.localeCompare(b.name, "de")),
    ...homeFolders.filter((f) => f.kind === "project").sort((a, b) => a.name.localeCompare(b.name)),
  ];

  const open = (c: Conversation) => {
    setCompose(null);
    setPicked([]);
    mark.current = { anchor: c.id, cursor: c.id };
    // Handy: Detail ersetzt die Liste – eigener Verlaufseintrag, damit Zurück (Android-Taste, Geste) zur Liste führt
    if (mobile) openItem(c.id);
    else selectItem(c.id);
  };
  // Mehrfachauswahl wie Outlook (gemeinsamer Baustein ui/selection.ts): Strg umschalten, Umschalt Bereich vom Anker,
  // Strg+Umschalt Bereich hinzufügen, Strg A, Umschalt+Pfeile. Eine Konversation = geöffnet, mehrere = `picked`.
  const mark = useRef<{ anchor: ID | null; cursor: ID | null }>({ anchor: null, cursor: null });
  const mailSelection = (): Selection => ({
    ids: picked.length ? picked : selectedConv ? [selectedConv] : [],
    anchor: mark.current.anchor ?? selectedConv ?? null,
    cursor: mark.current.cursor ?? selectedConv ?? null,
  });
  const applyPick = (next: Selection) => {
    mark.current = { anchor: next.anchor, cursor: next.cursor };
    setCompose(null);
    if (next.ids.length <= 1) {
      setPicked([]);
      selectItem(next.ids[0] ?? null);
    } else {
      setPicked(next.ids);
      selectItem(null);
    }
  };
  const pick = (c: Conversation, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
    applyPick(clickSelect(mailSelection(), c.id, conversations.map((x) => x.id), modsOf(e)));
  // Auswahl bereinigen, wenn Konversationen aus der Liste verschwinden
  useEffect(() => {
    if (!picked.length) return;
    const keep = picked.filter((id) => conversations.some((c) => c.id === id));
    if (keep.length !== picked.length) setPicked(keep.length > 1 || mobile ? keep : []);
  }, [conversations]); // eslint-disable-line react-hooks/exhaustive-deps

  // Öffnen (Klick, Tastatur, Deep-Link) markiert gelesen – niemals erledigt
  useEffect(() => {
    // Verlauf: markiert der Thread selbst, sobald er die Ungelesen-Linie gesetzt hat (gleiche Regel, verlauf/Thread.tsx)
    if (verlauf) return;
    if (selectedConv && s.mails.some((m) => m.conversationId === selectedConv && boxes.includes(m.mailboxId) && m.direction === "in" && !m.read)) markRead(ref(selectedConv), true, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedConv]);

  // Inhalte vorab holen (Rückmeldung 24.11.2026: das Anzeigen dauerte einige Sekunden): Nachbarn der offenen
  // Konversation, dann der Anfang der Liste – erst wenn die Auswahl kurz ruht, gedrosselt (mailView.ts)
  useEffect(() => {
    if (mobile && !selectedConv) return;
    const timer = setTimeout(() => {
      const i = conversations.findIndex((c) => c.id === selectedConv);
      const near = i < 0 ? [] : [i + 1, i - 1, i + 2, i - 2, i + 3].filter((k) => k >= 0 && k < conversations.length).map((k) => conversations[k]!);
      prefetchMailViews([...near, ...conversations.slice(0, 8)].flatMap((c) => [c.latest, ...c.mails.filter((m) => !m.read && m !== c.latest)]));
    }, 250);
    return () => clearTimeout(timer);
  }, [conversations, selectedConv, mobile]);

  const step = (delta: number, edge?: "top" | "end") => {
    const i = conversations.findIndex((c) => c.id === selectedConv);
    const next = edge ? (edge === "top" ? conversations[0] : conversations.at(-1)) : conversations[Math.max(0, Math.min(conversations.length - 1, i < 0 ? 0 : i + delta))];
    if (next) {
      open(next);
      // Fokus folgt der Zeile, wenn er in der Liste stand (sonst bliebe der Fokusrahmen auf der alten Zeile) – oder wenn er
      // nirgends stand (auf `body` gefallen): dann kommt er zurück in die Liste (ui/whenDrawn.ts listFocusFollow)
      const { follow, back } = listFocusFollow(listRef.current);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (back) appLog("info", "mail", `Taste ohne Fokus in der Liste: Fokus zurück auf die Zeile (${edge ? "Pos1/Ende" : "Pfeil"})`);
      // Pos1/Ende: Liste ganz an den Rand (gefenstert: die letzte Zeile gibt es erst danach)
      if (edge && listRef.current) scrollToEdge(listRef.current, edge === "end");
      // sofort, wenn die Zeile schon gezeichnet ist; sonst (Pos1/Ende, gefenstert) warten, bis sie es ist (ui/whenDrawn.ts)
      const list = listRef.current;
      whenDrawn(
        list,
        `[data-conv="${CSS.escape(next.id)}"]`,
        (row) => {
          if (!edge) row.scrollIntoView({ block: "nearest" });
          if (follow) focusIfStill(list, row, { preventScroll: true });
        },
        // i18n-ignore (Protokoll, nicht für Nutzer)
        { area: "mail", what: edge ? "Konversation nach Pos1/Ende" : "nächste Konversation" },
      );
    }
  };

  // Nach Entf/Archivieren: nächste Konversation öffnen (sonst die vorige), wie Outlook/Gmail
  const leave = (id: ID) => {
    const i = conversations.findIndex((c) => c.id === id);
    const next = i < 0 ? undefined : (conversations[i + 1] ?? conversations[i - 1]);
    selectItem(next && next.id !== id ? next.id : null);
  };

  // Tastatur: Pfeile, Entf, R, E, Esc
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
      // Verlauf: Fokus in Karten bzw. Antwortfeld – die Tasten gehören dort (verlauf/Thread.tsx)
      if (t.closest("[data-verlauf-keys]")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p" && selectedConv) {
        e.preventDefault();
        printConversation(s, ref(selectedConv));
        return;
      }
      // Strg R / Strg Umschalt R antworten wie in Outlook (statt die Oberfläche neu zu laden)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "r" && selectedConv) {
        e.preventDefault();
        setReplyReq({ mode: e.shiftKey ? "replyAll" : "reply", nonce: antwortNonce() });
        return;
      }
      // Strg A, Umschalt+Pfeile/Pos1/Ende: Auswahl (Outlook)
      if (((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a") || (e.shiftKey && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))) {
        const next = keySelect(mailSelection(), conversations.map((c) => c.id), e);
        if (next) {
          e.preventDefault();
          applyPick(next);
          if (next.cursor) listRef.current?.querySelector<HTMLElement>(`[data-conv="${CSS.escape(next.cursor)}"]`)?.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (picked.length && e.key === "Escape") setPicked([]);
      else if (picked.length && (e.key === "Delete" || e.key === "Backspace")) trashPicked(picked);
      else if (e.key === "ArrowDown" || e.key === "j") step(1);
      // Pos1/Ende wie in Outlook: erste bzw. letzte Konversation (Fokus in der Liste oder auf dem Dokument; hat der
      // Sprungbaustein die Taste schon für eine zuletzt angeklickte andere Liste genommen, bleibt es dabei)
      else if ((e.key === "Home" || e.key === "End") && !e.shiftKey && !e.defaultPrevented && (t === document.body || listRef.current?.contains(t))) step(0, e.key === "Home" ? "top" : "end");
      else if (e.key === "ArrowUp" || e.key === "k") step(-1);
      else if (selectedConv && (e.key === "Delete" || e.key === "Backspace")) {
        trash(s, ref(selectedConv));
        leave(selectedConv);
      } else if (selectedConv && e.key.toLowerCase() === "r") setReplyReq({ mode: e.shiftKey ? "replyAll" : "reply", nonce: antwortNonce() });
      else if (selectedConv && e.key.toLowerCase() === "f") setReplyReq({ mode: "forward", nonce: antwortNonce() });
      else if (selectedConv && e.key.toLowerCase() === "e") {
        if (archive(ref(selectedConv))) leave(selectedConv);
      }
      else if (e.key === "Escape" && (selectedConv || compose)) {
        setCompose(null);
        selectItem(null);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const forwardAsAttachment = (c: ConvRef) => {
    const latest = s.mails.filter((m) => m.conversationId === c.id && c.boxes.includes(m.mailboxId) && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    if (!latest) return;
    const input = forwardAsAttachmentInput(s, latest, scope === "company" && !projectId ? (visibleCompanyMailbox(s) ?? homeBox) : homeBox);
    selectItem(null);
    setCompose({ key: Date.now(), input: { ...input, body: `\n\n${signature(s, input.mailboxId)}` } });
  };
  /** Löschen mehrerer Konversationen; große Mengen nur nach Rückfrage (Lösch-Bremse, domain/delete-guard) */
  const trashPicked = (ids: ID[]) => {
    const run = () => (bulk("trash", ids, boxes), setPicked([]));
    if (ids.length > DELETE_ASK) confirmAction(tr("auswahl.deleteMailsAsk", { count: ids.length }), tr("common.delete"), run, { danger: true });
    else run();
  };
  /** Rechtsklick auf eine Mehrfachauswahl: dieselben Befehle wie die Leiste rechts, für alle (Outlook) */
  const pickedMenu = (ids: ID[]) => [
    ...clipEntries("mail", ids, { duplicate: false, paste: !!projectId }),
    targetsNow()?.sendToMenu({ kind: "mail", items: ids.map((id) => ({ kind: "mail" as const, id, title: conversations.find((x) => x.id === id)?.subject ?? "", mailId: conversations.find((x) => x.id === id)?.latest.id })) }, { exclude: ["mail"] }),
    "divider" as const,
    { label: tr("mail.read"), icon: <MailOpen size={16} />, onSelect: () => bulk("read", ids, boxes) },
    { label: tr("common.done2"), icon: <CheckCircle2 size={16} />, onSelect: () => ((noReply ? noReplyDone(ids) : bulk("done", ids, boxes)), setPicked([])) },
    { label: tr("common.assignProject"), icon: <FolderKanban size={16} />, opens: true, onSelect: () => openProjectPick({ title: tr("common.assignProject"), subtitle: tr("mail.conversationsSelectedCount", { count: ids.length }), onPick: (id) => (assignConversations(ids, id), setPicked([])) }) },
    { label: tr("common.archive2"), icon: <Archive size={16} />, onSelect: () => (bulk("archive", ids, boxes), setPicked([])) },
    "divider" as const,
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: () => trashPicked(ids) },
  ];
  // Ausweg „Trotzdem zählen“: nur an einer nicht abgehakten Konversation, die wegen Alter bzw. Beginn mit berg:work nicht zählt
  // (oder schon trotzdem zählt) – domain/mail-why.ts
  const countEntries = (c: Conversation): MenuEntry[] => {
    const st = getState();
    if (!countAnyway(st, c.id) && !(doneUi && !noReply && !c.open && settledText(st, c.mails))) return [];
    return [...countAnywayEntries(st, c.id, c.mails), "divider"];
  };
  const rowMenu = (c: Conversation) => picked.length > 1 && picked.includes(c.id) ? pickedMenu(picked) : [...(noReply ? [{ label: tr("common.done2"), icon: <CheckCircle2 size={16} />, onSelect: () => noReplyDone([c.id]) }, "divider" as const] : []), ...countEntries(c), ...clipEntries("mail", picked.length > 1 && picked.includes(c.id) ? picked : [c.id], { duplicate: false, paste: !!projectId }), targetsNow()?.sendToMenu({ kind: "mail", items: (picked.length > 1 && picked.includes(c.id) ? picked : [c.id]).map((id) => ({ kind: "mail" as const, id, title: conversations.find((x) => x.id === id)?.subject ?? c.subject, mailId: conversations.find((x) => x.id === id)?.latest.id })) }, { exclude: ["mail"] }), "divider" as const, ...convMenu(getState(), ref(c.id), { folders: moveTargets, onReply: (mode) => (open(c), setReplyReq({ mode, nonce: antwortNonce() })), onForwardAttachment: () => forwardAsAttachment(ref(c.id)), onLeave: c.id === selectedConv ? () => leave(c.id) : undefined })];

  // Ordner-Befehle (Toolbar „…“ und Rechtsklick auf Ordner)
  const isTrashFolder = (f: ID) => f.endsWith(":trash");
  // Jeder eigene Outlook-Ordner: Projekt selbst wählen (Audit Mail #10, Rückmeldung 20.11.); Namensgleichheit nur als
  // Vorschlag zum Bestätigen; Zuordnung lösbar; persönlich ausblenden (z. B. RSS-Feeds)
  const linkEntries = (f: ID): MenuEntry[] => {
    const mf = s.mailFolders.find((x) => x.id === f);
    if (!mf || !linkableFolder(mf)) return [];
    const suggestion = folderSuggestion(s, mf);
    const hidden = hiddenMailFolders(s).includes(mf.id);
    const link = (pid: ID) => mutate(tr("mail.folderLinkedUndo"), (d) => void linkOutlookFolder(d, mf.id, pid));
    return [
      suggestion && { label: tr("mailview.folderSuggest", { project: projectTitle(suggestion, s) }), icon: <Sparkles size={16} />, onSelect: () => link(suggestion.id) },
      {
        label: mf.projectId ? tr("mail.relinkFolder") : tr("mail.linkFolder"),
        opens: true,
        onSelect: () =>
          openProjectPick({
            title: mf.projectId ? tr("mail.relinkFolder") : tr("mail.linkFolder"),
            subtitle: mf.name,
            current: mf.projectId ?? null,
            suggestion: () => (suggestion ? { id: suggestion.id, why: tr("mobil.whyPrefix", { reasons: tr("projektwahl.whySameName") }) } : null),
            onPick: link,
          }),
      },
      !!mf.projectId && { label: tr("mailview.unlinkFolder"), icon: <Unlink size={16} />, onSelect: () => mutate(tr("mailview.unlinkFolder"), (d) => void unlinkOutlookFolder(d, mf.id)) },
      { label: tr("common.newProject"), onSelect: () => openDialog({ type: "new-project" }) },
      !!s.personalSetup?.[s.me] && {
        label: hidden ? tr("mailview.showFolder") : tr("mailview.hideFolder"),
        icon: hidden ? <Eye size={16} /> : <EyeOff size={16} />,
        onSelect: () => {
          mutate(hidden ? tr("mailview.showFolder") : tr("mailview.hideFolder"), (d) => setMailFolderHidden(d, mf.id, !hidden));
          if (!hidden) toast(tr("mailview.folderHidden"));
        },
      },
      "divider",
    ];
  };
  const folderActions = (f: ID): MenuEntry[] => [
    ...linkEntries(f),
    !isTrashFolder(f) && !f.endsWith(":drafts") && {
      label: tr("mail.markAllAsRead"),
      icon: <MailOpen size={16} />,
      disabled: (f.endsWith(":sent") ? 0 : unreadIn(s, boxes, f, projectId)) === 0,
      onSelect: () => {
        let n = 0;
        mutate(tr("mail.allMarkedAsRead"), (d) => {
          n = markFolderRead(d, boxes, f, projectId);
        });
        toast(tr("mail.markedAsRead", { count: n }));
      },
    },
    isTrashFolder(f) && {
      label: tr("mail.emptyFolder"),
      icon: <Trash2 size={16} />,
      danger: true,
      disabled: countIn(s, boxes, f, projectId) === 0,
      onSelect: () =>
        confirmAction(tr("mail.emptyDeletedItems"), tr("common.deletePermanently"), () => mutate(tr("mail.deletedItemsEmptied"), (d) => emptyTrashFolder(d, boxes, f === "project:trash" ? projectId : null)), {
          danger: true,
          body: tr("mail.theMessagesAreRemovedIn"),
        }),
    },
  ];
  const moreEntries = (): MenuEntry[] => [
    {
      label: tr("verlauf.view"),
      icon: verlauf ? <MessagesSquare size={16} /> : <Rows3 size={16} />,
      items: [
        { label: tr("verlauf.classic"), icon: <Rows3 size={16} />, checked: !verlauf, onSelect: () => setDarstellung("classic") },
        { label: tr("verlauf.thread"), icon: <MessagesSquare size={16} />, checked: verlauf, onSelect: () => setDarstellung("verlauf") },
      ],
    },
    "divider",
    ...folderActions(folder),
    "divider",
    // je Gerät; aus = Versand wie 0.1.41 (features/mail/sendMode.ts)
    { label: tr("mail.richSend"), checked: richSendHere(), onSelect: () => setRichSendHere(!richSendHere()) },
    { label: tr("mail.outlookSettings"), icon: <Settings2 size={16} />, items: outlookSettingsEntries() },
    openInEntry("outlook", outlookCompose(), tr("mail.openOutlook")),
  ];

  const newMail = () => {
    const box = scope === "company" && !projectId ? (visibleCompanyMailbox(s) ?? homeBox) : homeBox;
    selectItem(null);
    setCompose({ key: Date.now(), input: { mailboxId: box, to: [], cc: [], bcc: [], subject: "", body: `\n\n${signature(s, box)}`, attachments: [], projectId } });
  };

  // ---------------------------------------------------------------- Drop auf Ordner

  const dropProps = (f: MailFolder) => {
    const accepts = ["inbox", "archive", "trash", "project"].includes(f.kind);
    if (!accepts) return {};
    return drops.bind(f.id, {
      accepts: (kind) => kind === "mail",
      onDrop: (e) => {
        const ids = conversationsOf(e.dataTransfer);
        if (!ids.length) return;
        setPicked([]);
        drops.confirm(f.id);
        if (ids.length === 1) {
          if (f.kind === "trash") trash(s, ref(ids[0]!));
          else if (f.kind === "archive") archive(ref(ids[0]!));
          else moveTo(s, ref(ids[0]!), f);
        } else if (f.kind === "trash") bulk("trash", ids, boxes);
        else if (f.kind === "archive") bulk("archive", ids, boxes);
        else moveConversations(ids, boxes, f);
      },
    });
  };

  // ---------------------------------------------------------------- Ordnerbereich

  const folderButton = (id: ID, label: string, icon: JSX.Element, count: number, opts: { strong?: boolean; indent?: boolean; folder?: MailFolder; countTip?: string; tip?: string } = {}) => {
    const mf = opts.folder;
    const linked = mf?.projectId ? project(s, mf.projectId) : undefined;
    const suggestion = mf && !linked ? folderSuggestion(s, mf) : undefined;
    return (
    <button
      key={id}
      type="button"
      data-tip={linked ? tr("mailview.folderLinkedTip", { project: projectTitle(linked, s) }) : suggestion ? tr("mailview.folderSuggestTip", { project: projectTitle(suggestion, s) }) : opts.tip || undefined}
      // eigene Outlook-Ordner lassen sich auf ein Projekt in der Seitenleiste ziehen (Zuordnung)
      onPointerDown={mf && linkableFolder(mf) ? (e) => startDrag(e, () => ({ kind: "mailFolder", items: [{ kind: "mailFolder", id: mf.id, title: mf.name }] }), { allowInteractive: true }) : undefined}
      className={`app-row ml-folder${folder === id ? " is-selected" : ""}${drops.over === id ? " is-drop" : ""}${drops.flash === id ? " is-dropped" : ""}${opts.indent ? " is-indent" : ""}`}
      aria-current={folder === id ? "true" : undefined}
      onContextMenu={(e) => {
        const entries = folderActions(id).filter(Boolean);
        if (entries.length) menu.openAt(e, entries, label);
      }}
      onClick={() => {
        setFolder(id);
        selectItem(null);
        setCompose(null);
      }}
      {...(opts.folder ? dropProps(opts.folder) : {})}
    >
      <span className="ml-folder-icon">{linked ? <ProjectIcon project={linked} size={15} /> : icon}</span>
      <span className="app-ellipsis">{label}</span>
      {suggestion && <Sparkles size={12} className="ml-folder-suggest" aria-label={tr("mailview.folderSuggest", { project: projectTitle(suggestion, s) })} />}
      {count > 0 && (
        <span className={`ml-folder-count app-num${opts.strong ? " is-strong" : ""}`} data-tip={opts.countTip}>
          {count}
        </span>
      )}
    </button>
    );
  };

  /** Firmen-Eingang (info@…): Mails an die Firmenadresse im eigenen Posteingang, gleiche Zählung wie sonst */
  const companyInboxButton = (box: ID) =>
    folderButton(companyInboxFolder(box), tr("mailview.companyInboxShort"), <Building2 size={16} />, companyInboxCount(s), { strong: true, tip: companyAddress ?? "", countTip: tr("mailview.companyInboxTip", { address: companyAddress ?? "" }) });

  const mailboxFolders = (box: ID) => {
    const fs = s.mailFolders.filter((f) => f.mailboxId === box);
    const hidden = new Set(hiddenMailFolders(s));
    // Reihenfolge wie Outlook (Audit Mail P3 #14, Rückmeldung 20.11.: der Posteingang gehört nach ganz oben, nicht die
    // RSS-Feeds): Standardordner zuerst, dann eigene alphabetisch; ausgeblendete am Ende
    const top = fs.filter((f) => f.parentId === null && !inProjectsGroup(fs, f) && !hidden.has(f.id)).sort(compareMailFolders);
    const projectFolders = fs.filter((f) => inProjectsGroup(fs, f)).sort((a, b) => a.name.localeCompare(b.name));
    const hiddenList = fs.filter((f) => hidden.has(f.id)).sort(compareMailFolders);
    const hiddenGroup = hiddenList.length ? (
      <div key="hidden-folders">
        <div className="app-row ml-folder ml-folder-group">
          <button type="button" className="ml-folder-caret" aria-expanded={hiddenOpen} aria-label={tr("mailview.hiddenFolders")} onClick={() => setHiddenOpen((o) => !o)}>
            {hiddenOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <button type="button" className="ml-folder-name app-muted" onClick={() => setHiddenOpen((o) => !o)}>
            {tr("mailview.hiddenFolders")} ({hiddenList.length})
          </button>
        </div>
        {hiddenOpen && hiddenList.map((x) => folderButton(x.id, x.name, <FolderClosed size={15} />, unreadIn(s, boxes, x.id, projectId), { folder: x, indent: true }))}
      </div>
    ) : null;
    return [...top.map((f) => {
      if (f.kind === "projects")
        return (
          <div key={f.id}>
            <div className={`app-row ml-folder ml-folder-group${drops.over === f.id ? " is-drop" : ""}`} {...dropProps(f)}>
              <button type="button" className="ml-folder-caret" aria-expanded={projectsOpen} aria-label={projectsOpen ? tr("mail.collapseProjectFolders") : tr("mail.expandProjectFolders")} onClick={() => setProjectsOpen((o) => !o)}>
                {projectsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              <button type="button" className="ml-folder-name" onClick={() => setFolder(f.id)} aria-current={folder === f.id ? "true" : undefined}>
                {f.name}
              </button>
            </div>
            {/* ein Ordner je Projekt (Hunderte): nur der sichtbare Ausschnitt */}
            {projectsOpen && (
              <Windowed
                count={projectFolders.length}
                estimate={32}
                render={(i) => {
                  const pf = projectFolders[i]!;
                  const p = project(s, pf.projectId);
                  return folderButton(pf.id, pf.name, p ? <ProjectIcon project={p} size={15} /> : <FolderClosed size={15} />, unreadIn(s, boxes, pf.id, projectId), { indent: true, folder: pf, strong: true });
                }}
              />
            )}
          </div>
        );
      if (f.kind === "inbox")
        return [
          folderButton(f.id, mailFolderName(f), folderIcon(f.kind), inboxCount(s, box), { strong: true, folder: f, countTip: hideAssignedInInbox(s) ? tr("mailview.inboxCountTip") : tr("mailview.inboxUnreadTip") }),
          ...subFolders(fs, f.id),
          folderButton(`${box}:all`, tr("mail.allEmails"), folderIcon("all"), 0),
          ...(companyAddress ? [companyInboxButton(box)] : []),
        ];
      const count = f.kind === "drafts" || f.kind === "trash" ? countIn(s, boxes, f.id, projectId) : unreadIn(s, boxes, f.id, projectId);
      return [folderButton(f.id, mailFolderName(f), folderIcon(f.kind), count, { folder: f }), ...subFolders(fs, f.id)];
    }), hiddenGroup];
  };

  /** Unterordner (Outlook-Regeln, eigene Ablage, Mail #8) unter ihrem Elternordner, eingerückt */
  const subFolders = (fs: MailFolder[], parentId: ID, depth = 0): JSX.Element[] =>
    depth > 6
      ? []
      : fs
          .filter((x) => x.parentId === parentId && !inProjectsGroup(fs, x) && x.kind !== "projects" && !hiddenMailFolders(s).includes(x.id))
          .sort(compareMailFolders)
          .flatMap((x) => [folderButton(x.id, x.name, <FolderClosed size={15} />, unreadIn(s, boxes, x.id, projectId), { folder: x, indent: true }), ...subFolders(fs, x.id, depth + 1)]);

  const folderPane = () => {
    if (projectId) {
      const linked = s.mailFolders.filter((f) => f.projectId === projectId && boxes.includes(f.mailboxId));
      return (
        <div className="ml-folders">
          {(Object.keys(PROJECT_FOLDER_LABEL) as ProjectFolderKey[]).map((k) =>
            folderButton(k, PROJECT_FOLDER_LABEL[k], folderIcon(k), k === "project:drafts" || k === "project:trash" ? countIn(s, boxes, k, projectId) : unreadIn(s, boxes, k, projectId), { strong: k !== "project:drafts" && k !== "project:trash" }),
          )}
          <div className="app-group-head ml-folders-head">{tr("common.outlookFolder")}</div>
          {!linked.length && (
            // Projekt ohne Outlook-Ordner: Mails leben trotzdem im Projekt; Ordner nur auf Wunsch
            <button type="button" className="app-row ml-folder is-quiet" onClick={() => mutate(tr("common.outlookFolderCreated"), (d) => setOutlookFolder(d, projectId, personalMailboxId(d), true))}>
              <span className="ml-folder-icon">
                <Plus size={15} />
              </span>
              <span className="app-ellipsis">{tr("common.createFolder")}</span>
            </button>
          )}
          {linked.map((f) => {
            const box = s.mailboxes.find((b) => b.id === f.mailboxId)!;
            return folderButton(f.id, box.kind === "shared" ? box.address : box.name, box.kind === "shared" ? <Users size={15} /> : <Mail size={15} />, unreadIn(s, boxes, f.id, projectId), { folder: f });
          })}
        </div>
      );
    }
    return (
      <div className="ml-folders" ref={foldersScroll}>
        {companyView ? companyInboxButton(homeBox) : mailboxFolders(homeBox)}
      </div>
    );
  };

  const folderMenu = (): MenuEntry[] => {
    if (projectId) return (Object.keys(PROJECT_FOLDER_LABEL) as ProjectFolderKey[]).map((k) => ({ label: PROJECT_FOLDER_LABEL[k], icon: folderIcon(k), checked: folder === k, onSelect: () => setFolder(k) }));
    const fs = s.mailFolders.filter((f) => f.mailboxId === homeBox);
    return [
      ...fs
        .filter((f) => f.parentId === null && !inProjectsGroup(fs, f) && f.kind !== "projects" && !hiddenMailFolders(s).includes(f.id))
        .sort(compareMailFolders)
        .flatMap((f) => {
          const entry = { label: mailFolderName(f), icon: folderIcon(f.kind), checked: folder === f.id, hint: f.kind === "inbox" ? String(inboxCount(s, homeBox) || "") || undefined : undefined, onSelect: () => setFolder(f.id) };
          const company = companyAddress ? [{ label: tr("mailview.companyInbox", { address: companyAddress }), icon: <Building2 size={16} />, checked: folder === companyInboxFolder(homeBox), onSelect: () => setFolder(companyInboxFolder(homeBox)) }] : [];
          return f.kind === "inbox" ? [entry, { label: tr("mail.allEmails"), icon: folderIcon("all"), checked: folder === `${homeBox}:all`, onSelect: () => setFolder(`${homeBox}:all`) }, ...company] : [entry];
        }),
      "divider" as const,
      ...fs.filter((f) => f.kind === "project").map((f) => {
        const p = s.projects.find((x) => x.id === f.projectId);
        return { label: f.name, icon: p ? <ProjectIcon project={p} /> : <FolderClosed size={16} />, checked: folder === f.id, onSelect: () => setFolder(f.id) };
      }),
    ];
  };

  // ---------------------------------------------------------------- Liste

  const groups = useMemo(() => {
    if (sort !== "date-desc" && sort !== "date-asc") return [{ label: null as string | null, items: shown }];
    const today = startOfDay(new Date()).getTime();
    const week = startOfWeek(new Date()).getTime();
    const bucket = (iso: string) => {
      const t = new Date(iso).getTime();
      if (t >= today) return tr("common.today");
      if (t >= today - DAY) return tr("common.yesterday");
      if (t >= week) return tr("common.thisWeek");
      if (t >= week - 7 * DAY) return tr("mail.lastWeek");
      return tr("mail.older");
    };
    const out: { label: string | null; items: Conversation[] }[] = [];
    for (const c of shown) {
      const label = bucket(c.latest.date);
      const last = out.at(-1);
      if (last?.label === label) last.items.push(c);
      else out.push({ label, items: [c] });
    }
    return out;
  }, [shown, sort]);

  const isSent = folder.endsWith(":sent") || folder === "project:sent";

  // „Ohne Antwort“: Erledigt-Kreis nimmt die Mail aus dem Filter (auch ohne Erledigt-Haken in den anderen Filtern)
  const checkUi = doneUi || noReply;
  const noReplyDone = (ids: ID[]) => {
    const mails = ids.map((id) => waiting?.get(id)).filter((m) => !!m);
    if (!mails.length) return;
    mutate(tr("mail.markedAsDone"), (d) => markNoReplyDone(d, mails));
    toast(tr("mail.markedAsDone"), { label: tr("common.undo"), run: undoThis() });
  };

  const row = (c: Conversation) => {
    const st = convState(s, ref(c.id));
    // nicht abgehakt, zählt aber nicht (Alter, Beginn mit berg:work): gestrichelter Haken, Grund im Tooltip
    const settled = settledRowTip(s, c, st, { doneUi, noReply });
    const p = s.projects.find((x) => x.id === c.projectId);
    const lastIn = [...c.mails].reverse().find((m) => m.direction === "in");
    const latest = c.latest;
    const who = c.draftOnly ? latest.to.map((a) => a.name || a.email).join(", ") || tr("mail.noRecipient") : isSent || noReply || !lastIn ? `An: ${latest.to.map((a) => a.name || a.email).join(", ")}` : addressName(lastIn.from);
    const shared = c.mailboxIds.every((b) => s.mailboxes.find((x) => x.id === b)?.kind === "shared");
    const due = conversationDue(c.mails);
    const cats = conversationCategories(c.mails, mailCategories(s, c.mailboxIds));
    return (
      <div
        key={c.id}
        data-conv={c.id}
        data-clip-kind={isLeaving(c.id) ? undefined : "mail"}
        data-clip-id={isLeaving(c.id) ? undefined : c.id}
        data-cut={cutConvs.has(c.id) || undefined}
        role="option"
        aria-selected={selectedConv === c.id}
        tabIndex={selectedConv === c.id ? 0 : -1}
        className={`ml-row${c.unread ? " is-unread" : ""}${selectedConv === c.id || picked.includes(c.id) ? " is-selected" : ""}${noReply ? "" : doneUi ? (st.done ? " is-done" : "") : " no-check"}${dragIds.includes(c.id) ? " is-drag-source" : ""}${isLeaving(c.id) ? " is-leaving" : ""}`}
        aria-hidden={isLeaving(c.id) || undefined}
        draggable={!mobile && !nativeDragOut()}
        onPointerDown={(e) => {
          if (mobile) return;
          const ids = picked.length > 1 && picked.includes(c.id) ? picked : [c.id];
          const chosen = ids.map(id => conversations.find(x => x.id === id)).filter((x): x is Conversation => !!x);
          const payload = { kind: "mail" as const, items: chosen.map(x => ({kind: "mail" as const, id:x.id, title:x.subject, mailId:x.latest.id})) };
          beginMailDragOut(e, s, chosen.flatMap(x => x.mails.filter(m => !m.isDraft)), payload, () => {drag.end();endNative();}, () => drag.start(ids));
        }}
        onDragStart={(e) => {
          const ids = picked.length > 1 && picked.includes(c.id) ? picked : [c.id];
          e.dataTransfer.setData(CONVERSATION_MIME, ids.join("\n"));
          e.dataTransfer.setData("text/plain", ids.map((id) => conversations.find((x) => x.id === id)?.subject ?? "").join("\n"));
          e.dataTransfer.effectAllowed = "all";
          beginNative(e, { kind: "mail", items: ids.map((id) => ({ kind: "mail" as const, id, title: conversations.find((x) => x.id === id)?.subject ?? c.subject, mailId: conversations.find((x) => x.id === id)?.latest.id })) });
          drag.start(ids);
        }}
        onDragEnd={() => {
          drag.end();
          endNative();
        }}
        onClick={(e) => {
          if (!mobile && hasMods(modsOf(e))) {
            e.preventDefault();
            pick(c, e);
          } else open(c);
        }}
        onContextMenu={(e) => menu.openAt(e, () => rowMenu(c), tr("mail.conversation2"))}
      >
        {checkUi && (
          <span className={`ml-row-check${settled ? " is-settled" : ""}`}>
            {noReply ? (
              <Checkbox round checked={false} label={tr("mail.checkOffAsDone")} onChange={() => noReplyDone([c.id])} />
            ) : st.hasIncoming ? (
              <Checkbox round checked={st.done} label={st.done ? tr("mail.openAgain") : tr("mail.checkOffAsDone")} tip={settled ?? undefined} onChange={() => toggleDone(s, ref(c.id))} />
            ) : (
              <span className="ml-row-check-ph" />
            )}
          </span>
        )}
        <div className="ml-row-main">
          <div className="ml-row-line">
            {c.draftOnly && <span className="ml-draft-label">{tr("common.draft")}</span>}
            <span className="ml-row-from app-ellipsis">{who}</span>
            {c.mails.length > 1 && <span className="ml-row-n app-num">{c.mails.length}</span>}
            <span className="ml-row-icons">
              <MailZeichen id={latest.id} mails={c.mails} />
              {c.attachments > 0 && <Paperclip size={13} aria-label={tr("mail.attachment")} />}
              {c.flagged && <Flag size={13} fill="currentColor" className={due ? `ml-flag is-${dueState(due)}` : "ml-flag"} aria-label={tr("mail.flagged")} />}
            </span>
            {noticeConvs.has(c.id) && <NoticeDot kind="mail" id={c.id} className="ml-row-notice" />}
            <span className="ml-row-time app-num">{fmtRelative(latest.date)}</span>
          </div>
          <div className="ml-row-subject app-ellipsis">{c.subject}</div>
          <div className="ml-row-line">
            <span className="ml-row-snippet app-ellipsis">{latest.body.replace(/\s+/g, " ").trim() || "—"}</span>
            {due && <span className={`ml-due is-${dueState(due)}`}>{fmtDue(due)}</span>}
            {cats.map((cat) => (
              <span key={cat} className={tagClass(categoryColor(s, cat, c.mailboxIds), "ml-cat")} data-tip={cat}>
                <span className="app-ellipsis">{cat}</span>
              </span>
            ))}
            {projectId && shared && <span className="app-tag is-quiet">info@</span>}
            {projectId && st.sharedBy.length > 0 && (
              <span className="app-tag is-quiet ml-shared-by" data-tip={tr("share.sharedBy", { name: st.sharedBy.map((id) => s.people.find((x) => x.id === id)?.name ?? "").join(", ") })}>
                <Users size={11} />
                {tr("share.from", { name: firstName(s, st.sharedBy[0]!) })}
              </span>
            )}
            {!projectId && p && (
              <span className="ml-row-project">
                <ProjectTag project={p} tip={`${projectTitle(p, s)}`} />
              </span>
            )}
          </div>
        </div>
        <span className="ml-row-actions" onClick={(e) => e.stopPropagation()}>
          <IconBtn small label={tr("mail.flag")} icon={<Flag size={14} />} on={c.flagged} onClick={(e) => menu.openBelow(e.currentTarget, flagEntries(s, ref(c.id)), tr("mail.flag"))} />
          {!st.sharedOnly && <IconBtn small label={tr("common.archive2")} icon={<Archive size={14} />} onClick={() => archive(ref(c.id)) && c.id === selectedConv && leave(c.id)} />}
          {!st.sharedOnly && <IconBtn small label={tr("common.delete")} icon={<Trash2 size={14} />} onClick={() => trash(s, ref(c.id)) && c.id === selectedConv && leave(c.id)} />}
          <IconBtn
            small
            label={tr("common.moreActions")}
            icon={<MoreHorizontal size={14} />}
            onClick={(e) => menu.openBelow(e.currentTarget, () => rowMenu(c), tr("mail.conversation2"))}
          />
        </span>
      </div>
    );
  };

  // ---------------------------------------------------------------- Handy (Etappe 2)
  // Zeile wie in Mail-Apps (Gmail/Outlook/Apple Mail): Avatar statt Erledigt-Kreis (Tipp darauf = Auswahl), Punkt für
  // Ungelesen, Wischen nach rechts = Erledigt, nach links = Projekt zuordnen, langes Drücken = Auswahlmodus.
  const suggester = useMemo(() => (mobile && !projectId ? makeSuggester(s) : null), [mobile, projectId, s]);
  const togglePick = (id: ID) => {
    setSelecting(true);
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const endSelection = () => {
    setSelecting(false);
    setPicked([]);
  };
  useEffect(() => {
    if (selecting && !picked.length) setSelecting(false);
  }, [selecting, picked.length]);
  const longPress = useLongPress((el) => {
    const id = el.dataset.conv;
    if (id) togglePick(id);
  });
  const swipeDone = (c: Conversation) => {
    const r = ref(c.id);
    const was = convState(getState(), r).done;
    toggleDone(getState(), r);
    toast(was ? tr("mail.markedAsOpen") : tr("mail.markedAsDone"), { label: tr("common.undo"), run: undoThis() });
  };

  /** Wischen an der Handy-Zeile – dieselben Aktionen in der klassischen Liste und im Verlauf (#412) */
  const wischen = (c: Conversation): { start?: SwipeAction; end?: SwipeAction } => {
    const st = convState(s, ref(c.id));
    return {
      start: noReply
            ? { label: tr("common.done2"), icon: <CheckCircle2 />, tone: "done", run: () => noReplyDone([c.id]) }
            : doneUi && st.hasIncoming
            ? { label: st.done ? tr("mail.markAsOpen") : tr("common.done2"), icon: <CheckCircle2 />, tone: "done", run: () => swipeDone(c) }
            : !st.sharedOnly
              ? { label: tr("common.archive2"), icon: <Archive />, tone: "neutral", run: () => archive(ref(c.id)) }
              : undefined,
      end: !st.sharedOnly ? { label: tr("mobil.project"), icon: <FolderKanban />, tone: "assign", run: () => setAssignFor({ ids: [c.id] }) } : undefined,
    };
  };

  const mobileRow = (c: Conversation) => {
    const st = convState(s, ref(c.id));
    const p = s.projects.find((x) => x.id === c.projectId);
    const lastIn = [...c.mails].reverse().find((m) => m.direction === "in");
    const latest = c.latest;
    const who = c.draftOnly ? latest.to.map((a) => a.name || a.email).join(", ") || tr("mail.noRecipient") : isSent || noReply || !lastIn ? `An: ${latest.to.map((a) => a.name || a.email).join(", ")}` : addressName(lastIn.from);
    const face = lastIn && !isSent && !noReply ? addressName(lastIn.from) : (latest.to[0]?.name || latest.to[0]?.email || "?");
    const due = conversationDue(c.mails);
    const on = picked.includes(c.id);
    const sug = !p && !projectId && st.hasIncoming && !st.sharedOnly ? suggester?.(c.id) : null;
    const sp = sug ? s.projects.find((x) => x.id === sug.projectId) : undefined;
    return (
      <SwipeRow key={c.id} disabled={selecting || isLeaving(c.id)} {...wischen(c)}>
        <div
          data-conv={c.id}
          role="option"
          aria-selected={on}
          tabIndex={-1}
          className={`ml-row is-m${c.unread ? " is-unread" : ""}${on ? " is-selected" : ""}${doneUi && st.done ? " is-done" : ""}${isLeaving(c.id) ? " is-leaving" : ""}`}
          aria-hidden={isLeaving(c.id) || undefined}
          {...longPress}
          onClick={() => (selecting ? togglePick(c.id) : open(c))}
          onContextMenu={(e) => {
            // Maus/Stift am Handy-Layout: Kontextmenü wie gehabt; der Finger startet die Auswahl (langes Drücken)
            e.preventDefault();
            if (!selecting) menu.openAt(e, () => rowMenu(c), tr("mail.conversation2"));
          }}
        >
          <button
            type="button"
            className={`ml-row-face${on ? " is-on" : ""}`}
            aria-label={tr("mobil.selectMail")}
            aria-pressed={on}
            onClick={(e) => {
              e.stopPropagation();
              togglePick(c.id);
            }}
          >
            {on ? <Check size={20} strokeWidth={3} /> : <Avatar person={{ name: face }} size={40} title={false} />}
          </button>
          <div className="ml-row-main">
            <div className="ml-row-line">
              {c.draftOnly && <span className="ml-draft-label">{tr("common.draft")}</span>}
              <span className="ml-row-from app-ellipsis">{who}</span>
              {c.mails.length > 1 && <span className="ml-row-n app-num">{c.mails.length}</span>}
              {noticeConvs.has(c.id) && <NoticeDot kind="mail" id={c.id} className="ml-row-notice" />}
              <span className="ml-row-time app-num">{fmtRelative(latest.date)}</span>
            </div>
            <div className="ml-row-line">
              <span className="ml-row-subject app-ellipsis">{c.subject}</span>
              <span className="ml-row-icons">
                <MailZeichen id={latest.id} mails={c.mails} />
                {c.attachments > 0 && <Paperclip size={14} aria-label={tr("mail.attachment")} />}
                {c.flagged && <Flag size={14} fill="currentColor" className={due ? `ml-flag is-${dueState(due)}` : "ml-flag"} aria-label={tr("mail.flagged")} />}
              </span>
            </div>
            <div className="ml-row-line">
              <span className="ml-row-snippet app-ellipsis">{latest.body.replace(/\s+/g, " ").trim() || "—"}</span>
              {due && <span className={`ml-due is-${dueState(due)}`}>{fmtDue(due)}</span>}
              {projectId && c.mailboxIds.every((b) => s.mailboxes.find((x) => x.id === b)?.kind === "shared") && <span className="app-tag is-quiet">info@</span>}
              {projectId && st.sharedBy.length > 0 && (
                <span className="app-tag is-quiet ml-shared-by">
                  <Users size={11} />
                  {tr("share.from", { name: firstName(s, st.sharedBy[0]!) })}
                </span>
              )}
              {!projectId && p && (
                <span className="ml-row-project">
                  <ProjectTag project={p} tip={`${projectTitle(p, s)}`} />
                </span>
              )}
              {sp && (
                <button
                  type="button"
                  className="app-tag is-outline ml-psug"
                  aria-label={tr("mobil.suggestTag", { name: sp.name })}
                  onClick={(e) => {
                    e.stopPropagation();
                    setAssignFor({ ids: [c.id] });
                  }}
                >
                  <ProjectIcon project={sp} size={13} />
                  <span className="app-ellipsis">{sp.name}?</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </SwipeRow>
    );
  };

  // Leere Liste: noch nicht aus Outlook gelesen, wird geladen, Posteingang leer bzw. keine Treffer – dieselben Zustände in
  // der klassischen Liste und im Verlauf (#412)
  const leer = (
    !shown.length && inboxView && filter === "all" && !searching && unreadBox ? (
        // Echter Betrieb, Postfach noch nie aus Outlook gelesen (erster Abgleich läuft, Berechtigung fehlt): nicht „leer ✓“
        <Empty icon={<Inbox size={22} />}>
          <strong>{tr("mail.notReadYet")}</strong>
          <div className="app-muted">{s.graph?.error ? tr("mail.notReadReason", { reason: s.graph.error }) : tr("mail.notReadPending")}</div>
        </Empty>
      ) : !shown.length && inboxView && filter === "all" && !searching && laden ? (
        <Loading kind="lines" lines={5} className="app-empty-loading" />
      ) : !shown.length && inboxView && filter === "all" && !searching ? (
        <div className="ml-zero" role="status">
          <span className="ml-zero-icon">
            <CheckCircle2 size={26} />
          </span>
          <strong>{tr("mail.inboxEmpty")}</strong>
          {real && s.graph?.lastSync && <span className="app-muted app-num">{tr("mail.syncedAt", { when: fmtRelative(s.graph.lastSync) })}</span>}
          <Btn variant="ghost" icon={<Layers size={14} />} onClick={() => (setFolder(`${homeBox}:all`), selectItem(null))}>
            {tr("mail.allEmails")}
          </Btn>
        </div>
      ) : !shown.length && (
        <Empty
          laden={!searching}
          icon={<Inbox size={22} />}
          action={
            filter !== "all" || searching ? (
              <Btn variant="ghost" onClick={() => (setFilter("all"), setQuery(""))}>
                {tr("common.resetFilters")}
              </Btn>
            ) : undefined
          }
        >
          {searching || filter !== "all" ? tr("common.noResults") : tr("mail.noMessages")}
        </Empty>
      )
  ) || null;
  // Suche im ganzen Postfach in Microsoft 365 unter den Treffern – dieselbe in der klassischen Liste und im Verlauf (#412)
  const aeltereSuche = searching && real ? <OlderSearch s={s} mailboxId={homeBox} text={serverQuery} /> : null;
  // Handy: Mehrfachauswahl (langes Drücken) und Projekt zuordnen aus dem Wischen – dieselben im Verlauf (#412)
  const auswahlLeiste = mobile && selecting ? (
    <SelectionMode
            title={tr("mobil.selected", { count: picked.length })}
            closeLabel={tr("mobil.endSelection")}
            onClose={endSelection}
            toggleAll={
              picked.length < conversations.length
                ? { label: tr("mobil.selectAll"), run: () => setPicked(conversations.map((c) => c.id)) }
                : { label: tr("mobil.selectNone"), run: endSelection }
            }
            actions={[
              ...(checkUi ? [{ label: tr("common.done2"), icon: <CheckCircle2 />, run: () => ((noReply ? noReplyDone(picked) : bulk("done", picked, boxes)), endSelection()) }] : []),
              { label: tr("mobil.project"), icon: <FolderKanban />, run: () => setAssignFor({ ids: picked, then: endSelection }) },
              { label: tr("common.archive2"), icon: <Archive />, run: () => (bulk("archive", picked, boxes), endSelection()) },
              { label: tr("common.delete"), icon: <Trash2 />, danger: true, run: () => trashPicked(picked) },
              {
                label: tr("mobil.more"),
                icon: <MoreHorizontal />,
                run: (el) => {
                  const one = picked.length === 1 ? conversations.find((c) => c.id === picked[0]) : undefined;
                  menu.openBelow(
                    el,
                    one
                      ? () => rowMenu(one)
                      : [
                          { label: tr("common.markAsRead"), icon: <MailOpen size={16} />, onSelect: () => (bulk("read", picked, boxes), endSelection()) },
                          { label: tr("common.markAsUnread"), icon: <Mail size={16} />, onSelect: () => (bulk("unread", picked, boxes), endSelection()) },
                        ],
                    tr("mobil.selected", { count: picked.length }),
                  );
                },
              },
            ]}
          />
  ) : null;
  const zuordnenBlatt = assignFor ? <ProjectSheet ids={assignFor.ids} onClose={() => setAssignFor(null)} onAssigned={assignFor.then} /> : null;
  // Handy: Neu unten rechts über der Liste – derselbe Knopf in der klassischen Liste und im Verlauf (#412)
  const neuKnopf =
    mobile && !selecting ? (
      <button type="button" className="ml-fab" onClick={newMail} aria-label={tr("mail.newMessage")}>
        <PenSquare size={20} />
        {tr("common.new")}
      </button>
    ) : null;

  const list = (
    <div className="ml-list" ref={(el) => ((listRef as { current: HTMLDivElement | null }).current = el, listZone(el), listScroll(el), toTop.ref(el))} role="listbox" aria-label={tr("common.messages")} onContextMenu={(e) => {
      // Leerraum der Liste (Outlook): Neue Mail, Einfügen, Ordnerbefehle, Sortierung, Filter
      if ((e.target as HTMLElement).closest(".ml-row, button, input")) return;
      const clip = getAppClipboard();
      menu.openAt(e, [
        { label: tr("mail.newEmail"), icon: <PenSquare size={16} />, onSelect: newMail },
        projectId && clip?.kind === "mail" ? { label: tr("common.paste", { label: clip.label }), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), onSelect: () => pasteNow() } : null,
        "divider",
        ...folderActions(folder),
        { label: tr("common.sort"), items: sortEntries() },
        { label: tr("common.filter"), items: filters.map((f) => ({ label: f.label, checked: filter === f.value ? true : undefined, onSelect: () => setFilter(f.value) })) },
      ], tr("common.messages"));
    }}>
      {groups.map((g, gi) => (
        <div key={g.label ?? gi}>
          {g.label && <div className="app-group-head ml-list-group">{g.label}</div>}
          <Windowed count={g.items.length} render={(i) => (mobile ? mobileRow(g.items[i]!) : row(g.items[i]!))} estimate={mobile ? 88 : 58} />
        </div>
      ))}
      {leer}
      {aeltereSuche}
      {/* Handy: Abgleich nur 30 Tage (domain/mail.ts mailWindowDays), ältere Mails auf Abruf */}
      {aeltere && <AeltereLaden key={`${projectId}|${folder}`} folder={folder} projectId={projectId} />}
      {toTop.button}
    </div>
  );

  // Wenig Platz (schmales Fenster, offene Projekteigenschaften): Ordner als Menü, Filter als Menü, Suche als Lupe,
  // Sortierung und Synchronisation im „…“; passen Liste und Lesebereich nicht nebeneinander, steht der Lesebereich allein.
  const hasRight = !!(compose || selectedConv || (picked.length > 1 && !mobile));
  // halbes Büro-Fenster (754 px mit Symbolleiste, #320): der Lesebereich macht der Liste Platz statt sie auf 280 px zu drücken
  const stacked = !mobile && hasRight && viewW < 720;
  const compactFolders = verlauf || mobile || viewW < foldersW + (hasRight ? listW + 460 : 420);
  const narrow = mobile || viewW < 900;
  const tight = !mobile && (viewW < 640 || calmUi);
  const listWidth = hasRight && !stacked ? Math.max(280, Math.min(listW, viewW - (compactFolders ? 0 : foldersW) - 420)) : undefined;
  const sortEntries = (): MenuEntry[] => SORTS.map((o) => ({ label: o.label, checked: sort === o.value, onSelect: () => setSort(o.value) }));

  const searchField = (
    <label className="app-search ml-search">
      <Search size={14} />
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={tr("common.search")}
        aria-label={tr("mail.searchEmail")}
        autoFocus={mobile || tight}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          if ((mobile || tight) && !query) setSearchOpen(false);
          setQuery("");
        }}
      />
      {query && <IconBtn small label={tr("common.clearSearch")} icon={<X size={12} />} onClick={() => setQuery("")} />}
      <IconBtn small label={tr("mail.searchOptions")} icon={<SlidersHorizontal size={13} />} on={searchPop.isOpen} onClick={(e) => searchPop.open(e.currentTarget.closest("label") ?? e.currentTarget)} />
      {searchPop.render(
        (close) => (
          <SearchPanel
            query={query}
            all={searchAll}
            folderLabel={folderLabel(s, folder)}
            onApply={(q, a) => {
              setQuery(q);
              setSearchAll(a);
            }}
            onClose={close}
          />
        ),
        { label: tr("mail.searchOptions"), align: "end", className: "ml-sp-pop" },
      )}
    </label>
  );

  // Mobil (Etappe 2, Gmail/Outlook): Ordner (mit Sortierung im Blatt) als erster Chip, dahinter Filter als Chips mit
  // Zahl und rechts die Lupe – eine Zeile statt zwei (Größenabgleich mit Gmail 21.11.2026: Kopf war doppelt so hoch);
  // Neu als Schwebeknopf unten rechts im Daumenbereich
  const chipCount = (f: Filter) => (f === "open" ? all.filter((c) => c.open).length : f === "unread" ? all.filter((c) => c.unread).length : 0);
  const mobileToolbar = searchOpen ? (
    <div className="app-toolbar ml-toolbar is-search">
      {searchField}
      <Btn variant="ghost" onClick={() => (setSearchOpen(false), setQuery(""))}>
        {tr("common.done")}
      </Btn>
    </div>
  ) : (
    <div className="app-toolbar ml-toolbar is-chips">
      <div className="ml-fchips" role="group" aria-label={tr("common.filter")}>
        <MenuButton
          label={tr("common.folder")}
          className="ml-fchip ml-folder-btn"
          entries={() => [...folderMenu(), "divider", { label: tr("mail.sortOrder"), icon: <ArrowUpDown size={16} />, items: sortEntries() }, ...moreEntries(), { label: tr("mail.outlookSync"), icon: <ArrowLeftRight size={16} />, onSelect: () => setSyncOpen(true) }]}
        >
          {folderIcon(folder.startsWith("project:") ? folder : folder.endsWith(":all") ? "all" : s.mailFolders.find((f) => f.id === folder)?.kind ?? "", 15)}
          <span className="app-ellipsis">{folderLabel(s, folder)}</span>
          <ChevronDown size={14} />
        </MenuButton>
        {filters.map((f) => {
          const n = chipCount(f.value);
          return (
            <button key={f.value} type="button" className={`ml-fchip${filter === f.value ? " is-on" : ""}`} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.value === "attachments" && <Paperclip size={14} />}
              {f.label}
              {n > 0 && <span className="ml-fchip-n app-num">{n}</span>}
            </button>
          );
        })}
      </div>
      <IconBtn label={tr("common.search")} icon={<Search size={20} />} on={!!query} onClick={() => setSearchOpen(true)} />
      <SyncButton s={s} open={syncOpen} onOpen={setSyncOpen} button={false} />
    </div>
  );

  const toolbar = mobile ? mobileToolbar : tight && (searchOpen || query) ? (
    <div className="app-toolbar ml-toolbar is-search">
      {searchField}
      <Btn variant="ghost" onClick={() => (setSearchOpen(false), setQuery(""))}>
        {tr("common.done")}
      </Btn>
    </div>
  ) : tight ? (
    <div className="app-toolbar ml-toolbar">
      {compactFolders && (
        <MenuButton label={tr("common.folder")} className="app-btn is-ghost ml-folder-btn" entries={folderMenu}>
          {folderIcon(folder.startsWith("project:") ? folder : folder.endsWith(":all") ? "all" : s.mailFolders.find((f) => f.id === folder)?.kind ?? "", 15)}
          <span className="app-ellipsis">{folderLabel(s, folder)}</span>
          <ChevronDown size={14} />
        </MenuButton>
      )}
      <MenuButton label={tr("common.filter")} className={`app-icon-btn${filter !== "all" ? " is-on" : ""}`} tip={`Filter: ${filters.find((f) => f.value === filter)!.label}`} entries={() => filters.map((f) => ({ label: f.label, checked: filter === f.value, onSelect: () => setFilter(f.value) }))}>
        <ListFilter size={16} />
      </MenuButton>
      <span className="app-spacer" />
      <IconBtn label={tr("common.search")} icon={<Search size={16} />} onClick={() => setSearchOpen(true)} />
      <MenuButton
        label={tr("common.moreActions")}
        entries={() => [{ label: tr("mail.sortOrder"), icon: <ArrowUpDown size={16} />, items: sortEntries() }, { label: tr("mail.outlookSync"), icon: <ArrowLeftRight size={16} />, onSelect: () => setSyncOpen(true) }, "divider", ...moreEntries()]}
      >
        <MoreHorizontal size={16} />
      </MenuButton>
      <SyncButton s={s} open={syncOpen} onOpen={setSyncOpen} button={false} />
      <Btn variant="primary" icon={<PenSquare size={15} />} onClick={newMail} tip={tr("mail.newMessage")}>
        {tr("common.new")}
      </Btn>
    </div>
  ) : (
    <div className="app-toolbar ml-toolbar">
      {compactFolders && (
        <MenuButton label={tr("common.folder")} className="app-btn is-ghost" entries={folderMenu}>
          {folderIcon(folder.startsWith("project:") ? folder : folder.endsWith(":all") ? "all" : s.mailFolders.find((f) => f.id === folder)?.kind ?? "", 15)}
          <span className="app-ellipsis">{folderLabel(s, folder)}</span>
          <ChevronDown size={14} />
        </MenuButton>
      )}
      {narrow ? (
        <MenuButton label={tr("common.filter")} className="app-btn is-ghost" entries={() => filters.map((f) => ({ label: f.label, checked: filter === f.value, onSelect: () => setFilter(f.value) }))}>
          <ListFilter size={15} />
          {filters.find((f) => f.value === filter)!.label}
          <ChevronDown size={14} />
        </MenuButton>
      ) : (
        <Segments label={tr("common.filter")} value={filter} options={filters} onChange={setFilter} />
      )}
      <span className="app-spacer" />
      {searchField}
      <MenuButton label={tr("mail.sortOrder")} tip={tr("mail.sort", { label: SORTS.find((x) => x.value === sort)!.label })} entries={sortEntries}>
        <ArrowUpDown size={16} />
      </MenuButton>
      <SyncButton s={s} open={syncOpen} onOpen={setSyncOpen} />
      <MenuButton label={tr("common.moreActions")} entries={moreEntries}>
        <MoreHorizontal size={16} />
      </MenuButton>
      <Btn variant="primary" icon={<PenSquare size={15} />} onClick={newMail} tip={tr("mail.newMessage")}>
        {tr("common.new")}
      </Btn>
    </div>
  );

  const done = () => setPicked([]);
  const bulkPane = (
    <div className="ml-bulk" aria-label={tr("mail.multipleSelection")}>
      <div className="ml-bulk-stack" aria-hidden>
        <span />
        <span />
        <span>
          <Mail size={18} />
        </span>
      </div>
      <strong className="ml-bulk-title">{tr("mail.conversationsSelectedCount", { count: picked.length })}</strong>
      <div className="ml-bulk-actions">
        <Btn icon={<MailOpen size={15} />} onClick={() => bulk("read", picked, boxes)}>
          {tr("mail.read")}
        </Btn>
        <Btn icon={<CheckCircle2 size={15} />} onClick={() => ((noReply ? noReplyDone(picked) : bulk("done", picked, boxes)), done())}>
          {tr("common.done2")}
        </Btn>
        <Btn icon={<FolderKanban size={15} />} onClick={() => openProjectPick({ title: tr("common.assignProject"), subtitle: tr("mail.conversationsSelectedCount", { count: picked.length }), onPick: (id) => (assignConversations(picked, id), done()) })}>
          {tr("common.assignProject")}
        </Btn>
        <Btn icon={<Archive size={15} />} onClick={() => (bulk("archive", picked, boxes), done())}>
          {tr("common.archive2")}
        </Btn>
        <Btn icon={<Trash2 size={15} />} onClick={() => trashPicked(picked)}>
          {tr("common.delete")}
        </Btn>
      </div>
      <Btn variant="ghost" onClick={done}>
        {tr("common.clearSelection")}
      </Btn>
    </div>
  );

  const right = compose ? (
    <Composer key={compose.key} s={s} initial={compose.input} contextProjectId={projectId} scope={scope} onClose={() => setCompose(null)} onSent={(id) => selectItem(getState().mails.find((m) => m.id === id)?.conversationId ?? null)} />
  ) : picked.length > 1 && !mobile ? (
    bulkPane
  ) : selectedConv ? (
    <Reader
      key={sitz}
      s={s}
      conv={ref(selectedConv)}
      inTrash={folder.endsWith("trash")}
      contextProjectId={projectId}
      folders={moveTargets}
      replyRequest={replyReq}
      stacked={stacked}
      onBack={() => selectItem(null)}
      onLeave={() => leave(selectedConv)}
      onOpenConversation={(id) => selectItem(id)}
      onForwardAttachment={() => forwardAsAttachment(ref(selectedConv))}
      onAssign={mobile ? () => setAssignFor({ ids: [selectedConv] }) : undefined}
      onStep={
        mobile
          ? (delta) => {
              // Handy: vorige/nächste Mail ersetzt die offene (kein weiterer Verlaufseintrag – Zurück führt zur Liste)
              const i = conversations.findIndex((c) => c.id === selectedConv);
              const next = i < 0 ? undefined : conversations[i + delta];
              if (next) selectItem(next.id);
            }
          : undefined
      }
      stepState={mobile ? { older: conversations.findIndex((c) => c.id === selectedConv) < conversations.length - 1, newer: conversations.findIndex((c) => c.id === selectedConv) > 0 } : undefined}
    />
  ) : null;


  if (verlauf)
    return (
      <VerlaufMail
        s={s}
        scope={scope}
        projectId={projectId}
        boxes={boxes}
        homeBox={homeBox}
        mobile={mobile}
        folder={folder}
        inTrash={folder.endsWith("trash")}
        conversations={conversations}
        byDate={sort === "date-desc"}
        query={deferredQuery}
        selectedConv={selectedConv}
        sitz={sitz}
        open={(id) => {
          const c = conversations.find((x) => x.id === id);
          if (c) open(c);
          else if (mobile) openItem(id);
          else selectItem(id);
        }}
        select={(id) => (setCompose(null), selectItem(id))}
        rowMenu={(id) => {
          const c = conversations.find((x) => x.id === id);
          return c ? rowMenu(c) : [];
        }}
        openMenu={(e, entries, label) => menu.openAt(e, entries, label)}
        bindList={(el) => ((listRef as { current: HTMLDivElement | null }).current = el, listZone(el), listScroll(el))}
        toolbar={toolbar}
        compose={compose ? <Composer key={compose.key} s={s} initial={compose.input} contextProjectId={projectId} scope={scope} onClose={() => setCompose(null)} onSent={(id) => selectItem(getState().mails.find((m) => m.id === id)?.conversationId ?? null)} /> : null}
        openCompose={(input) => setCompose({ key: Date.now(), input })}
        replyReq={replyReq}
        folders={moveTargets}
        onLeave={leave}
        forwardAsAttachment={(id) => forwardAsAttachment(ref(id))}
        doneUi={doneUi}
        aeltere={aeltere}
        neuKnopf={neuKnopf}
        handy={mobile ? { wischen, selecting, picked, togglePick, longPress, auswahlLeiste, zuordnenBlatt } : null}
        aeltereSuche={aeltereSuche}
        leer={leer}
        noReply={noReply}
        menuElement={menu.element}
      />
    );

  // Leser bzw. Entwurf an fester Stelle im Baum (Portal), die Anordnung (Handy, gestapelt, nebeneinander) gibt nur den
  // Platz vor: beim Ziehen über 760/700 px hängt nichts neu ein – sonst schloss sich ein offenes Vorschau-Popup und ein
  // Entwurf verlor Ungespeichertes, z. B. den eben angehängten Anhang (Rückmeldung 27.11. zu #230)
  const rightNode = right && rightHost ? createPortal(right, rightHost, "ml-right") : null;
  const slot = right ? <HostSlot host={rightHost} /> : null;
  const layout = (() => {
  if (mobile)
    return (
      <div className="ml-view is-mobile" ref={viewRef}>
        {right ? (
          <div className="ml-mobile-pane">
            {compose && <DetailBack icon={<ChevronRight size={18} style={{ transform: "rotate(180deg)" }} />} onBack={() => setCompose(null)} />}
            {slot}
          </div>
        ) : (
          <>
            {toolbar}
            {list}
            {neuKnopf}
          </>
        )}
        {!right && auswahlLeiste}
        {zuordnenBlatt}
        {menu.element}
      </div>
    );

  if (stacked)
    return (
      <div className="ml-view is-stacked" ref={viewRef}>
        {compose && (
          <div className="app-toolbar ml-toolbar">
            <Btn variant="ghost" icon={<ChevronRight size={16} style={{ transform: "rotate(180deg)" }} />} onClick={() => setCompose(null)}>
              {folderLabel(s, folder)}
            </Btn>
          </div>
        )}
        <div className="ml-mobile-pane">{slot}</div>
        {menu.element}
      </div>
    );

  return (
    <div className="ml-view" ref={viewRef}>
      {toolbar}
      <Panes>
        {!compactFolders && (
          <>
            <Pane width={foldersW} label={tr("common.folder")} className="ml-folders-pane">
              {folderPane()}
            </Pane>
            <Divider label={tr("mail.folderWidth")} value={foldersW} min={160} max={380} onChange={setFoldersW} onReset={resetFoldersW} />
          </>
        )}
        <Pane width={listWidth} label={tr("common.messages")}>
          {list}
        </Pane>
        {right && (
          <>
            <Divider label={tr("common.listWidth")} value={listWidth ?? listW} min={280} max={760} onChange={setListW} onReset={resetListW} />
            <Pane label={tr("mail.readingPane")} className="ml-right">
              {slot}
            </Pane>
          </>
        )}
      </Panes>
      {menu.element}
    </div>
  );
  })();
  return (
    <>
      {layout}
      {rightNode}
    </>
  );
}

/**
 * Platzhalter, in den der feste Knoten von Leser/Entwurf eingehängt wird (Anordnung wechselt, der Inhalt bleibt). Beide
 * Hüllen ohne eigene Box (`display: contents`): Flex-Anordnung wie vorher
 */
function HostSlot({ host }: { host: HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    el.appendChild(host);
    restoreInside(host);
    return () => {
      // Aushängen nimmt Fokus, Cursor und Bildlaufstand mit (auch der Probe-Abbau im StrictMode): merken, im neuen
      // Platz wiederherstellen – sonst stand der Cursor einer neuen Mail nicht mehr in „An“
      keepInside(host);
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  return <div ref={ref} className="ml-right-slot" />;
}

type Kept = { focus?: HTMLElement; field?: { start: number | null; end: number | null }; range?: Range; scroll: [Element, number, number][] };
const kept = new WeakMap<HTMLElement, Kept>();
function keepInside(host: HTMLElement) {
  const a = document.activeElement;
  const k: Kept = { scroll: [] };
  if (a instanceof HTMLElement && host.contains(a)) {
    k.focus = a;
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) {
      try {
        k.field = { start: a.selectionStart, end: a.selectionEnd };
      } catch {
        // Feldart ohne Auswahl (z. B. email): nur Fokus
      }
    }
  }
  const sel = document.getSelection();
  if (sel?.rangeCount && host.contains(sel.getRangeAt(0).startContainer)) k.range = sel.getRangeAt(0).cloneRange();
  for (const e of host.querySelectorAll("*")) if (e.scrollTop || e.scrollLeft) k.scroll.push([e, e.scrollTop, e.scrollLeft]);
  kept.set(host, k);
}
function restoreInside(host: HTMLElement) {
  const k = kept.get(host);
  kept.delete(host);
  if (!k) return;
  for (const [e, top, left] of k.scroll) if (e.isConnected) (e.scrollTop = top), (e.scrollLeft = left);
  // nur, wenn inzwischen nichts anderes den Fokus genommen hat
  const free = !document.activeElement || document.activeElement === document.body;
  if (!k.focus?.isConnected || !host.contains(k.focus) || !free) return;
  k.focus.focus({ preventScroll: true });
  if (k.field && (k.focus instanceof HTMLInputElement || k.focus instanceof HTMLTextAreaElement)) {
    try {
      k.focus.setSelectionRange(k.field.start, k.field.end);
    } catch {
      // Feldart ohne Auswahl
    }
  } else if (k.range && k.range.startContainer.isConnected) {
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(k.range);
  }
}

// ---------------------------------------------------------------- Synchronisationsprotokoll

function SyncButton({ s, open, onOpen, button = true }: { s: State; open: boolean; onOpen: (open: boolean) => void; button?: boolean }) {
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  // unter der Toolbar, rechtsbündig am Knopf, nie über den Fensterrand
  useLayoutEffect(() => {
    if (!open || !wrap.current) return;
    const r = wrap.current.getBoundingClientRect();
    const bar = wrap.current.closest(".app-toolbar")?.getBoundingClientRect() ?? r;
    const width = Math.min(380, window.innerWidth - 16);
    setPos({ left: Math.max(8, Math.min(r.right - width, window.innerWidth - 8 - width)), top: bar.bottom + 4, width });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && onOpen(false);
    // Esc schließt nur dieses Popover, nicht zugleich die offene Mail (eine Ebene je Esc)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, onOpen]);
  const events = [...s.sync].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40);
  const icon = (d: string) =>
    d === "to-outlook" || d === "to-teams" ? <ArrowUpRight size={14} /> : d === "from-outlook" || d === "from-teams" ? <ArrowDownLeft size={14} /> : <ArrowLeftRight size={14} />;
  return (
    <span className="ml-sync" ref={wrap}>
      {button && <IconBtn label={tr("mail.syncWithOutlook")} icon={<ArrowLeftRight size={16} />} on={open} expanded={open} popup="dialog" onClick={() => onOpen(!open)} />}
      {open && pos && (
        <div className="app-popover ml-popover" role="dialog" aria-label={tr("mail.sync")} style={pos}>
          <div className="ml-popover-head">
            <span className="ml-sync-dot" />
            <strong>Outlook · Teams</strong>
            <span className="app-muted">{tr("mail.connected")}</span>
          </div>
          <div className="ml-popover-list">
            {events.map((e) => (
              <div key={e.id} className="ml-sync-row">
                <span className="app-muted">{icon(e.direction)}</span>
                <span className="ml-sync-text">{e.text}</span>
                <span className="app-muted app-num">{fmtRelative(e.at)}</span>
              </div>
            ))}
            {!events.length && <div className="app-muted ml-sync-row">{tr("mail.noChangesYet")}</div>}
          </div>
        </div>
      )}
    </span>
  );
}

