// Lesebereich: Verlauf einer Konversation mit Kopf/Empfängern, Anhängen und Inline-Antwort.

import { addressName } from "../../domain/address-list";
import { AddressName } from "./addressActions";
import { nachladen } from "../../ui/nachladen";
import { MailZeichen } from "./zeichen";
import { LocLinks } from "../locate/LocLinks";
import { projectTitle } from "../../domain/selectors";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDeviceValue } from "../../ui/remember";
import { splitQuotedText, quotedFrom } from "../../domain/mail-compose";
import { QuoteToggle, ZitatOffen } from "./QuoteToggle";
import { Lock, Users } from "../../ui/icons";
import { isPrivateConversation, setConversationSharing, sharesProjectMails } from "../../domain/mail-share";
import { keepPrivate } from "./bulk";
import { Archive, ArchiveRestore, ArrowLeft, Check, CornerUpLeft, CornerUpRight, Download, Eye, Flag, FolderDown, FolderInput, FolderOpen, MoreHorizontal, Pencil, Printer, ReplyAll, Tag, Trash2, Undo2 } from "../../ui/icons";
import type { Attachment, ID, MailFolder, MailMessage, State } from "../../domain/types";
import { conversationDraft, conversationThread, fileAttachment, filedAttachment, replyInput, sendAnyway, setMailDone, type DraftInput } from "../../domain/mail-actions";
import { NichtSicher } from "./NichtSicher";
import "../../i18n/ansichten";
import { shownAttachments } from "../../domain/mail";
import { categoryColor, conversationCategories, conversationDue, dueState, mailCategories, saveAttachmentTo } from "../../domain/mail-tools";
import { DatePicker, usePopover } from "../tasks/pickers";
import { COMPANY_ROOT, createFolder, personalRootId, projectRootId, projectRoots, type Target } from "../../domain/files";
import { outlookMail } from "../../domain/m365";
import { openAppLink, openInEntry } from "../m365/OpenIn";
import "../files/files.css";
import { fmtDate, fmtRelative, fmtTime } from "../../domain/dates";
import { getState, mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, Btn, Checkbox, IconBtn, PopupHead, ProjectIcon, ProjectTag, tagClass, useMobile } from "../../ui/primitives";
import { type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "./touchMenu";
import { AttachmentChip } from "./attachment-chip";
// Vorschau, Speichern unter, Download erst bei Bedarf (#264: Mail-Startansicht ohne Dateidialoge und Abgleich)
import { PreviewDialog, downloadAttachment } from "./attachments-lazy";
const MoveDialog = nachladen("ablage-wahl", () => import("../files/dialogs").then((m) => ({ default: m.MoveDialog })));
import { startDrag } from "../../ui/dnd";
import { targetsNow } from "../dnd/lazyTargets";
import { pickAssign, categoryEntries, convMenu, convState, countAnywayTop, flagEntries, fmtDue, printConversation, restore, setFlagDue, toggleDone, archive, unarchive, trash, type ConvRef, type ReplyMode } from "./actions";
import { Composer } from "./composer-lazy";
import { mailSignature as signature } from "../../domain/signature";
import { MailBody } from "./MailBody";
import { useGliederung } from "./gliederungLaden";
import { neueAntwortAnfrage } from "./antwortAnfrage";
import { needsReplyTo, replyTarget, useMailView } from "./mailContent";
import { useDunkel, useOriginalHell } from "./mailFarben";
import "../../i18n/verlauf";
import type { Gliederung, KartenKontext } from "./verlauf/klassisch";
import type { VerlaufEintrag } from "../../domain/mail-zerleger";
import { isIcsName, isVcfName } from "../../domain/ics";
import { CalendarPlus, Merge, Split, Sun, UserPlus } from "../../ui/icons";
import { isOwnItem } from "../../domain/selectors";
import { t } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { LinkedWork } from "./LinkedWork";
import { recall, remember, useRememberedScroll } from "../../ui/remember";
import { DetailBack } from "../../ui/detail";
import { NavActions } from "../../ui/navActions";
import { ChevronDown, ChevronUp, FolderKanban, Paperclip } from "../../ui/icons";
import "../../i18n/mobil";
import { onActivate } from "../../ui/keys";
import { clickSelect, hasMods, modsOf, useSelection } from "../../ui/selection";
import "../../i18n/auswahl";
import "../../i18n/mailort";
import { backToInbox, keepInInbox, mailOrt, retryProjectMove } from "../../domain/mail-ort";
import { NotifyButton } from "../notices/NotifyButton";
import { toastSending } from "./send-toast";


export function Reader(props: {
  s: State;
  conv: ConvRef;
  inTrash: boolean;
  contextProjectId: ID | null;
  folders: MailFolder[];
  replyRequest: { mode: ReplyMode; nonce: number } | null;
  /** Lesebereich steht allein (wenig Platz): Zurück statt Schließen */
  stacked?: boolean;
  onBack: () => void;
  onForwardAttachment?: () => void;
  /** Handy: Projekt-Blatt öffnen (MailView) statt des Desktop-Menüs */
  onAssign?: () => void;
  /** Handy: vorige (−1, neuer) bzw. nächste (+1, älter) Mail der Liste */
  onStep?: (delta: number) => void;
  stepState?: { newer: boolean; older: boolean };
  /** Nach Archivieren/Löschen: nächste Konversation öffnen (wie Entf) */
  onLeave?: () => void;
  /** Hop in eine Konversation mit gemeinsamer Vorgeschichte (Zeile in der Konversation) */
  onOpenConversation?: (id: ID) => void;
}) {
  const { s, conv } = props;
  const mobile = useMobile();
  const single = mobile || !!props.stacked;
  const menu = useTouchMenu();
  const duePop = usePopover();
  const thread = conversationThread(s, conv.id, conv.boxes, props.inTrash);
  // Projektentwürfe (z. B. aus der Vorlage) können im Postfach eines anderen Mitglieds liegen
  const draft = conversationDraft(s, conv.id, conv.boxes) ?? (props.contextProjectId && s.conversations[conv.id] === props.contextProjectId ? conversationDraft(s, conv.id, s.mailboxes.map((b) => b.id)) : undefined);
  const st = convState(s, conv);
  const project = s.projects.find((p) => p.id === st.projectId);
  const [reply, setReply] = useState<DraftInput | null>(null);
  // Schon im ersten Bild aufgeklappt (Reader hat key = Konversation): der Inhalt lädt sofort, ohne Zwischenbild
  const [expanded, setExpandedRaw] = useState<Set<ID>>(() => initiallyOpen(conv.id, thread));
  // Auf-/Zugeklapptes merken (je Konversation)
  const setExpanded = (next: Set<ID> | ((prev: Set<ID>) => Set<ID>)) =>
    setExpandedRaw((prev) => {
      const v = typeof next === "function" ? next(prev) : next;
      remember(`mail:expanded:${conv.id}`, [...v]);
      return v;
    });
  // eine neue Kennung derselben Unterhaltung (`sitz`, kennung.ts) scrollt nicht
  const [zuerst] = useState(conv.id);
  const bodyScroll = useRememberedScroll(`mail:reader:${zuerst}`);
  const [preview, setPreview] = useState<{ mail: MailMessage; att: Attachment } | null>(null);
  const [draftHidden, setDraftHidden] = useState(false);
  const [saveAs, setSaveAs] = useState<{ mail: MailMessage; atts: Attachment[] } | null>(null);
  const due = conversationDue(thread);
  const cats = conversationCategories(thread, mailCategories(s, conv.boxes));

  // Neue Konversation: wie zuletzt aufgeklappt (gemerkt je Konversation, Rückmeldung 20.11.), sonst neueste und ungelesene
  useEffect(() => {
    setExpanded(initiallyOpen(conv.id, thread));
    setReply(null);
    setDraftHidden(false);
    // je Unterhaltung neu aufgebaut (Schlüssel `sitz`); eine neue Kennung lässt eine offene Antwort stehen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Neu eingetroffene Nachricht im offenen Verlauf aufklappen
  const newest = thread.at(-1)?.id;
  useEffect(() => {
    if (newest) setExpanded((prev) => (prev.has(newest) ? prev : new Set(prev).add(newest)));
  }, [newest]);

  const replyRequest = useRef(0);
  const startReply = async (mode: ReplyMode, base?: MailMessage) => {
    const request = ++replyRequest.current;
    let target = base ?? [...thread].reverse().find((m) => m.direction === "in") ?? thread.at(-1);
    if (!target) return;
    if (draft) return setDraftHidden(false);
    if (needsReplyTo(target, mode)) target = await replyTarget(target);
    if (request !== replyRequest.current) return;
    const input = replyInput(s, target, mode, conv.boxes.includes(target.mailboxId) ? target.mailboxId : undefined);
    setReply({ ...input, body: `\n\n${signature(s, input.mailboxId)}${input.body}` });
  };

  useEffect(() => {
    if (props.replyRequest && neueAntwortAnfrage(props.replyRequest.nonce)) startReply(props.replyRequest.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.replyRequest?.nonce]);

  // gespeichertes HTML samt Zitat übernehmen: aus dem Text neu gebaut fehlten Bilder, Bildgrößen und Formatierung (#266)
  const draftInput: DraftInput | null = useMemo(
    () =>
      draft
        ? { id: draft.id, mailboxId: draft.mailboxId, to: draft.to, cc: draft.cc, bcc: draft.bcc ?? [], subject: draft.subject, body: draft.body, html: draft.html, quoted: draft.quoted, attachments: draft.attachments, conversationId: draft.conversationId, inReplyTo: draft.inReplyTo, templateSource: draft.templateSource }
        : null,
    // nur beim Öffnen übernehmen, nicht bei jedem Speichern neu setzen
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft?.id],
  );
  const composer = reply ?? (draftHidden ? null : draftInput);
  // Desktop mit Verlauf: Antwort unten angedockt (am Handy Vollbild, ohne Verlauf füllt der Entwurf den Bereich)
  const docked = !mobile && thread.length > 0;
  const [replyHeight, setReplyHeight] = useDeviceValue<number>("mail:replyHeight", 420);

  // Verbesserungen aus dem Verlauf (Rückmeldung 27.11.2026): Zitat gegliedert, Zwischenmails gestrichelt, Hops – sobald der
  // Zerleger geladen ist (lazy, verlauf/klassisch.tsx); bis dahin bzw. ohne ihn wie bisher
  const zm = useGliederung();
  const verlauf = useMemo(() => (zm ? zm.verlaufVon(s, conv.id, conv.boxes, props.inTrash) : null), [zm, s.mails, conv.id, conv.boxes.join("|"), props.inTrash]); // eslint-disable-line react-hooks/exhaustive-deps
  const [zwischenOffen, setZwischenOffen] = useState<Set<string>>(() => new Set());
  const [flash, setFlash] = useState<string | null>(null);
  const threadBox = useRef<HTMLDivElement>(null);
  const jump = (key: string) => {
    // Nachricht der Konversation aufklappen, dann hinscrollen und kurz hervorheben
    if (verlauf?.thread.some((m) => m.id === key)) setExpanded((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    requestAnimationFrame(() => {
      const el = threadBox.current?.querySelector<HTMLElement>(`[data-ml-key="${CSS.escape(key)}"]`);
      el?.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      setFlash(key);
      window.setTimeout(() => setFlash((f) => (f === key ? null : f)), 1600);
    });
  };
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  const replyRef = useRef<(mode: ReplyMode, m: MailMessage) => void>(() => undefined);
  const k: KartenKontext | null = useMemo(
    () =>
      zm && verlauf
        ? zm.kontext({
            s,
            conv,
            thread: verlauf.thread,
            mobile,
            contextProjectId: props.contextProjectId,
            onReply: (art, m) => replyRef.current(art, m),
            onJump: (key) => jumpRef.current(key),
            eintragVon: zm.eintragFinder(verlauf.eintraege, verlauf.thread),
            onPreview: (m, a) => setPreview({ mail: m, att: a }),
            openMenu: (e, entries, label) => (e instanceof HTMLElement ? menu.openBelow(e, entries, label) : menu.openAt(e, entries, label)),
          })
        : null,
    [zm, verlauf, mobile, props.contextProjectId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  replyRef.current = startReply;

  // Menüs lesen beim Zeichnen den aktuellen Zustand: Kategorien-Haken ziehen live nach
  const more = (): MenuEntry[] => {
    const entries = convMenu(getState(), conv, { folders: props.folders, onForwardAttachment: props.onForwardAttachment, onLeave: mobile ? props.onBack : props.onLeave });
    // Handy (#394): warum die Mail nicht zählt, und „Trotzdem zählen“
    return [...countAnywayTop(getState(), conv, thread, mobile), ...entries];
  };
  const categories = (): MenuEntry[] => categoryEntries(getState(), conv);

  // Speichern unter: Projektablagen, eigene Dateien, Unternehmensablage
  const saveRoots = [
    ...(st.projectId ? s.fileRoots.filter((r) => r.id === projectRootId(st.projectId!)) : []),
    ...s.fileRoots.filter((r) => r.id === personalRootId(s.me) || r.id === COMPANY_ROOT),
    ...projectRoots(s).filter((r) => r.projectId !== st.projectId),
  ];
  const saveTo = (target: Target) => {
    if (!saveAs) return;
    const ids: ID[] = [];
    mutate(saveAs.atts.length === 1 ? t("mail.attachmentSaved") : t("mail.attachmentsSaved"), (d) => {
      for (const a of saveAs.atts) {
        const f = saveAttachmentTo(d, saveAs.mail.id, a.id, target);
        if (f) ids.push(f.id);
      }
    });
    setSaveAs(null);
    fillFiledNow();
    const pid = s.fileRoots.find((r) => r.id === target.rootId)?.projectId ?? null;
    const scope = target.rootId === COMPANY_ROOT ? "company" : "personal";
    toast(ids.length === 1 ? t("common.saved", { name: saveAs.atts[0]!.name }) : t("mail.attachmentsSaved2", { count: ids.length }), {
      label: t("common.show2"),
      run: () => (pid ? navigate({ projectId: pid, tab: "files", item: ids[0] }) : navigate({ scope, tab: "files", item: ids[0] })),
    });
  };

  return (
    <div className={`ml-reader${mobile ? " is-m" : ""}`}>
      {mobile ? (
        <>
          <DetailBack icon={<ArrowLeft size={18} />} onBack={props.onBack} />
          <NavActions>
            {props.onStep && (
              <>
                <IconBtn label={t("mobil.newerMail")} icon={<ChevronUp size={22} />} disabled={!props.stepState?.newer} onClick={() => props.onStep!(-1)} />
                <IconBtn label={t("mobil.olderMail")} icon={<ChevronDown size={22} />} disabled={!props.stepState?.older} onClick={() => props.onStep!(1)} />
              </>
            )}
            {st.sharedOnly ? null : st.trashed ? (
              <IconBtn label={t("common.restore")} icon={<Undo2 size={22} />} onClick={() => restore(s, conv)} />
            ) : st.archived ? (
              <IconBtn label={t("mail.moveToInbox")} icon={<ArchiveRestore size={22} />} onClick={() => unarchive(conv)} />
            ) : (
              <IconBtn label={t("common.archive2")} icon={<Archive size={22} />} onClick={() => (archive(conv), props.onBack())} />
            )}
            {!st.sharedOnly && <IconBtn label={st.trashed ? t("common.deletePermanently") : t("common.delete")} icon={<Trash2 size={22} />} onClick={() => (trash(s, conv), props.onBack())} />}
            <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={22} />} onClick={(e) => menu.openBelow(e.currentTarget, more, t("common.moreActions"))} />
          </NavActions>
        </>
      ) : (
      <PopupHead
        className="app-pane-head ml-reader-bar"
        back={single && <DetailBack shortcut="Esc" icon={<ArrowLeft size={18} />} onBack={props.onBack} />}
        title={
          <>
            {!st.trashed && thread.length > 0 && (
              <>
                <Btn variant="ghost" icon={<CornerUpLeft size={15} />} onClick={() => startReply("reply")} tip={t("mail.replyR")}>
                  <span className={mobile ? "ml-sr" : "ml-label"}>{t("common.reply")}</span>
                </Btn>
                <Btn variant="ghost" icon={<ReplyAll size={15} />} onClick={() => startReply("replyAll")} tip={t("mail.replyAll")}>
                  <span className={mobile ? "ml-sr" : "ml-label"}>{t("mail.replyAll")}</span>
                </Btn>
                <Btn variant="ghost" icon={<CornerUpRight size={15} />} onClick={() => startReply("forward")} tip={t("common.forward")}>
                  <span className={mobile ? "ml-sr" : "ml-label"}>{t("common.forward")}</span>
                </Btn>
              </>
            )}
          </>
        }
        actions={
          <>
            {st.hasIncoming && !st.trashed && (
              <button type="button" className={`ml-done-btn${st.done ? " is-on" : ""}`} onClick={() => toggleDone(s, conv)} aria-pressed={st.done} data-tip={st.done ? t("mail.markAsOpenAgain") : t("mail.checkOffAsDone")}>
                <span className={`app-check is-round${st.done ? " is-on" : ""}`}>{st.done && <Check size={11} strokeWidth={3} />}</span>
                <span className={mobile ? "ml-sr" : "ml-label"}>{st.done ? t("common.done2") : t("mail.markDone")}</span>
              </button>
            )}
            {!mobile && !st.sharedOnly && (
              <IconBtn className="ml-opt" label={t("common.assignProject")} icon={<FolderInput size={16} />} onClick={() => pickAssign(s, conv)} />
            )}
            {/* Kollegen benachrichtigen (#174) */}
            {!mobile && <NotifyButton kind="mail" id={conv.id} />}
            <IconBtn label={t("mail.flag")} icon={<Flag size={16} fill={st.flagged ? "currentColor" : "none"} />} on={st.flagged} onClick={(e) => menu.openBelow(e.currentTarget, flagEntries(s, conv), t("mail.flag"))} />
            {!mobile && <IconBtn className="ml-opt" label={t("mail.categorize")} icon={<Tag size={16} />} on={cats.length > 0} onClick={(e) => menu.openBelow(e.currentTarget, categories, t("mail.categorize"))} />}
            {!mobile && <IconBtn className="ml-opt" label={t("mail.print")} shortcut={kbd("Mod P")} icon={<Printer size={16} />} onClick={() => printConversation(s, conv)} />}
            {st.sharedOnly ? null : st.trashed ? (
              <IconBtn label={t("common.restore")} icon={<Undo2 size={16} />} onClick={() => restore(s, conv)} />
            ) : st.archived ? (
              <IconBtn label={t("mail.moveToInbox")} icon={<ArchiveRestore size={16} />} onClick={() => unarchive(conv)} />
            ) : (
              <IconBtn label={t("common.archive2")} shortcut="E" icon={<Archive size={16} />} onClick={() => archive(conv) && props.onLeave?.()} />
            )}
            {!st.sharedOnly && <IconBtn label={st.trashed ? t("common.deletePermanently") : t("common.delete")} shortcut={kbd("Del")} icon={<Trash2 size={16} />} onClick={() => trash(s, conv) && props.onLeave?.()} />}
            <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, more, t("common.moreActions"))} />
          </>
        }
        close={single ? undefined : { shortcut: "Esc", onClick: props.onBack }}
      />
      )}

      <div className={`ml-reader-body${thread.length ? "" : " is-draft-only"}`} ref={bodyScroll}>
        <h1 className="ml-reader-title">
          {(thread[0] ?? draft)?.subject.replace(/^((AW|WG|RE|FW)\s*:\s*)+/i, "") || t("common.noSubject")}
          {(thread.at(-1) ?? draft) && <MailZeichen id={(thread.at(-1) ?? draft)!.id} mails={draft ? [...thread, draft] : thread} />}
        </h1>
        <div className="ml-reader-meta">
          {/* In der Projektansicht steht das Projekt schon links – zuordnen geht über die Leiste und „…“ */}
          {project && project.id !== props.contextProjectId && (
            <ProjectTag project={project} label={`${projectTitle(project, s)}`} tip={t("mail.changeProject")} onClick={() => (props.onAssign ? props.onAssign() : pickAssign(s, conv))} />
          )}
          {!project && (
            <button type="button" className="app-tag is-outline ml-assign" onClick={() => (props.onAssign ? props.onAssign() : pickAssign(s, conv))}>
              <FolderInput size={12} />
              {t("common.assignProject")}
            </button>
          )}
          {project && project.id !== props.contextProjectId && (
            <button type="button" className="ml-meta-link" onClick={() => navigate({ projectId: project.id, tab: "files", item: null })} data-tip={t("mail.openProjectStorage")}>
              <FolderOpen size={13} /> {t("common.storage")}
            </button>
          )}
          {st.flagged && (
            <button type="button" className={`ml-due-chip${due ? ` is-${dueState(due)}` : ""}`} data-tip={t("mail.changeDueDate")} aria-label={t("common.dueDate")} aria-expanded={duePop.isOpen} onClick={(e) => duePop.open(e.currentTarget, "due", t("common.dueDate"))}>
              <Flag size={13} fill="currentColor" />
              <span>{due ? t("common.due", { due: fmtDue(due) }) : t("mail.flagged")}</span>
            </button>
          )}
          {duePop.render(() => (
            <DatePicker
              value={due}
              onPick={(k) => {
                setFlagDue(conv, k);
                duePop.close();
              }}
            />
          ))}
          {cats.map((cat) => (
            <button key={cat} type="button" className={tagClass(categoryColor(s, cat, conv.boxes), "ml-cat")} onClick={(e) => menu.openBelow(e.currentTarget, categories, t("mail.categorize"))}>
              {cat}
            </button>
          ))}
          {/* Geteilte Projektmail: Herkunft; eigene zugeordnete Mail: geteilt oder nur für mich (umschaltbar) */}
          {st.sharedBy.length > 0 && (
            <span className="app-tag is-quiet ml-shared-tag">
              <Users size={12} />
              {t("share.sharedBy", { name: st.sharedBy.map((id) => s.people.find((p) => p.id === id)?.name ?? "").join(", ") })}
            </span>
          )}
          {/* Widerspruch: andere haben dieselbe Mail einem anderen Projekt zugeordnet (domain/mail-links.ts) */}
          {(thread.find((m) => m.projectConflict?.length)?.projectConflict ?? []).map((c) => {
            const other = s.projects.find((p) => p.id === c.projectId);
            return (
              <span key={c.projectId} className="app-tag is-quiet ml-link-conflict">
                {t("termine.linkConflict", { project: other ? projectTitle(other, s) : c.projectId, name: c.byName ?? s.people.find((p) => p.id === c.by)?.name ?? "" })}
              </span>
            );
          })}
          {thread.find((m) => m.linkError)?.linkError && <span className="app-tag is-quiet ml-link-conflict">{t("mail.linkLocal", { text: thread.find((m) => m.linkError)!.linkError!.text })}</span>}
          {project && st.hasOwn && sharesProjectMails(s) && (
            <button
              type="button"
              className="app-tag is-outline ml-share-chip"
              aria-haspopup="menu"
              onClick={(e) =>
                menu.openBelow(e.currentTarget, [
                  { label: t("share.withTeam"), icon: <Users size={16} />, checked: st.sharedByMe, onSelect: () => !st.sharedByMe && mutate(t("share.madeShared"), (d) => setConversationSharing(d, conv.id, true)) },
                  { label: t("share.onlyMe"), icon: <Lock size={16} />, checked: !st.sharedByMe, onSelect: () => st.sharedByMe && keepPrivate([conv.id]) },
                ])
              }
            >
              {st.sharedByMe ? <Users size={12} /> : <Lock size={12} />}
              {st.sharedByMe ? t("share.withTeam") : isPrivateConversation(s, conv.id) ? t("share.onlyMe") : t("share.shareWithTeam")}
            </button>
          )}
          {thread.length > 0 && <span className="app-muted">{thread.length === 1 ? t("mail.n1Message") : t("common.messages2", { count: thread.length })}</span>}
          {draft && draft.mailboxId !== s.mailboxes.find((b) => b.ownerId === s.me)?.id && draft.mailboxId !== s.company.sharedMailboxId && (
            <span className="app-tag is-quiet">{t("mail.draftFrom")} {s.people.find((p) => p.id === s.mailboxes.find((b) => b.id === draft.mailboxId)?.ownerId)?.name}</span>
          )}
          {draft?.templateSource && <span className="app-tag is-quiet">{t("mail.fromTemplate")}</span>}
          {thread.some((m) => m.sendUnklar) && (
            // Ausgang eines Sendeversuchs unklar: erst suchen, dann ggf. erneut senden (graph/exec.ts „mail.send“)
            <span className="app-tag is-quiet" role="status">
              {t("verlauf.checking")}
            </span>
          )}
          {draft?.sendError && (
            <span className="app-tag ml-send-error-tag" data-tip={draft.sendError.unsicher ? undefined : draft.sendError.text}>
              {draft.sendError.unsicher ? t("verlauf.unsure") : t("mail.notSent")}
            </span>
          )}
          {conv.boxes.length > 1 &&
            Array.from(new Set(thread.map((m) => m.mailboxId)))
              .map((id) => s.mailboxes.find((x) => x.id === id))
              .filter((b) => b?.kind === "shared")
              .map((b) => (
                <span key={b!.id} className="app-tag is-quiet" data-tip={t("mail.sharedMailbox")}>
                  {b!.address}
                </span>
              ))}
        </div>

        {draft?.sendError?.unsicher && !composer && !st.trashed && (
          // „Nicht sicher, ob gesendet“: beide Möglichkeiten gleich im Lesebereich (der Entwurf ist zugeklappt)
          <NichtSicher
            s={s}
            mailboxId={draft.mailboxId}
            onSendAnyway={() => {
              // außenwirkung: „Trotzdem senden“ nur auf Klick mit Rückfrage; der Abgleich sucht vorher noch einmal und sendet
              // sonst mit derselben Message-ID (vorhandener Versandweg)
              mutate(t("mail.emailSent"), (d) => void sendAnyway(d, { id: draft.id, mailboxId: draft.mailboxId, to: draft.to, cc: draft.cc, bcc: draft.bcc ?? [], subject: draft.subject, body: draft.body, html: draft.html, quoted: draft.quoted, attachments: draft.attachments, conversationId: draft.conversationId, inReplyTo: draft.inReplyTo }));
              toastSending(draft.id, draft.to.map((a) => a.name || a.email).join(", "));
            }}
          />
        )}
        <LinkedWork s={s} conversationId={conv.id} />
        {/* wie Outlook (#169): neueste Nachricht oben, frühere eingeklappt; dazwischen Zwischenmails (gestrichelt) und Hops */}
        <div className="ml-thread" ref={threadBox}>
          {(verlauf && k ? verlauf.eintraege.map((e, i) => ({ e, key: zm!.eintragKey(e, i) })) : thread.map((m) => ({ e: { art: "nachricht", mail: m } as VerlaufEintrag, key: m.id })))
            .reverse()
            .map(({ e, key }) => {
              if (e.art === "zwischen" && zm && k)
                return (
                  <div key={key} className="ml-zwischen" data-ml-key={key}>
                    <zm.ZwischenKarte
                      k={k}
                      e={e}
                      open={zwischenOffen.has(key)}
                      flash={flash === key}
                      showSubject={false}
                      focused={false}
                      onToggle={() => setZwischenOffen((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; })}
                      onFocus={() => undefined}
                    />
                  </div>
                );
              if (e.art === "sprung" && zm) {
                const other = conversationThread(s, e.nachThread, conv.boxes);
                const first = other[0];
                const names = first ? Array.from(new Set(first.to.filter((a) => !k?.own.has(a.email.toLowerCase())).map((a) => a.name || a.email))).slice(0, 2).join(", ") : "";
                return (
                  <div key={key} className="ml-hop">
                    <zm.HopZeile richtung={e.richtung} title={zm.titel(first?.subject ?? "") || t("common.noSubject")} names={names || "—"} count={other.length} unsure={e.grund === "zitat"} onOpen={() => props.onOpenConversation?.(e.nachThread)} />
                  </div>
                );
              }
              if (e.art !== "nachricht") return null;
              const m = e.mail;
              return (
            <Message
              key={m.id}
              s={s}
              m={m}
              k={k}
              flash={flash === m.id}
              open={expanded.has(m.id)}
              multiBox={conv.boxes.length > 1}
              onToggle={() =>
                setExpanded((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  return next;
                })
              }
              onReply={(mode) => startReply(mode, m)}
              onPreview={(att) => setPreview({ mail: m, att })}
              onFile={(att, e) => fileTo(s, m, att, st.projectId, (entries) => menu.openAt(e, entries, t("mail.inStorage")))}
              onSaveAs={(atts) => setSaveAs({ mail: m, atts })}
            />
              );
            })}
        </div>

        {composer && !st.trashed && !docked ? (
          <Composer
            key={composer.id ?? `${composer.inReplyTo}-${composer.subject}-${props.replyRequest?.nonce ?? 0}`}
            s={s}
            inline
            initial={composer}
            contextProjectId={props.contextProjectId}
            onClose={() => {
              setReply(null);
              setDraftHidden(true);
            }}
          />
        ) : (
          !composer && !st.trashed && !mobile && (
            <button type="button" className="ml-quick-reply" onClick={() => (draft ? setDraftHidden(false) : startReply("reply"))}>
              {draft ? <Pencil size={15} /> : <CornerUpLeft size={15} />}
              {draft ? t("mail.continueEditingDraft") : t("mail.reply")}
            </button>
          )
        )}
      </div>
      {composer && !st.trashed && docked && (
        // Antwort unten angedockt (#186): deutlich höher, an der Oberkante ziehbar, Höhe je Gerät gemerkt; der Verlauf
        // darüber bleibt sichtbar und scrollbar
        <ReplyDock height={replyHeight} onHeight={setReplyHeight}>
          <Composer
            key={composer.id ?? `${composer.inReplyTo}-${composer.subject}-${props.replyRequest?.nonce ?? 0}`}
            s={s}
            inline
            initial={composer}
            contextProjectId={props.contextProjectId}
            onClose={() => {
              setReply(null);
              setDraftHidden(true);
            }}
          />
        </ReplyDock>
      )}
      {mobile && !st.trashed && thread.length > 0 && (
        // Handy (Etappe 2): Leiste im Daumenbereich wie Outlook/Apple Mail – Erledigt, Kennzeichnen, Projekt, Antworten ▾
        <div className="ml-mbar" role="toolbar" aria-label={t("common.moreActions")}>
          {st.hasIncoming && (
            <button type="button" className={`ml-mbar-btn${st.done ? " is-on" : ""}`} aria-pressed={st.done} onClick={() => toggleDone(s, conv)}>
              <span className={`app-check is-round${st.done ? " is-on" : ""}`}>{st.done && <Check size={12} strokeWidth={3} />}</span>
              <span>{t("common.done2")}</span>
            </button>
          )}
          <button type="button" className={`ml-mbar-btn${st.flagged ? " is-on" : ""}`} onClick={(e) => menu.openBelow(e.currentTarget, flagEntries(s, conv), t("mail.flag"))}>
            <Flag size={22} fill={st.flagged ? "currentColor" : "none"} />
            <span>{t("mobil.flagShort")}</span>
          </button>
          {!st.sharedOnly && props.onAssign && (
            <button type="button" className="ml-mbar-btn" onClick={props.onAssign}>
              <FolderKanban size={22} />
              <span>{t("mobil.project")}</span>
            </button>
          )}
          <span className="ml-mbar-reply">
            <button type="button" className="ml-mbar-main" onClick={() => (draft ? setDraftHidden(false) : startReply("reply"))}>
              {draft ? <Pencil size={18} /> : <CornerUpLeft size={18} />}
              {draft ? t("common.draft") : t("common.reply")}
            </button>
            <button
              type="button"
              className="ml-mbar-more"
              aria-label={t("mobil.replyMore")}
              onClick={(e) =>
                menu.openBelow(
                  e.currentTarget,
                  [
                    { label: t("mail.replyAll"), icon: <ReplyAll size={16} />, onSelect: () => startReply("replyAll") },
                    { label: t("common.forward"), icon: <CornerUpRight size={16} />, onSelect: () => startReply("forward") },
                    props.onForwardAttachment ? { label: t("common.forwardAsAttachment"), icon: <Paperclip size={16} />, onSelect: props.onForwardAttachment } : null,
                  ],
                  t("mobil.replyMore"),
                )
              }
            >
              <ChevronDown size={18} />
            </button>
          </span>
        </div>
      )}
      {preview && (
        <PreviewDialog
          att={preview.att}
          onClose={() => setPreview(null)}
          actions={
            <Btn icon={<FolderOpen size={15} />} onClick={(e) => fileTo(s, preview.mail, preview.att, st.projectId, (entries) => menu.openBelow(e.currentTarget, entries, t("mail.inStorage")))}>
              {filedAttachment(s, preview.mail, preview.att) ? t("mail.showInStorage") : t("mail.inStorage")}
            </Btn>
          }
        />
      )}
      {saveAs && (
        <MoveDialog
          s={s}
          roots={saveRoots}
          count={saveAs.atts.length}
          initial={saveRoots[0] ? { rootId: saveRoots[0].id, parentId: null } : null}
          exclude={new Set()}
          title={saveAs.atts.length === 1 ? t("common.saveTo", { name: saveAs.atts[0]!.name }) : t("mail.saveAttachmentsTo", { count: saveAs.atts.length })}
          saveLabel={t("common.save")}
          onPick={(target) => saveTo(target)}
          onNewFolder={(target) => {
            let id = "";
            mutate(t("common.newFolder"), (d) => {
              id = createFolder(d, target.rootId, target.parentId).id;
            });
            return { rootId: target.rootId, parentId: id };
          }}
          onClose={() => setSaveAs(null)}
        />
      )}
      {menu.element}
    </div>
  );
}

/** Abgelegte Anhänge ohne Inhalt gleich aus Outlook bzw. der geteilten .eml laden (graph/sync `fillAttachmentsNow`) */
const fillFiledNow = () => void import("../../graph/boot").then((m) => m.graphSync()?.fillAttachmentsNow?.()).catch(() => undefined);

/** Anhang in der Projektablage ablegen oder (wenn schon abgelegt) dort zeigen */
/** Aufgeklappt beim Öffnen: wie zuletzt (je Konversation gemerkt), dazu die neueste und ungelesene Nachrichten */
function initiallyOpen(convId: ID, thread: MailMessage[]): Set<ID> {
  const open = new Set<ID>(recall<ID[]>(`mail:expanded:${convId}`) ?? []);
  const last = thread.at(-1);
  if (last) open.add(last.id);
  for (const m of thread) if (!m.read) open.add(m.id);
  return open;
}

function fileTo(s: State, m: MailMessage, att: Attachment, projectId: ID | undefined, chooseProject: (entries: MenuEntry[]) => void) {
  const existing = filedAttachment(s, m, att);
  const root = existing && s.fileRoots.find((r) => r.id === existing.rootId);
  if (existing && root?.projectId) return navigate({ projectId: root.projectId, tab: "files", item: existing.id });
  const run = (pid: ID) => {
    let fileId: ID | null = null;
    mutate(t("common.attachmentFiled"), (d) => {
      fileId = fileAttachment(d, m.id, att.id, pid);
    });
    // Inhalt gleich laden (sonst erst am Ende des nächsten Abgleichs: bis dahin lag die Datei nicht im Ordner)
    fillFiledNow();
    const p = s.projects.find((x) => x.id === pid);
    if (fileId) toast(`${att.name} → ${p?.name}`, { label: t("common.show2"), run: () => navigate({ projectId: pid, tab: "files", item: fileId }) });
  };
  if (projectId) return run(projectId);
  chooseProject(
    s.projects
      .filter((p) => !p.archived)
      .sort((a, b) => a.number.localeCompare(b.number))
      .map((p) => ({ label: `${projectTitle(p, s)}`, icon: <ProjectIcon project={p} />, onSelect: () => run(p.id) })),
  );
}

function Message(props: {
  s: State;
  m: MailMessage;
  /** Karten-Kontext der Gliederung (Zerleger geladen), sonst null: Anzeige wie bisher */
  k?: KartenKontext | null;
  flash?: boolean;
  open: boolean;
  multiBox: boolean;
  onToggle: () => void;
  onReply: (mode: ReplyMode) => void;
  onPreview: (att: Attachment) => void;
  onFile: (att: Attachment, e: React.MouseEvent) => void;
  onSaveAs: (atts: Attachment[]) => void;
}) {
  const { s, m } = props;
  const [details, setDetails] = useState(false);
  // Auf/zu des Zitats: die Wahl des Nutzers gilt in jeder Darstellung (Text aus dem Abgleich, ungegliedert, gegliedert
  // nach dem Nachladen des Zerlegers; #316), bis dahin die Vorgabe der Darstellung
  const [zitatWahl, setZitatWahl] = useState<boolean | null>(null);
  const quoted = zitatWahl ?? isForward(props.m);
  const zitatOffen = useMemo(() => ({ wahl: zitatWahl, setze: setZitatWahl }), [zitatWahl]);
  const menu = useTouchMenu();
  const { own: main, quoted: rest } = splitQuotedText(m.body);
  const zm = useGliederung();
  const gl: Gliederung | null = useMemo(() => (zm && props.k ? zm.gliederung(props.k, m) : null), [zm, props.k, m]);
  // Text aus dem Abgleich gegliedert (bis das HTML da ist bzw. ohne Microsoft 365)
  const textTeil = useMemo(() => (props.open && gl ? gl.ausAbgleich() : null), [props.open, gl]);
  // Dunkelmodus: „Original hell anzeigen“ im Kopf der Nachricht (wie Outlook), nur bei HTML (Klartext hat App-Farben)
  const dunkel = useDunkel();
  const [light, toggleLight] = useOriginalHell(m.id);
  const { view: htmlView } = useMailView(m, false);
  const hasHtml = htmlView?.contentType === "html" || m.html !== undefined;
  // Weitergeleitet (WG:/FW:): das Weitergeleitete ist der Inhalt – offen, mit Absender; sonst Verlauf eingeklappt („…“)
  const forward = isForward(m);
  const fwdFrom = forward && rest ? quotedFrom(rest) : null;
  const box = s.mailboxes.find((b) => b.id === m.mailboxId);
  // im Text eingebettete Anhänge (Signatur-Logos) zeigt Outlook nicht als Anhang – hier auch nicht (Mail #13)
  const atts = shownAttachments(m);
  const attSel = useSelection();
  // Zählregel Schritt 4–5: Weiterleitung mit neuem Auftrag = eigener offener Punkt (Wahl schlägt Ableitung)
  const ownItem = m.direction === "in" && isOwnItem(s, m);
  const list = (label: string, items: { name: string; email: string }[]) =>
    items.length ? (
      <span>
        <span className="app-muted">{label} </span>
        {items.map((a) => (details ? `${addressName(a)} <${a.email}>` : addressName(a))).join(details ? ", " : "; ")}
      </span>
    ) : null;

  if (!props.open)
    return (
      <button type="button" className={`ml-msg is-collapsed${props.flash ? " is-flash" : ""}`} data-ml-key={m.id} aria-expanded={false} onClick={props.onToggle} data-tip={`${fmtDate(m.date, { weekday: true, year: true })} ${fmtTime(m.date)}`}>
        <Avatar person={{ name: addressName(m.from) }} size={28} title={false} />
        <span className="ml-msg-from app-ellipsis">{addressName(m.from)}</span>
        {forward && <CornerUpRight size={13} className="ml-msg-kind" aria-label={t("mail.forwardedTag")} />}
        {/* erste Zeile des eigenen Texts, nicht der zitierte Verlauf */}
        <span className="ml-msg-snippet app-ellipsis app-muted">{(main.trim() || rest).replace(/\s+/g, " ").slice(0, 140)}</span>
        {atts.length > 0 && <span className="app-muted app-num">📎 {atts.length}</span>}
        <span className="app-muted app-num ml-msg-time">{fmtRelative(m.date)}</span>
      </button>
    );

  return (
    <article className={`ml-msg${props.flash ? " is-flash" : ""}`} data-ml-key={m.id} onContextMenu={(e) => menu.openAt(e, messageMenu())}>
      <header className="ml-msg-head">
        <Avatar person={{ name: addressName(m.from) }} size={32} title={false} />
        <div className="ml-msg-who" onClick={() => !window.getSelection()?.toString() && props.onToggle()}>
          {/* Kopfzeile klappt die Nachricht zu – per Maus (ganzer Kopf, nicht nach dem Markieren) und per Tastatur (Enter/Leertaste auf dem Absender) */}
          <div className="ml-msg-line" role="button" tabIndex={0} aria-expanded onKeyDown={onActivate(props.onToggle)}>
            <AddressName tag="strong" className="app-ellipsis" a={m.from}>
              {addressName(m.from)}
            </AddressName>
            {details && <span className="app-muted app-ellipsis">{m.from.email}</span>}
            {m.direction === "in" && !m.read && <span className="ml-unread-dot" aria-label={t("mail.unread")} data-tip={t("mail.unread")} />}
            {forward && !ownItem && (
              <span className="app-tag is-quiet ml-msg-fwd">
                <CornerUpRight size={12} aria-hidden />
                {t("mail.forwardedTag")}
              </span>
            )}
          </div>
          {ownItem && (
            <span className="app-tag is-quiet ml-own-item" data-tip={m.item === "own" ? t("mailview.ownItemChosenTip") : t("mailview.ownItemAutoTip", { name: addressName(m.from) })}>
              {/^\s*(WG|FW|FWD)\s*:/i.test(m.subject) ? t("mailview.ownItemForwarded", { name: addressName(m.from) }) : t("mailview.ownItem")}
            </span>
          )}
          <button type="button" className="ml-msg-to app-ellipsis" aria-expanded={details} onClick={(e) => (e.stopPropagation(), setDetails((d) => !d))} data-tip={details ? undefined : t("mail.showRecipients")}>
            {list(`${t("common.to2")}:`, m.to)} {list("Cc:", m.cc)} {list("Bcc:", m.bcc ?? [])}
          </button>
          {details && (
            <div className="ml-msg-to app-muted">
              {fmtDate(m.date, { weekday: true, year: true })} {fmtTime(m.date)}
              {props.multiBox && box ? ` · ${box.address}` : ""}
            </div>
          )}
        </div>
        <span className="app-muted app-num ml-msg-time" data-tip={`${fmtDate(m.date, { weekday: true, year: true })} ${fmtTime(m.date)}`}>
          {fmtRelative(m.date)}
        </span>
        <span className="ml-msg-actions">
          {m.direction === "in" && <Checkbox round checked={m.done} label={m.done ? t("mail.messageReopened") : t("mail.messageDone")} onChange={(v) => mutate(v ? t("mail.markedAsDone") : t("mail.markedAsOpen"), (d) => setMailDone(d, m.id, v))} />}
          {dunkel && hasHtml && <IconBtn small label={t("verlauf.originalLight")} icon={<Sun size={14} />} on={light} onClick={toggleLight} />}
          <IconBtn small label={t("common.reply")} icon={<CornerUpLeft size={14} />} onClick={() => props.onReply("reply")} />
          <IconBtn small label={t("common.moreActions")} icon={<MoreHorizontal size={14} />} onClick={(e) => menu.openBelow(e.currentTarget, messageMenu())} />
        </span>
      </header>
      <MailOrtZeile s={s} m={m} />
      <div className="ml-msg-body">
        {/* Echte Mails: HTML wie in Outlook beim Öffnen nachgeladen; bis dahin bzw. ohne M365 der Text aus dem Abgleich */}
        <ZitatOffen.Provider value={zitatOffen}>
        <MailBody
          s={s}
          m={m}
          quote={forward ? "forward" : "reply"}
          gliederung={gl}
          lightButton={false}
          fallback={
            textTeil ?? <>
              {main.split(/\n{2,}/).map((p, i) => (
                <p key={i}>
                  <LocLinks text={p} />
                </p>
              ))}
              {rest && (
                <QuoteToggle open={quoted} onToggle={() => setZitatWahl(!quoted)} forwardFrom={forward ? fwdFrom?.name ?? "" : null}>
                  <pre className="ml-quoted">
                    <LocLinks text={rest} />
                  </pre>
                </QuoteToggle>
              )}
            </>
          }
        />
        </ZitatOffen.Provider>
      </div>
      {atts.length > 0 && (
        <div className="ml-atts">
          {atts.map((a) => {
            const filed = filedAttachment(s, m, a);
            const group = attSel.sel.ids.length > 1 && attSel.sel.ids.includes(a.id) ? atts.filter((x) => attSel.sel.ids.includes(x.id)) : null;
            const items = (group ?? [a]).map((x) => ({ kind: "attachment" as const, id: x.id, mailId: m.id, title: x.name }));
            return (
              <AttachmentChip
                key={a.id}
                att={a}
                selected={attSel.sel.ids.includes(a.id)}
                onPick={(e) => {
                  const mods = modsOf(e);
                  if (!hasMods(mods)) {
                    attSel.set({ ids: [], anchor: a.id, cursor: a.id });
                    return false;
                  }
                  attSel.set((cur) => clickSelect(cur, a.id, atts.map((x) => x.id), mods));
                  return true;
                }}
                onOpen={() => props.onPreview(a)}
                onPointerDown={(e) => startDrag(e, () => ({ kind: "attachment", items }), { allowInteractive: true })}
                onMenu={(e) =>
                  group ? menu.openAt(e, [
                    { label: t("common.download"), icon: <Download size={16} />, onSelect: () => group.forEach((x) => void downloadAttachment(x)) },
                    { label: t("auswahl.saveAll", { count: group.length }), icon: <FolderDown size={16} />, opens: true, onSelect: () => props.onSaveAs(group) },
                    "divider",
                    targetsNow()?.sendToMenu({ kind: "attachment", items }),
                  ]) : menu.openAt(e, [
                    { label: t("common.preview"), icon: <Eye size={16} />, onSelect: () => props.onPreview(a) },
                    // .ics/.vcf: die Vorschau zeigt Termin bzw. Kontakt mit „übernehmen“
                    isIcsName(a.name, a.mime) && { label: t("mailview.addToCalendar"), icon: <CalendarPlus size={16} />, onSelect: () => props.onPreview(a) },
                    isVcfName(a.name, a.mime) && { label: t("mailview.saveContact"), icon: <UserPlus size={16} />, onSelect: () => props.onPreview(a) },
                    { label: t("common.download"), icon: <Download size={16} />, onSelect: () => void downloadAttachment(a) },
                    { label: filed ? t("mail.showInStorage") : t("mail.inStorage"), icon: <FolderOpen size={16} />, onSelect: () => props.onFile(a, e) },
                    { label: t("common.saveAs"), icon: <FolderDown size={16} />, opens: true, onSelect: () => props.onSaveAs([a]) },
                    atts.length > 1 && { label: t("mail.saveAllAttachments"), icon: <FolderDown size={16} />, opens: true, onSelect: () => props.onSaveAs(atts) },
                    "divider",
                    targetsNow()?.sendToMenu({ kind: "attachment", items: [{ kind: "attachment", id: a.id, mailId: m.id, title: a.name }] }),
                  ])
                }
                extra={
                  <span className="ml-att-actions">
                    <IconBtn small label={t("common.download")} icon={<Download size={13} />} onClick={() => void downloadAttachment(a)} />
                    <IconBtn small label={filed ? t("mail.showInStorage") : t("mail.inStorage")} icon={<FolderOpen size={13} />} on={!!filed} onClick={(e) => props.onFile(a, e)} />
                  </span>
                }
              />
            );
          })}
        </div>
      )}
      {menu.element}
    </article>
  );

  function setItem(item: "own" | "merged") {
    const text = item === "own" ? t("mailview.nowOwnItem") : t("mailview.nowMerged");
    mutate(text, (d) => {
      const x = d.mails.find((y) => y.id === m.id);
      if (x) x.item = item;
    });
    toast(text);
  }

  function messageMenu(): MenuEntry[] {
    return [
      { label: t("common.reply"), icon: <CornerUpLeft size={16} />, onSelect: () => props.onReply("reply") },
      { label: t("mail.replyAll"), icon: <ReplyAll size={16} />, onSelect: () => props.onReply("replyAll") },
      { label: t("common.forward"), icon: <CornerUpRight size={16} />, onSelect: () => props.onReply("forward") },
      "divider",
      m.direction === "in" && { label: m.read ? t("common.markAsUnread") : t("common.markAsRead"), onSelect: () => mutate(t("mail.readStatusChanged"), (d) => { d.mails.find((x) => x.id === m.id)!.read = !m.read; }) },
      m.direction === "in" && { label: m.done ? t("mail.markAsOpen") : t("common.markAsDone"), onSelect: () => mutate(t("mail.doneStatusChanged"), (d) => setMailDone(d, m.id, !m.done)) },
      m.direction === "in" && !m.shared && (ownItem ? { label: t("mailview.mergeIntoConversation"), icon: <Merge size={16} />, onSelect: () => setItem("merged") } : { label: t("mailview.treatAsOwnItem"), icon: <Split size={16} />, onSelect: () => setItem("own") }),
      atts.length > 0 && { label: atts.length > 1 ? t("mail.saveAllAttachments") : t("mail.saveAttachmentTo"), icon: <FolderDown size={16} />, opens: true, onSelect: () => props.onSaveAs(atts) },
      { label: t("common.collapse2"), onSelect: props.onToggle },
      "divider",
      openInEntry("outlook", outlookMail(m)),
    ];
  }
}

/** Weitergeleitete Nachricht (Betreff beginnt mit WG:/FW:, nicht „AW: WG:“) */
const isForward = (m: Pick<MailMessage, "subject">) => /^\s*(WG|FW|FWD)\s*:/i.test(m.subject);

/** Antwort unten im Lesebereich: Höhe an der Oberkante ziehen (Maus/Touch/Pfeiltasten), Verlauf behält Platz */
function ReplyDock(props: { height: number; onHeight: (h: number) => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<number | null>(null);
  const clamp = (h: number) => {
    const reader = box.current?.parentElement?.getBoundingClientRect().height ?? window.innerHeight;
    // mindestens Kopf + ein paar Zeilen; oben bleibt Platz für den Verlauf
    return Math.round(Math.max(220, Math.min(h, reader - 160)));
  };
  const height = live ?? clamp(props.height);
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = height;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    let last = h0;
    const move = (ev: PointerEvent) => setLive((last = clamp(h0 + (y0 - ev.clientY))));
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setLive(null);
      props.onHeight(last);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };
  return (
    <div ref={box} className="ml-reply-dock" style={{ height }} data-testid="reply-dock">
      <div
        className="ml-reply-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("mail.replyResize")}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={start}
        onDoubleClick={() => props.onHeight(420)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          props.onHeight(clamp(height + (e.key === "ArrowUp" ? 40 : -40)));
        }}
      />
      {props.children}
    </div>
  );
}

/**
 * Wo die Mail in Outlook liegt (Postfach › Ordner) mit „In Outlook öffnen“; im Projektordner eines gemeinsamen
 * Postfachs zusätzlich „Zurück in den Posteingang“, nicht verschobene Mail mit Grund und Ausweg (domain/mail-ort.ts)
 */
function MailOrtZeile({ s, m }: { s: State; m: MailMessage }) {
  const ort = mailOrt(s, m);
  if (!ort) return null;
  const path = [ort.postfach, ...ort.pfad].join(" › ");
  return (
    <div className="ml-msg-ort" data-testid="mail-ort">
      {m.moveBlocked ? (
        <span className="ml-msg-ort-text is-warn">{t("mailort.blocked", { folder: m.moveBlocked.folder, text: m.moveBlocked.text })}</span>
      ) : (
        <span className="ml-msg-ort-text app-ellipsis" data-tip={ort.versteckt ? t("mailort.hiddenTip") : ort.unterwegs ? t("mailort.pending") : undefined}>
          {t("mailort.inOutlook", { path })}
        </span>
      )}
      {m.graph?.webUrl && <Btn variant="ghost" onClick={() => openAppLink(outlookMail(m))}>{t("common.openInOutlook")}</Btn>}
      {m.moveBlocked && (
        <>
          <Btn variant="ghost" onClick={() => mutate(t("mailort.retried"), (d) => void retryProjectMove(d, m.id))}>{t("mailort.retry")}</Btn>
          <Btn variant="ghost" onClick={() => mutate(t("mailort.keep"), (d) => keepInInbox(d, m.id))}>{t("mailort.keep")}</Btn>
        </>
      )}
      {ort.versteckt && !m.moveBlocked && (
        <Btn variant="ghost" onClick={() => mutate(t("mailort.movedBack"), (d) => void backToInbox(d, m.id))}>{t("mailort.backToInbox")}</Btn>
      )}
    </div>
  );
}
