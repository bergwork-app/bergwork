// Antwortfeld des Verlaufs (KONZEPT 6): sieht aus wie im Chat, hat aber alles einer Mail – Art (Antworten/Allen
// antworten/Weiterleiten), sichtbare Empfänger „an“ mit Cc/Bcc, „auf: …“ (Grundlage), Betreff auf Wunsch, Editor mit
// Bildern aus Spur N (RichEditor) und die ausgebaute Formatleiste. Gespeichert und gesendet wird über die vorhandenen
// Wege: stilles Entwurf-Speichern nach der Tipp-Pause (draftJournal, M7) und `sendMail` beim Senden – vorher geht nichts
// nach außen (Lehre aus #166). Zitat beim Senden wie Outlook (Versandweg aus Spur N, `quoted` + `inReplyTo`).

import { useEffect, useMemo, useRef, useState } from "react";
import { nachladen } from "../../../ui/nachladen";

const SignatureDialog = nachladen("signatur", () => import("../SignatureDialog").then((m) => ({ default: m.SignatureDialog })));
import type { Address, Attachment, ID, MailMessage, State } from "../../../domain/types";
import { discardDraft, externalRecipients, quote, sendMail, validateDraft, type DraftInput } from "../../../domain/mail-actions";
import { cidsOf, htmlToText, newContentId, textToHtml } from "../../../domain/mail-compose";
import { cidKey } from "../../../domain/mail-html";
import { signatureImagesOf, signatureImageData } from "../../../domain/signature";
import { appendSignature, editorSignature, findSignatureBlock, hasSignature, replaceSignatureBlock, signatureUntouched, signedDraft, withoutBlankSignature, withoutSignature } from "../../../domain/signature-draft";
import { plainMailHere } from "../sendMode";
import { getBlob, putBlob } from "../../../domain/blobs";
import { uid } from "../../../domain/id";
import { mentionsAttachment } from "../../../domain/attachment-hint";
import { rememberRecipients } from "../../../domain/recipients";
import { personalMailboxId, projectTitle } from "../../../domain/selectors";
import { fmtRelative } from "../../../domain/dates";
import { getMode, getState, mutate, undo, undoThis } from "../../../store/store";
import { confirmAction, toast } from "../../../store/ui";
import { useDeviceValue, recall, remember } from "../../../ui/remember";
import { useDropZone } from "../../../ui/dnd";
import { useMenu, type MenuEntry } from "../../../ui/menu";
import { IconBtn, ProjectIcon } from "../../../ui/primitives";
import { AppWindow, ChevronDown, CornerUpLeft, CornerUpRight, FolderOpen, Paperclip, PenLine, ReplyAll, Send, SquarePen, Trash2, Upload, X, History, Type, MoreHorizontal } from "../../../ui/icons";
import { RichEditor, type RichEditorHandle } from "../RichEditor";
import { needsReplyTo, replyTarget } from "../mailContent";
import { useRecipientFields, RecipientField } from "../fields";
import { AttachmentChip } from "../attachment-chip";
// Anhänge, Signatur-Dialog, Ablageziele nachgeladen (#264: das Antwortfeld steht in der Mail-Startansicht)
import { PreviewDialog, ProjectFilePicker, fileToAttachment, nodesToAttachments, pickUpload } from "../attachments-lazy";
import { MailBody } from "../MailBody";
import { base64Blob } from "../signatureImages";
import { cancelSend, scheduleReply } from "../outbox";
import { AUTOSAVE_MS, journalDrop, journalDropSaved, kenntEntwurf, mitKenntnis, newJournalKey, onFlushDrafts, saveDraftNow } from "../draftJournal";
import { currentCtx, registerComposer } from "../draftSession";
import { targetsNow } from "../../dnd/lazyTargets";
import { TextTeil } from "./Inhalt";
import { Formatleiste } from "./Formatleiste";
import { antwortEntwurf, nameOf, titel, vonMir, type Art } from "./logic";
import { t } from "../../../i18n";
import { kbd } from "../../../i18n/keys";
import "../../../i18n/verlauf";
import "../../../i18n/ansichten";
import { toastSending } from "../send-toast";

export type FeldArt = Art | "new";
export interface AntwortAnfrage {
  art: FeldArt;
  base?: ID;
  nonce: number;
}

export interface AntwortfeldProps {
  s: State;
  own: ReadonlySet<string>;
  boxes: ID[];
  /** Thread (Antwort) bzw. null (neue Mail an eine Person) */
  convId: ID | null;
  thread: MailMessage[];
  contextProjectId: ID | null;
  mobile: boolean;
  anfrage: AntwortAnfrage | null;
  /** offener Entwurf zum Thread */
  draft?: MailMessage;
  /** Personen-Ansicht: neue Mail an diese Person */
  neuAn?: Address[];
  /** Postfach für neue Mails (persönlich bzw. Firmenpostfach) */
  homeBox: ID;
  onSent: (mailId: ID) => void;
  /** im klassischen Schreibfenster weiter (gespeicherter Entwurf) */
  onBig: (input: DraftInput) => void;
}

const ART_ICON: Record<FeldArt, JSX.Element> = {
  reply: <CornerUpLeft size={15} />,
  replyAll: <ReplyAll size={15} />,
  forward: <CornerUpRight size={15} />,
  new: <SquarePen size={15} />,
};
const artLabel = (a: FeldArt) => (a === "reply" ? t("common.reply") : a === "replyAll" ? t("mail.replyAll") : a === "forward" ? t("common.forward") : t("verlauf.newMail"));

const mitWeiteren = (list: Address[], extra: Address[]) => [...list, ...extra.filter((a) => !list.some((x) => x.email.toLowerCase() === a.email.toLowerCase()))];

/** Neues Feld: Signatur des Absenders steht im Editor (#287, domain/signature-draft.ts `signedDraft`) */
const signed = (input: DraftInput) => signedDraft(getState(), input, plainMailHere());

export function Antwortfeld(props: AntwortfeldProps) {
  const { s, own } = props;
  const newest = props.thread.at(-1);
  const artMemo = props.convId ? `verlauf:art:${props.convId}` : null;

  /** Ausgangslage: Entwurf zum Thread, sonst Antwort auf die neueste Karte (bzw. neue Mail an die Person) */
  const start = (): { input: DraftInput; html: string; art: FeldArt; base: ID | null } => {
    const d = props.draft;
    if (d) {
      // gespeicherter Entwurf: so wie gespeichert, samt Signatur – nichts anhängen
      const html = d.html ?? textToHtml(d.body);
      const art: FeldArt = !d.inReplyTo ? "new" : /^\s*(WG|FW|FWD)\s*:/i.test(d.subject) ? "forward" : "reply";
      return {
        input: { id: d.id, mailboxId: d.mailboxId, to: d.to, cc: d.cc, bcc: d.bcc ?? [], subject: d.subject, body: d.body, quoted: d.quoted, attachments: d.attachments, conversationId: d.conversationId, inReplyTo: d.inReplyTo },
        html: html.trim() === "<p><br></p>" ? "" : html,
        art,
        base: d.inReplyTo ?? null,
      };
    }
    if (!newest || props.neuAn) return { ...signed(neu()), art: "new", base: null };
    const art = (artMemo && recall<FeldArt>(artMemo)) || "reply";
    return { ...signed(build(art === "new" ? "reply" : art, newest)), art: art === "new" ? "reply" : art, base: null };
  };
  const neu = (): DraftInput => ({ mailboxId: props.homeBox, to: props.neuAn ?? [], cc: [], bcc: [], subject: "", body: "", attachments: [], projectId: props.contextProjectId });
  const build = (art: Art, base: MailMessage): DraftInput => {
    const draft = antwortEntwurf(getState(), base, art, props.boxes, own);
    return needsReplyTo(base, art) ? { ...draft, to: [], cc: [] } : draft;
  };

  const [init] = useState(start);
  const [input, setInput] = useState<DraftInput>(init.input);
  const [lookup, setLookup] = useState(!props.draft && newest && needsReplyTo(newest, init.art) ? newest : undefined);
  const [html, setHtml] = useState(init.html);
  const [art, setArt] = useState<FeldArt>(init.art);
  const [baseId, setBaseId] = useState<ID | null>(init.base);
  const [editorKey, setEditorKey] = useState(0);
  const [showCc, setShowCc] = useState(init.input.cc.length > 0 || init.input.bcc.length > 0);
  const [subjectOpen, setSubjectOpen] = useState(init.art === "new");
  const [showQuote, setShowQuote] = useState(false);
  const [picker, setPicker] = useState<ID | null>(null);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [sigEdit, setSigEdit] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dragged, setDragged] = useDeviceValue<number | null>("verlauf:replyHeight", null);
  const [liveH, setLiveH] = useState<number | null>(null);
  const rich = useRef<RichEditorHandle>(null);
  const firstClick = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const editorEl = () => wrap.current?.querySelector<HTMLElement>(".ml-rich") ?? null;
  const menu = useMenu();
  const jkey = useRef(newJournalKey());
  useState(() => kenntEntwurf(jkey.current, init.input));
  const rev = useRef(0);
  const savedRev = useRef(0);
  const closed = useRef(false);
  const imageUrls = useRef(new Map<string, string>());
  useEffect(() => () => imageUrls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const base = (baseId ? props.thread.find((m) => m.id === baseId) : undefined) ?? (art === "new" ? undefined : newest);
  const parent = input.quoted && input.inReplyTo ? s.mails.find((m) => m.id === input.inReplyTo) : undefined;
  const quoteText = useMemo(() => (parent ? quote(parent) : ""), [parent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bis die Adressen sichtbar sind, nicht senden
  useEffect(() => {
    if (!lookup || art === "new") return;
    let active = true;
    void replyTarget(lookup).then((target) => {
      if (!active) return;
      const { to, cc } = antwortEntwurf(getState(), target, art, props.boxes, own);
      // Inzwischen Hineingezogenes bleibt
      setInput((d) => ({ ...d, to: mitWeiteren(to, d.to), cc: mitWeiteren(cc, d.cc) }));
      setShowCc(cc.length > 0);
      setLookup(undefined);
      // Schon Gespeichertes hat noch den Absender
      if (rev.current) touched();
    });
    return () => { active = false; };
  }, [lookup, art]); // eslint-disable-line react-hooks/exhaustive-deps

  // Signaturbilder auf diesem Gerät speichern (sie kommen aus einstellungen.json): Vorschau und Versand lesen sie dort
  useEffect(() => {
    for (const img of signatureImagesOf(getState(), input.attachments)) void getBlob(img.key).then((have) => (have ? undefined : putBlob(base64Blob(img.data, img.mime), img.key)));
  }, [input.attachments.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Signatur im Editor ersetzen bzw. einsetzen (leer = entfernen); Bilder der alten weg, die der neuen dazu */
  const putSignature = (block: { html: string; attachments: Attachment[] }) => {
    const swapped = replaceSignatureBlock(html, block.html);
    const next = swapped ? swapped.html : appendSignature(html, block.html);
    const gone = swapped?.removedCids ?? new Set<string>();
    setInput((d) => ({ ...d, attachments: [...d.attachments.filter((a) => !a.inline || !a.contentId || !gone.has(cidKey(a.contentId))), ...block.attachments] }));
    setHtml(next);
    setEditorKey((k) => k + 1);
  };
  const sigFor = (box: ID) => editorSignature(getState(), box, plainMailHere(), input.attachments.filter((a) => a.inline).length);

  // Anderer Absender (eigenes Postfach ↔ Firmenpostfach): dessen Signatur, solange die im Editor unverändert ist
  const sigBox = useRef(input.mailboxId);
  useEffect(() => {
    const was = sigBox.current;
    sigBox.current = input.mailboxId;
    if (was === input.mailboxId || !signatureUntouched(html, editorSignature(getState(), was, plainMailHere()).html)) return;
    const next = sigFor(input.mailboxId);
    // mit → mit, mit → ohne, ohne → mit; ohne → ohne lässt den Editor in Ruhe
    if (next.html || findSignatureBlock(html)) putSignature(next);
  }, [input.mailboxId]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Entwurf, wie er gespeichert bzw. gesendet wird: genau der Editor – die Signatur steht schon darin (#287), beim
   * Senden kommt keine dazu
   */
  // außenwirkung: der gesendete Text ist der Editor samt Signatur, so wie angezeigt; gelöscht = ohne Signatur
  const composed = (): DraftInput => {
    const src = withoutBlankSignature(html);
    const full = htmlToText(src).trim() || /<img\b/i.test(src) ? src : "";
    const refs = cidsOf(full);
    const atts = input.attachments.filter((a) => !a.inline || (a.contentId && refs.has(cidKey(a.contentId))));
    // Wer vor der Antwortadresse weggeht, behält den Absender im Entwurf statt eines leeren Felds
    const vorerst = lookup && art !== "new" ? antwortEntwurf(getState(), lookup, art, props.boxes, own) : null;
    const an = vorerst ? { to: mitWeiteren(vorerst.to, input.to), cc: mitWeiteren(vorerst.cc, input.cc) } : {};
    return { ...input, ...an, html: full, body: `${htmlToText(full)}${input.quoted ? quoteText : ""}`, attachments: dedupeAtts(atts) };
  };
  const latest = useRef(composed);
  latest.current = composed;

  const touched = () => {
    rev.current += 1;
    setDirty(true);
  };
  const eigen = () => withoutSignature(html);
  /** Signatur im Editor bearbeitet (gelöscht zählt nicht – dann ist nichts zu speichern) */
  const sigEdited = () => hasSignature(html) && !signatureUntouched(html, editorSignature(getState(), input.mailboxId, plainMailHere()).html);
  const hasContent = () => !!(htmlToText(eigen()).trim() || /<img\b/i.test(eigen()) || sigEdited() || input.attachments.some((a) => !a.inline) || (art === "new" && (input.to.length || input.subject.trim())));

  /** Still speichern (nur Entwurf, M7); nie vor einer Eingabe, nie leer */
  const saveNow = (force = false): ID | undefined => {
    if (closed.current) return input.id;
    if (!force && savedRev.current === rev.current) return input.id;
    if (!hasContent() && !input.id) return undefined;
    const d = latest.current();
    const id = saveDraftNow(jkey.current, d);
    savedRev.current = rev.current;
    setInput((x) => (x.id === id ? x : { ...x, id }));
    setDirty(false);
    return id;
  };
  // Verlassen und Beenden speichern den Stand von jetzt, nicht den beim ersten Zeichnen
  const speichern = useRef(saveNow);
  speichern.current = saveNow;
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => saveNow(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // Andere Reiter ziehen Anhänge/Empfänger/Text in das offene Antwortfeld (wie in den Composer)
  const ctx = useRef(currentCtx());
  useEffect(() => {
    const off = registerComposer({
      ctx: ctx.current,
      addAttachments: (atts) => (setInput((d) => ({ ...d, attachments: [...d.attachments, ...atts] })), touched()),
      addRecipients: (list) => (setInput((d) => ({ ...d, to: [...d.to, ...list.filter((a) => !d.to.some((x) => x.email.toLowerCase() === a.email.toLowerCase()))] })), touched()),
      insertText: (text) => rich.current?.insert(text),
      revert: () => undefined,
    });
    const offFlush = onFlushDrafts(() => void speichern.current());
    return () => {
      off();
      offFlush();
      // Thread gewechselt, Reiter zu: Geschriebenes bleibt als Entwurf
      if (!closed.current && savedRev.current !== rev.current) speichern.current();
      journalDropSaved(jkey.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const dropRef = useDropZone<HTMLDivElement>({ resolve: (_t, p) => targetsNow()?.composerDrop(p) ?? null });

  /** Art bzw. Grundlage wechseln: Empfänger, Betreff und Verlauf neu, geschriebener Text bleibt */
  const switchTo = (next: FeldArt, nextBase: MailMessage | undefined) => {
    if (next === "new" || !nextBase) {
      setInput((d) => ({ ...neu(), id: d.id, attachments: d.attachments.filter((a) => a.inline) }));
      setSubjectOpen(true);
    } else {
      const fresh = build(next, nextBase);
      setInput((d) => ({ ...fresh, id: d.id, attachments: [...d.attachments.filter((a) => a.inline || !(art === "forward")), ...(next === "forward" ? fresh.attachments : [])] }));
      setShowCc(fresh.cc.length > 0 || fresh.bcc.length > 0);
      if (next === "forward") requestAnimationFrame(() => wrap.current?.querySelector<HTMLInputElement>(".vl-reply-to input")?.focus());
      else rich.current?.focusEnd();
    }
    setLookup(nextBase && needsReplyTo(nextBase, next) ? nextBase : undefined);
    setArt(next);
    setBaseId(nextBase && nextBase.id !== newest?.id ? nextBase.id : null);
    if (artMemo && next !== "new") remember(artMemo, next);
    // Art wechseln ist noch keine Eingabe: gespeichert wird erst, wenn etwas geschrieben ist bzw. ein Entwurf besteht
    if (input.id || htmlToText(eigen()).trim()) touched();
  };

  // Anfrage von außen: „Antworten“ an einer Karte, R/A/F, Strg+R
  useEffect(() => {
    const a = props.anfrage;
    if (!a) return;
    const b = (a.base ? props.thread.find((m) => m.id === a.base) : undefined) ?? newest;
    switchTo(a.art, a.art === "new" ? undefined : b);
    requestAnimationFrame(() => (a.art === "forward" ? undefined : rich.current?.focusEnd()));
  }, [props.anfrage?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ Bilder und Anhänge

  const addImages = async (files: File[]) => {
    const n = input.attachments.filter((a) => a.inline).length;
    const out: { cid: string; url: string; name: string }[] = [];
    const atts = await Promise.all(
      files.map(async (file, i) => {
        const key = await putBlob(file);
        const cid = newContentId(file.name, n + i + 1);
        const url = URL.createObjectURL(file);
        imageUrls.current.set(cidKey(cid), url);
        out.push({ cid, url, name: file.name });
        return { id: uid("att"), name: file.name || `image${String(n + i + 1).padStart(3, "0")}.png`, mime: file.type || "image/png", size: file.size, inline: true, contentId: cid, content: { type: "blob" as const, key } };
      }),
    );
    setInput((d) => ({ ...d, attachments: [...d.attachments, ...atts] }));
    touched();
    return out;
  };
  const imageUrl = async (cid: string) => {
    const key = cidKey(cid);
    const known = imageUrls.current.get(key);
    if (known) return known;
    const att = input.attachments.find((a) => a.contentId && cidKey(a.contentId) === key);
    const sig = att?.content?.type === "blob" ? signatureImageData(getState(), att.content.key) : null;
    const blob = att?.content?.type === "blob" ? ((await getBlob(att.content.key)) ?? (sig ? base64Blob(sig.data, sig.mime) : undefined)) : undefined;
    if (!blob) return undefined;
    const url = URL.createObjectURL(blob);
    imageUrls.current.set(key, url);
    return url;
  };
  const pickImages = () => {
    const el = document.createElement("input");
    el.type = "file";
    el.multiple = true;
    el.accept = "image/png,image/jpeg,image/gif,image/webp,image/bmp";
    el.onchange = async () => {
      const files = Array.from(el.files ?? []);
      if (files.length) rich.current?.insertImages(await addImages(files));
    };
    el.click();
  };
  const projectId = input.projectId ?? (input.conversationId ? s.conversations[input.conversationId] : undefined) ?? props.contextProjectId ?? null;
  const project = s.projects.find((p) => p.id === projectId);
  const attachEntries = (): MenuEntry[] => {
    const others = s.projects.filter((p) => !p.archived && p.id !== projectId).sort((a, b) => a.number.localeCompare(b.number));
    return [
      { label: t("common.uploadFromComputer"), icon: <Upload size={16} />, opens: true, onSelect: () => pickUpload((atts) => (setInput((d) => ({ ...d, attachments: [...d.attachments, ...atts] })), touched())) },
      project ? { label: t("common.from2", { name: project.name }), icon: <ProjectIcon project={project} />, opens: true, onSelect: () => setPicker(project.id) } : null,
      { label: project ? t("common.otherProject") : t("common.fromProjectStorage"), icon: <FolderOpen size={16} />, items: others.map((p) => ({ label: `${projectTitle(p, s)}`, icon: <ProjectIcon project={p} />, onSelect: () => setPicker(p.id) })) },
    ];
  };

  // ------------------------------------------------------------ Senden, Verwerfen, großes Fenster

  const attachAsked = useRef(false);
  const recipients = useRecipientFields();
  const send = () => {
    if (lookup) return;
    const entwurf = recipients.commit(composed());
    const errors = validateDraft(entwurf);
    if (errors.length) return toast(errors[0]!);
    const word = !attachAsked.current && !entwurf.attachments.some((a) => !a.inline) ? mentionsAttachment(htmlToText(eigen()), "") : null;
    if (word) {
      attachAsked.current = true;
      return confirmAction(t("mail.attachForgotten"), t("mail.sendAnyway"), () => sendNow(entwurf), { body: t("mail.attachForgottenWord", { word }), cancel: t("mail.addAttachment"), onCancel: () => menu.openBelow(wrap.current?.querySelector<HTMLElement>(".vl-reply-attach") ?? wrap.current!, attachEntries(), t("common.attach")) });
    }
    sendNow(entwurf);
  };
  const sendNow = (entwurf: DraftInput) => {
    const demo = getMode() === "demo";
    let id: ID = "";
    // außenwirkung: Senden nur hier, auf ausdrücklichen Klick bzw. Strg+Enter (vorhandener Versandweg, sendMail)
    mutate(t("mail.emailSent"), (x) => {
      id = sendMail(x, mitKenntnis(jkey.current, entwurf));
    }, { undoable: demo });
    rememberRecipients([...entwurf.to, ...entwurf.cc, ...entwurf.bcc]);
    if (demo && externalRecipients(s, { to: entwurf.to, cc: entwurf.cc } as Parameters<typeof externalRecipients>[1]).length) scheduleReply(id);
    const join = entwurf.to.map((a) => a.name || a.email).join(", ");
    // echt: „Wird gesendet“ verschwindet, wenn das Senden scheitert, und ein Hinweis nennt den Grund (#319)
    if (demo) toast(t("mail.sentTo2", { join }), { label: t("common.undo"), run: () => (demo ? undo() : void cancelSend(id)) });
    else toastSending(id, join, () => void cancelSend(id));
    journalDropSaved(jkey.current);
    reset();
    props.onSent(id);
  };
  /** Feld leeren (nach Senden/Verwerfen): wieder Antwort auf die neueste Karte */
  const reset = () => {
    jkey.current = newJournalKey();
    rev.current = 0;
    savedRev.current = 0;
    const fresh = signed(newest && !props.neuAn ? build("reply", newest) : neu());
    sigBox.current = fresh.input.mailboxId;
    setLookup(newest && !props.neuAn && needsReplyTo(newest, "reply") ? newest : undefined);
    setInput(fresh.input);
    setHtml(fresh.html);
    setArt(newest && !props.neuAn ? "reply" : "new");
    setBaseId(null);
    setShowCc(false);
    setSubjectOpen(!newest || !!props.neuAn);
    setShowQuote(false);
    setDirty(false);
    setEditorKey((k) => k + 1);
    attachAsked.current = false;
  };
  const discard = () => {
    const id = input.id;
    if (id) {
      mutate(t("mail.draftDiscarded"), (x) => discardDraft(x, id));
      toast(t("mail.draftDiscarded"), { label: t("common.undo"), run: undoThis() });
    }
    journalDrop(jkey.current);
    reset();
  };
  const big = () => {
    if (lookup) return;
    const id = saveNow(true) ?? input.id;
    closed.current = true;
    journalDropSaved(jkey.current);
    const d = latest.current();
    props.onBig({ ...d, id });
  };

  const hasSig = hasSignature(html);
  const moreEntries = (): MenuEntry[] => [
    art !== "new" && { label: subjectOpen ? t("common.subject") : t("verlauf.changeSubject"), icon: <Type size={16} />, checked: subjectOpen || undefined, onSelect: () => setSubjectOpen((v) => !v) },
    parent && { label: showQuote ? t("verlauf.hideHistory") : t("verlauf.showHistory"), icon: <History size={16} />, onSelect: () => setShowQuote((v) => !v) },
    { label: t("verlauf.signatureOn"), icon: <PenLine size={16} />, checked: hasSig, onSelect: () => (putSignature(hasSig ? { html: "", attachments: [] } : sigFor(input.mailboxId)), touched()) },
    { label: t("mail.signatureEdit"), icon: <PenLine size={16} />, opens: true, onSelect: () => setSigEdit(true) },
    "divider",
    { label: t("verlauf.bigWindow"), icon: <AppWindow size={16} />, onSelect: big },
    { label: t("common.discard"), icon: <Trash2 size={16} />, danger: true, onSelect: discard },
  ];

  const artEntries = (): MenuEntry[] =>
    (["reply", "replyAll", "forward", ...(props.neuAn ? (["new"] as const) : [])] as FeldArt[])
      .filter((a) => a === "new" || !!(base ?? newest))
      .map((a) => ({ label: artLabel(a), icon: ART_ICON[a], checked: a === art, onSelect: () => switchTo(a, a === "new" ? undefined : (base ?? newest)) }));

  // ------------------------------------------------------------ Höhe (Griff oben, je Gerät gemerkt)

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = editorEl()?.parentElement;
    if (!box) return;
    const y0 = e.clientY;
    const h0 = box.getBoundingClientRect().height;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    const pane = wrap.current?.closest(".vl-thread")?.getBoundingClientRect().height ?? window.innerHeight;
    const clamp = (h: number) => Math.round(Math.max(40, Math.min(h, pane - 220)));
    let last = h0;
    const move = (ev: PointerEvent) => setLiveH((last = clamp(h0 + (y0 - ev.clientY))));
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setLiveH(null);
      setDragged(last);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };
  const height = liveH ?? dragged;

  const grundlage = base && art !== "new" ? (vonMir(base, own) ? t("verlauf.replyToOwn") : t("verlauf.replyTo", { name: `${nameOf(base.from)}, ${fmtRelative(base.date)}` })) : null;
  const notNewest = !!baseId && baseId !== newest?.id;
  const firstTo = input.to[0];

  return (
    <div
      ref={(el) => {
        (wrap as { current: HTMLDivElement | null }).current = el;
        dropRef(el);
      }}
      className={`vl-reply${focused ? " is-focus" : ""}${props.mobile ? " is-m" : ""}`}
      data-composer=""
      data-verlauf-keys=""
      onFocus={() => setFocused(true)}
      // erster Klick in ein unberührtes Feld landet in der Schreibzeile über der Signatur (wie Outlook beim Öffnen) –
      // beim Loslassen, also bevor getippt wird; ein zweiter Klick setzt den Cursor auch in die Signatur
      onMouseDownCapture={(e) => {
        const ed = editorEl();
        firstClick.current = !!ed && ed !== document.activeElement && ed.contains(e.target as Node);
      }}
      onMouseUpCapture={() => {
        const ed = editorEl();
        if (!firstClick.current || !ed || htmlToText(eigen()).trim() || /<img\b/i.test(eigen())) return;
        firstClick.current = false;
        const sel = window.getSelection();
        if (sel?.isCollapsed && sel.anchorNode && ed.querySelector("#Signature")?.contains(sel.anchorNode)) rich.current?.focusEnd();
      }}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setFocused(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          send();
        } else if (e.key === "Escape" && !document.querySelector(".ui-menu") && !(e.target as HTMLElement).closest(".ml-chip-input")) {
          // Feld verlassen, Entwurf bleibt
          e.preventDefault();
          saveNow();
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }}
    >
      {!props.mobile && (
        <div
          className="vl-reply-grip"
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("verlauf.resize")}
          tabIndex={0}
          onPointerDown={startDrag}
          onDoubleClick={() => setDragged(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const cur = editorEl()?.parentElement?.getBoundingClientRect().height ?? 80;
            setDragged(Math.max(40, Math.round(cur + (e.key === "ArrowUp" ? 40 : -40))));
          }}
        />
      )}
      <div className="vl-reply-head">
        <button type="button" className="vl-reply-art" aria-haspopup="menu" onClick={(e) => menu.openBelow(e.currentTarget, artEntries, t("verlauf.view"))}>
          {ART_ICON[art]}
          <span>{artLabel(art)}</span>
          <ChevronDown size={13} aria-hidden />
        </button>
        <div className="vl-reply-to">
          {!lookup && <RecipientField
            fieldRef={recipients.to}
            label={t("verlauf.to")}
            s={s}
            projectId={projectId}
            value={input.to}
            onChange={(to) => (setInput((d) => ({ ...d, to })), touched())}
            suggestEmpty={art === "forward" || art === "new"}
            trailing={
              !showCc && (
                <button type="button" className="ml-field-toggle" onClick={(e) => (e.stopPropagation(), setShowCc(true))}>
                  {t("mail.ccBcc")}
                </button>
              )
            }
          />}
        </div>
        {props.neuAn && art !== "new" && base ? (
          <span className="vl-reply-base is-older">
            <span className="app-ellipsis" data-tip={base.subject}>
              {t("verlauf.inChip", { title: titel(base.subject) || t("common.noSubject") })}
            </span>
            <IconBtn small label={t("verlauf.newMail")} icon={<X size={12} />} onClick={() => switchTo("new", undefined)} />
          </span>
        ) : (
          grundlage && (
            <span className={`vl-reply-base${notNewest ? " is-older" : ""}`}>
              <span className="app-ellipsis" data-tip={base ? `${base.subject}` : undefined}>
                {grundlage}
              </span>
              {notNewest && <IconBtn small label={t("verlauf.replyToReset")} icon={<X size={12} />} onClick={() => switchTo(art, newest)} />}
            </span>
          )
        )}
      </div>
      {!lookup && showCc && (
        <div className="vl-reply-cc">
          <RecipientField fieldRef={recipients.cc} label={t("verlauf.cc")} s={s} projectId={projectId} value={input.cc} onChange={(cc) => (setInput((d) => ({ ...d, cc })), touched())} />
          <RecipientField fieldRef={recipients.bcc} label={t("verlauf.bcc")} s={s} projectId={projectId} value={input.bcc} onChange={(bcc) => (setInput((d) => ({ ...d, bcc })), touched())} />
        </div>
      )}
      <div className={`vl-reply-editor${subjectOpen ? " has-subject" : ""}`} style={height ? { height } : undefined}>
        {subjectOpen && (
          <input
            className="vl-reply-subject"
            value={input.subject}
            placeholder={t("common.subject")}
            aria-label={t("common.subject")}
            onChange={(e) => (setInput((d) => ({ ...d, subject: e.target.value })), touched())}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                rich.current?.focus();
              }
            }}
          />
        )}
        <RichEditor
          key={editorKey}
          ref={rich}
          initial={html}
          onChange={(h) => {
            setHtml(h);
            touched();
          }}
          imageUrl={imageUrl}
          onImages={addImages}
          onFiles={(files) => void Promise.all(files.map(fileToAttachment)).then((atts) => (setInput((d) => ({ ...d, attachments: [...d.attachments, ...atts] })), touched()))}
          ariaLabel={t("common.message")}
          placeholder={art !== "new" && firstTo && input.to.length === 1 ? t("verlauf.placeholderTo", { name: nameOf(firstTo) }) : t("verlauf.placeholder")}
          className="vl-reply-input"
        />
      </div>
      {input.attachments.some((a) => !a.inline) && (
        <div className="ml-atts vl-reply-atts">
          {input.attachments.filter((a) => !a.inline).map((a) => (
            <AttachmentChip key={a.id} att={a} onOpen={() => setPreview(a)} onRemove={() => (setInput((d) => ({ ...d, attachments: d.attachments.filter((x) => x.id !== a.id) })), touched())} />
          ))}
        </div>
      )}
      {showQuote && parent && (
        <div className="vl-reply-quote">
          <MailBody s={s} m={parent} fallback={<TextTeil text={parent.body} />} />
        </div>
      )}
      <Formatleiste
        editor={editorEl}
        onImage={pickImages}
        compact={props.mobile}
        trailing={
          <span className="vl-reply-tools">
            <IconBtn className="vl-reply-attach" label={t("common.attach")} icon={<Paperclip size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, attachEntries(), t("common.attach"))} />
            <IconBtn label={t("mail.signatureEdit")} icon={<PenLine size={16} />} on={hasSig} onClick={() => setSigEdit(true)} />
            <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, moreEntries, t("common.moreActions"))} />
            <button type="button" className="app-btn is-primary vl-send" disabled={!!lookup} onClick={send} data-tip={`${t("common.send")}  ${kbd("Mod Enter")}`} aria-label={t("common.send")}>
              <Send size={15} />
              {!props.mobile && <span>{t("common.send")}</span>}
            </button>
          </span>
        }
      />
      {picker && (
        <ProjectFilePicker
          s={s}
          projectId={picker}
          onClose={() => setPicker(null)}
          onPick={(files) => {
            void nodesToAttachments(files).then((atts) => (setInput((d) => ({ ...d, attachments: [...d.attachments, ...atts] })), touched()));
            setPicker(null);
          }}
        />
      )}
      {preview && <PreviewDialog att={preview} onClose={() => setPreview(null)} />}
      {sigEdit && (
        <SignatureDialog mailboxId={input.mailboxId ?? personalMailboxId(s)} onClose={() => setSigEdit(false)} onSaved={() => (putSignature(sigFor(input.mailboxId)), touched())} />
      )}
      {menu.element}
    </div>
  );
}

function dedupeAtts(list: Attachment[]): Attachment[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const k = a.contentId ? `cid:${a.contentId}` : a.id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
