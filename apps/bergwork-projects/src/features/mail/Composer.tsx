// Composer für neue Mails, Antworten, Weiterleitungen und Entwürfe (auch aus Projektvorlagen).

import { useEffect, useMemo, useRef, useState } from "react";
import { nachladen } from "../../ui/nachladen";
import { Braces, ChevronDown, CornerUpRight, FolderOpen, ImagePlus, Paperclip, PenLine, RefreshCw, Save, Send, Trash2, Upload, X } from "../../ui/icons";
import type { Attachment, ID, State } from "../../domain/types";
import { discardDraft, externalRecipients, quote, sendAnyway, sendMail, validateDraft, type DraftInput } from "../../domain/mail-actions";
import { htmlToText, newContentId, resolveHtmlText, cidsOf, toRich } from "../../domain/mail-compose";
import { cidKey } from "../../domain/mail-html";
import { getBlob, putBlob } from "../../domain/blobs";
import { uid } from "../../domain/id";
import { RichEditor, type RichEditorHandle } from "./RichEditor";
import { Formatleiste } from "./verlauf/Formatleiste";
import { NichtSicher } from "./NichtSicher";
import "../../i18n/verlauf";
import { MailBody } from "./MailBody";
import { LocLinks } from "../locate/LocLinks";
import { personalMailboxId, projectTitle } from "../../domain/selectors";
import { describeToken, knownPaths, resolve, setTokenValue, tokenGaps } from "../../domain/templates";
import { insertValue, markAt, resolveTyped, shiftMarks, type TokenMark } from "../../domain/token-marks";
import { fmtTime } from "../../domain/dates";
import { getMode, getState, mutate, undo, undoThis } from "../../store/store";
import { confirmAction, toast } from "../../store/ui";
import { mentionsAttachment } from "../../domain/attachment-hint";
import { rememberRecipients } from "../../domain/recipients";
import { Btn, IconBtn, PopupHead, ProjectIcon, useMobile } from "../../ui/primitives";
import { type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "./touchMenu";
import { AttachmentChip, PreviewDialog, ProjectFilePicker, fileToAttachment, nodesToAttachments, pickUpload } from "./attachments";
import { useRecipientFields, RecipientField, TokenText, type TextMark, type TokenTextHandle } from "./fields";
import { cancelSend, scheduleReply } from "./outbox";
import { useDropZone } from "../../ui/dnd";
import { ctxKey, currentCtx, dropParked, parkDraft, registerComposer } from "./draftSession";
import { AUTOSAVE_MS, journalDrop, journalDropSaved, kenntEntwurf, mitKenntnis, newJournalKey, onFlushDrafts, saveDraftNow } from "./draftJournal";
import { composerDrop } from "../dnd/targets";
import { t } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { isSignatureImage, mailSignature, signatureImagesOf, signatureImageData, swapSignature, type RichSignature } from "../../domain/signature";
import { asRich, editorSignature, findSignatureBlock, richSignature, signatureUntouched, swapRichSignature, withRichSignature } from "../../domain/signature-draft";
import { plainMailHere } from "./sendMode";
import { base64Blob } from "./signatureImages";
import { draftOpenLine } from "../../domain/draft-open-log";
import { appLog } from "../../platform/applog";
import { SignatureDialog } from "./SignatureDialog";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import "../../i18n/ansichten";
import { toastSending } from "./send-toast";

// Herkunftsleiste erst bei Bedarf (Klick auf einen Wert/eine Lücke) laden – Composer liegt im Startpfad
const TokenInfoBar = nachladen("variablen-info", () => import("./TokenInfo").then((m) => ({ default: m.TokenInfoBar })));

export function Composer(props: {
  s: State;
  initial: DraftInput;
  /** Projekt der Ansicht (für f{} und Dateiauswahl) */
  contextProjectId: ID | null;
  /** Bereich der Ansicht: Entwurf bleibt beim Reiterwechsel offen (geparkt) */
  scope?: "personal" | "company";
  inline?: boolean;
  title?: string;
  onClose: () => void;
  onSent?: (mailId: ID) => void;
}) {
  const { s } = props;
  const mobile = useMobile();
  const ownBoxes = s.mailboxes.filter((m) => m.ownerId === s.me || m.kind === "shared");
  // Zitierter Verlauf (Antwort/Weiterleitung): Original aus dem Zustand, Text wie bisher an `body` gehängt
  const parent = props.initial.quoted && props.initial.inReplyTo ? s.mails.find((m) => m.id === props.initial.inReplyTo) : undefined;
  const quoteText = useMemo(() => (parent ? quote(parent) : ""), [parent?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Neuer Entwurf: Signatur als HTML samt Bildern (domain/signature.ts) – bei neuer Mail, Antwort und Weiterleitung gleich;
  // beim Klartext-Versand ohne Bilder, so wie sie ankommt (#287)
  const [draft, setDraft] = useState<DraftInput>(() =>
    withRichSignature(
      s,
      {
        ...toRich(props.initial, quoteText),
        mailboxId: ownBoxes.some((b) => b.id === props.initial.mailboxId) ? props.initial.mailboxId : personalMailboxId(s),
      },
      plainMailHere(),
    ),
  );
  // Gespeicherter Entwurf geöffnet: gespeichertes HTML gegen den Start des Editors (Verlust → Warnung; #266)
  const openLogged = useRef(false);
  useEffect(() => {
    const stored = props.initial.id ? getState().mails.find((m) => m.id === props.initial.id && m.isDraft) : undefined;
    if (!stored || openLogged.current) return;
    openLogged.current = true;
    const line = draftOpenLine(stored, draft.html ?? draft.body);
    appLog(line.level, "mail", line.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Editor mit Bildern (#177); Vorlagen-Entwürfe bleiben Text mit f{}-Marken */
  const rich = draft.html !== undefined;
  const richRef = useRef<RichEditorHandle>(null);
  const fmtBox = useRef<HTMLDivElement>(null);
  const [richKey, setRichKey] = useState(0);
  const [showQuote, setShowQuote] = useState(false);
  // Vorschau der eingebetteten Bilder (cid → Objekt-URL), solange der Verfasser offen ist
  const imageUrls = useRef(new Map<string, string>());
  useEffect(() => () => imageUrls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.bcc.length > 0);
  const [picker, setPicker] = useState<ID | null>(null);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [sigEdit, setSigEdit] = useState(false);
  const body = useRef<TokenTextHandle>(null);
  const subjectRef = useRef<TokenTextHandle>(null);
  const menu = useTouchMenu();
  // f{} im Entwurf: Stellen mit eingesetzten Werten je Feld (Herkunft per Klick), Cursor für die Anzeige
  type Field = "subject" | "body";
  const [marks, setMarks] = useState<Record<Field, TokenMark[]>>({ subject: [], body: [] });
  const [caret, setCaret] = useState<{ field: Field; at: number } | null>(null);

  const projectId = draft.projectId ?? (draft.conversationId ? s.conversations[draft.conversationId] : undefined) ?? props.contextProjectId ?? null;
  const project = s.projects.find((p) => p.id === projectId);
  const paths = useMemo(() => (project ? knownPaths({ project, state: s }) : undefined), [project, s]);
  const problems = useMemo(() => {
    const text = `${draft.subject}\n${draft.body}`;
    if (!text.includes("f{")) return [];
    return resolve(text, { project, state: s }).problems;
  }, [draft.subject, draft.body, project, s]);

  // Stand der Eingaben (je Änderung eins weiter) und zuletzt gespeicherter Stand – fürs Speichern nach der Tipp-Pause
  const rev = useRef(0);
  const savedRev = useRef(0);
  const markDirty = () => {
    rev.current += 1;
    setDirty(true);
  };
  const update = (patch: Partial<DraftInput>) => {
    setDraft((d) => ({ ...d, ...patch }));
    markDirty();
  };
  const tokenCtx = { project, state: s };
  /** Schon etwas geschrieben? (nur die Signatur zählt nicht) */
  const hasContent = (d: DraftInput) => !!(d.to.length || d.subject.trim() || d.body.trim() !== signature(getState(), d.mailboxId).trim() || d.attachments.some((a) => !isSignatureImage(a)));
  const handleOf = (field: Field) => (field === "body" ? body : subjectRef);

  /** Editor geändert: HTML merken, Klartext (+ Verlauf) nachführen, entfernte eingebettete Bilder aus den Anhängen */
  const editHtml = (html: string) => {
    const refs = cidsOf(html);
    setDraft((d) => ({
      ...d,
      html,
      body: `${htmlToText(html)}${d.quoted ? quoteText : ""}`,
      attachments: d.attachments.filter((a) => !a.inline || !a.contentId || refs.has(cidKey(a.contentId))),
    }));
    markDirty();
  };
  /** Bilddateien → eingebettete Anhänge (cid wie Outlook), Vorschau-URL für den Editor */
  const addImages = async (files: File[]) => {
    const n = latest.current.draft.attachments.filter((a) => a.inline).length;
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
    setDraft((d) => ({ ...d, attachments: [...d.attachments, ...atts] }));
    markDirty();
    return out;
  };
  const imageUrl = async (cid: string) => {
    const key = cidKey(cid);
    const known = imageUrls.current.get(key);
    if (known) return known;
    const att = latest.current.draft.attachments.find((a) => a.contentId && cidKey(a.contentId) === key);
    const sig = att?.content?.type === "blob" ? signatureImageData(getState(), att.content.key) : null;
    const blob = att?.content?.type === "blob" ? ((await getBlob(att.content.key)) ?? (sig ? base64Blob(sig.data, sig.mime) : undefined)) : undefined;
    if (!blob) return undefined;
    const url = URL.createObjectURL(blob);
    imageUrls.current.set(key, url);
    return url;
  };
  /**
   * Signatur im Entwurf tauschen (gespeichert oder anderer Absender): Block im HTML ersetzen, Bilder der alten weg, die
   * der neuen dazu; Klartext-Entwurf (Vorlage) wie bisher im Text
   */
  const swapInDraft = (before: string, after: RichSignature, patch: Partial<DraftInput> = {}) => {
    const d = latest.current.draft;
    if (d.html === undefined) return update({ ...patch, body: swapSignature(d.body, before, htmlToText(after.html)) });
    const swapped = swapRichSignature(d.html, before, after, d.attachments.filter((a) => a.inline).length);
    if (!swapped) return Object.keys(patch).length ? update(patch) : undefined;
    const refs = cidsOf(swapped.html);
    update({
      ...patch,
      html: swapped.html,
      body: `${htmlToText(swapped.html)}${d.quoted ? quoteText : ""}`,
      attachments: [...d.attachments, ...swapped.attachments].filter((a) => !a.inline || !a.contentId || refs.has(cidKey(a.contentId))),
    });
    setRichKey((k) => k + 1);
  };
  /** Anderer Absender: dessen Signatur statt der bisherigen (wie Outlook) – bearbeitet oder gelöscht bleibt sie (#287) */
  const switchSender = (mailboxId: ID) => {
    const d = latest.current.draft;
    if (mailboxId === d.mailboxId) return;
    const cur = getState();
    const plain = plainMailHere();
    if (d.html !== undefined && findSignatureBlock(d.html) && !signatureUntouched(d.html, editorSignature(cur, d.mailboxId, plain).html)) return update({ mailboxId });
    swapInDraft(mailSignature(cur, d.mailboxId), plain ? asRich(mailSignature(cur, mailboxId)) : richSignature(cur, mailboxId), { mailboxId });
  };
  // Signaturbilder auf diesem Gerät speichern (sie kommen aus einstellungen.json): Versand und Vorschau lesen sie dort
  useEffect(() => {
    for (const img of signatureImagesOf(getState(), draft.attachments)) void getBlob(img.key).then((have) => (have ? undefined : putBlob(base64Blob(img.data, img.mime), img.key)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.attachments.length]);
  const pickImages = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/bmp";
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) return;
      richRef.current?.insertImages(await addImages(files));
    };
    input.click();
  };

  // Entwurf aus einer Vorlage: welche Stellen noch die eingesetzten Werte sind (Vergleich erst bei Bedarf geladen)
  const templateKey = draft.templateSource ? JSON.stringify(draft.templateSource.filled ?? null) : "";
  useEffect(() => {
    const src = draft.templateSource;
    if (!src?.filled) return;
    let live = true;
    void import("../../domain/refill").then(({ filledMarks }) => {
      if (!live) return;
      const cur = latest.current.draft;
      setMarks({ subject: filledMarks(src.subject, src.filled!.subject, cur.subject), body: filledMarks(src.body, src.filled!.body, cur.body) });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateKey]);

  /** Tippen: Marken nachführen, vollständig getippte Platzhalter mit Wert gleich auflösen */
  const editText = (field: Field, next: string) => {
    const prev = draft[field];
    let m = shiftMarks(marks[field], prev, next);
    let text = next;
    if (next.includes("f{")) {
      const [at] = handleOf(field).current?.selection() ?? [next.length];
      const r = resolveTyped(next, m, tokenCtx);
      if (r.text !== next) {
        // Cursor bleibt hinter dem eingesetzten Wert
        handleOf(field).current?.setCaret(Math.max(0, at + (r.text.length - next.length)));
        text = r.text;
        m = r.marks;
      }
    }
    setMarks((x) => ({ ...x, [field]: m }));
    update({ [field]: text } as Partial<DraftInput>);
  };

  /** Platzhalter einsetzen (Menü, Vervollständigung): Wert mit Marke, ohne Wert als sichtbare Lücke */
  const insertToken = (field: Field, start: number, end: number, path: string): number => {
    const info = describeToken(path, tokenCtx);
    const text = draft[field];
    if (info.status !== "ok") {
      const raw = `f{${path}}`;
      const next = text.slice(0, start) + raw + text.slice(end);
      setMarks((x) => ({ ...x, [field]: shiftMarks(x[field], text, next) }));
      update({ [field]: next } as Partial<DraftInput>);
      return start + raw.length;
    }
    const r = insertValue(text, marks[field], start, end, info.value, path);
    setMarks((x) => ({ ...x, [field]: r.marks }));
    update({ [field]: r.text } as Partial<DraftInput>);
    return start + info.value.length;
  };

  /** Lücke im Projekt nachtragen und überall im Entwurf einsetzen */
  const fillGap = (token: string, value: string) => {
    if (!project) return;
    const info = describeToken(token, tokenCtx);
    mutate(t("fill.filledIn", { label: info.label }), (d) => void setTokenValue(d, project.id, info.origin, value));
    const ctx2 = { project: getState().projects.find((p) => p.id === project.id), state: getState() };
    const sub = resolveTyped(draft.subject, marks.subject, ctx2);
    const bod = resolveTyped(draft.body, marks.body, ctx2);
    setMarks({ subject: sub.marks, body: bod.marks });
    update({ subject: sub.text, body: bod.text });
    setCaret(null);
  };

  const shown = (field: Field): TextMark[] => [
    ...marks[field].map((m) => ({ start: m.start, end: m.end, kind: "filled" as const })),
    ...tokenGaps(draft[field], tokenCtx).map((g) => ({ start: g.start, end: g.end, kind: "gap" as const })),
  ];
  const caretInfo = (() => {
    if (!caret) return null;
    const text = draft[caret.field];
    const mark = markAt(marks[caret.field], caret.at);
    if (mark) return { info: describeToken(mark.token, tokenCtx), value: text.slice(mark.start, mark.end), token: mark.token };
    const gap = markAt(tokenGaps(text, tokenCtx), caret.at);
    return gap ? { info: gap.info, value: undefined, token: gap.info.key } : null;
  })();

  // Ziel für Drag & Drop aus anderen Reitern (Anhänge, Empfänger, Verweise) und Parken beim Reiterwechsel
  const latest = useRef({ draft, dirty, rev: rev.current });
  latest.current = { draft, dirty, rev: rev.current };
  const before = useRef<DraftInput | null>(null);
  const closed = useRef(false);
  const ctx = useRef(currentCtx());
  const mounted = useRef(false);
  // Eintrag im lokalen Journal (features/mail/draftJournal.ts): solange der Composer offen ist
  const jkey = useRef(newJournalKey());
  useState(() => kenntEntwurf(jkey.current, props.initial));
  // seit dem Öffnen schon einmal gespeichert (Schließen meldet dann „Als Entwurf gespeichert“)
  const saved = useRef(false);

  /**
   * Jetzt speichern, wenn Ungespeichertes da ist – lokal sofort, dann als Outlook-Entwurf. `force`: auch ungeändert,
   * solange der Entwurf noch keine ID hat (Vorlage, Parken beim Reiterwechsel). Liefert die Entwurfs-ID.
   */
  const saveNow = (force = false, empty = false): ID | undefined => {
    const { draft: d, rev: at } = latest.current;
    if (closed.current) return d.id;
    const pending = savedRev.current !== at || rev.current !== at;
    if (!pending && !(force && !d.id)) return d.id;
    if (!empty && !hasContent(d)) return d.id;
    const id = saveDraftNow(jkey.current, d);
    savedRev.current = at;
    saved.current = true;
    latest.current = { ...latest.current, draft: { ...d, id } };
    if (mounted.current) {
      setDraft((x) => (x.id === id ? x : { ...x, id }));
      setDirty(rev.current !== at);
      setSavedAt(new Date().toISOString());
    }
    return id;
  };
  // Tipp-Pause: speichern (wie der Chat-Entwurf)
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => saveNow(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty]);

  useEffect(() => {
    mounted.current = true;
    const unregister = registerComposer({
      ctx: ctx.current,
      addAttachments: (atts) => {
        setDraft((d) => ((before.current = d), { ...d, attachments: [...d.attachments, ...atts] }));
        markDirty();
      },
      addRecipients: (list) => {
        setDraft((d) => ((before.current = d), { ...d, to: [...d.to, ...list.filter((a) => !d.to.some((x) => x.email.toLowerCase() === a.email.toLowerCase()))] }));
        markDirty();
      },
      insertText: (text) => {
        setDraft((d) => (before.current = d));
        if (richRef.current) richRef.current.insert(text);
        else if (body.current) body.current.insert(text);
        else setDraft((d) => ({ ...d, body: `${text}\n${d.body}` }));
      },
      revert: () => before.current && setDraft(before.current),
    });
    // Fenster schließt, App geht in den Hintergrund: Ungespeichertes sofort sichern
    const offFlush = onFlushDrafts(() => void saveNow());
    return () => {
      unregister();
      offFlush();
      mounted.current = false;
      // erst nach dem Abbau entscheiden (StrictMode baut Effekte im Dev-Modus einmal probeweise ab und wieder auf)
      queueMicrotask(() => !mounted.current && leave());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Composer verschwindet ohne Schließen (Reiterwechsel, andere Unterhaltung): speichern, ggf. parken */
  const leave = () => {
    if (closed.current) return;
    if (!props.inline && props.scope !== undefined) park(props.scope);
    else saveNow();
    journalDropSaved(jkey.current);
  };
  const park = (scope: "personal" | "company") => {
    // Reiterwechsel mit offenem Entwurf: speichern und zum Wiederöffnen parken
    const { draft: d } = latest.current;
    // Leerer neuer Entwurf: offen lassen, aber nicht als Outlook-Entwurf speichern
    if (!hasContent(d)) return parkDraft(ctxKey(scope, props.contextProjectId), d);
    const id = saveNow(true) ?? d.id;
    parkDraft(ctxKey(scope, props.contextProjectId), mitKenntnis(jkey.current, { ...latest.current.draft, id }));
  };
  const dropRef = useDropZone<HTMLDivElement>({ resolve: (_t, p) => composerDrop(p) });

  /** „Entwurf speichern“, Schließen: jetzt speichern (auch ohne Tipp-Pause) */
  const persist = () => saveNow(true, true) ?? latest.current.draft.id ?? "";

  // Vergessener Anhang: einmal je Entwurf fragen, danach nie wieder
  const attachAsked = useRef(false);
  const foot = useRef<HTMLDivElement>(null);
  const openAttach = () => {
    const btn = foot.current?.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(t("common.attach"))}"]`) ?? foot.current;
    if (btn) menu.openBelow(btn, attachEntries(), t("common.attach"));
  };

  const recipients = useRecipientFields();
  const send = () => prepareSend(false);
  const prepareSend = (confirmed: boolean) => {
    const ready = recipients.commit(draft);
    const errors = validateDraft(ready);
    if (errors.length) return toast(errors[0]!);
    if (confirmed) return sendNow(ready, true);
    // „Nicht sicher, ob gesendet“: Senden nur mit Rückfrage als „Trotzdem senden“
    if (unsure()) return confirmAction(t("verlauf.sendAnywayAsk"), t("mail.sendAnyway"), () => sendNow(ready, true), { body: t("verlauf.sendAnywayHint") });
    const subject = resolve(draft.subject, { project, state: s });
    const text = resolve(draft.body, { project, state: s });
    const missing = [...subject.problems, ...text.problems];
    if (missing.length) return toast(t("mail.placeholdersWithoutAValue", { join: Array.from(new Set(missing.map((p) => p.token))).join(", ") }));
    const word = !attachAsked.current && !draft.attachments.some((a) => !a.inline) ? mentionsAttachment(text.text, resolve(signature(s, draft.mailboxId), { project, state: s }).text) : null;
    if (word) {
      attachAsked.current = true;
      return confirmAction(t("mail.attachForgotten"), t("mail.sendAnyway"), () => sendNow(ready), { body: t("mail.attachForgottenWord", { word }), cancel: t("mail.addAttachment"), onCancel: openAttach });
    }
    sendNow(ready);
  };

  const unsure = () => !!(draft.id && getState().mails.find((m) => m.id === draft.id)?.sendError?.unsicher);
  const sendNow = (draft: DraftInput, anyway = false) => {
    const subject = resolve(draft.subject, { project, state: s });
    const text = resolve(draft.body, { project, state: s });
    let id: ID = "";
    const demo = getMode() === "demo";
    // Echt: Senden geht nach 10 s raus; „Rückgängig“ bricht es bis dahin wirklich ab (kein Strg+Z auf Gesendetes)
    // (ID aus dem letzten Speichern: der Entwurf in „Entwürfe“ wird zur gesendeten Mail, kein Doppel)
    const html = draft.html !== undefined ? resolveHtmlText(draft.html, (x) => resolve(x, { project, state: s }).text) : undefined;
    mutate(t("mail.emailSent"), (d) => {
      // außenwirkung: Versand mit den zuvor übernommenen und geprüften Empfängern
      id = (anyway ? sendAnyway : sendMail)(d, mitKenntnis(jkey.current, { ...draft, id: draft.id ?? latest.current.draft.id, subject: subject.text, body: text.text, html }));
    }, { undoable: demo });
    rememberRecipients([...draft.to, ...draft.cc, ...draft.bcc]);
    // Beispielantwort nur in der Demo (scheduleReply prüft den Modus selbst noch einmal)
    if (getMode() === "demo" && externalRecipients(s, { to: draft.to, cc: draft.cc } as Parameters<typeof externalRecipients>[1]).length) scheduleReply(id);
    const join = draft.to.map((a) => a.name || a.email).join(", ");
    // echt: „Wird gesendet“ verschwindet, wenn das Senden scheitert, und ein Hinweis nennt den Grund (#319)
    if (demo) toast(t("mail.sentTo2", { join }), { label: t("common.undo"), run: () => (demo ? undo() : void cancelSend(id)) });
    else toastSending(id, join, () => void cancelSend(id));
    closed.current = true;
    journalDropSaved(jkey.current);
    dropParked(ctx.current);
    props.onSent?.(id);
    props.onClose();
  };

  const close = () => {
    const written = draft.to.length || draft.subject.trim() || draft.body.trim() || draft.attachments.length;
    if ((dirty || saved.current) && written) {
      const id = persist();
      toast(t("mail.savedAsDraft"), { label: t("common.discard"), run: () => mutate(t("mail.draftDiscarded"), (d) => discardDraft(d, id)) });
    }
    closed.current = true;
    journalDropSaved(jkey.current);
    dropParked(ctx.current);
    props.onClose();
  };

  const discard = () => {
    const id = draft.id ?? latest.current.draft.id;
    if (id) {
      mutate(t("mail.draftDiscarded"), (d) => discardDraft(d, id));
      toast(t("mail.draftDiscarded"), { label: t("common.undo"), run: undoThis() });
    }
    closed.current = true;
    // verworfen: auch nach einem Absturz nicht wiederholen
    journalDrop(jkey.current);
    dropParked(ctx.current);
    props.onClose();
  };

  // Handy (Etappe 2, Apple Mail/Outlook): Abbrechen fragt im Aktionsblatt nach, wenn schon etwas geschrieben ist
  const cancel = (anchor: HTMLElement) => {
    if (!hasContent(draft) && !draft.id && !latest.current.draft.id) return close();
    menu.openBelow(
      anchor,
      [
        { label: t("mail.saveDraft"), icon: <Save size={16} />, onSelect: () => (persist(), close()) },
        { label: t("common.discard"), icon: <Trash2 size={16} />, danger: true, onSelect: discard },
        "divider",
        { label: t("common.cancel"), icon: <X size={16} />, onSelect: () => undefined },
      ],
      props.title ?? (draft.id ? t("common.draft") : t("mail.newMessage")),
    );
  };
  // Antwort im Lesen ist am Handy ein Vollbild über der Mail: Zurück schließt sie (Entwurf bleibt gespeichert)
  useBackLayer(mobile && !!props.inline, () => close());

  const refreshFromTemplate = () => {
    if (!draft.templateSource || !project) return;
    // Vergleichslogik erst bei Bedarf laden (nicht im Startpfad)
    void import("../../domain/refill").then(({ refillDraft }) => {
      const r = refillDraft(draft, { project, state: s });
      update({ subject: r.subject, body: r.body, to: r.to, templateSource: r.templateSource });
      // ehrlich melden: fehlende Werte und wegen Handänderung stehen gebliebene Stellen
      const notes = [r.missing.length ? t("mail.placeholdersWithoutAValue", { join: r.missing.join(", ") }) : "", r.skipped ? t("mail.refillSkipped", { count: r.skipped }) : ""].filter(Boolean);
      toast(notes.length ? `${t("mail.valuesFilledInFromThe")} · ${notes.join(" · ")}` : t("mail.valuesFilledInFromThe"));
    });
  };

  const attachEntries = (): MenuEntry[] => {
    const others = s.projects.filter((p) => !p.archived && p.id !== projectId).sort((a, b) => a.number.localeCompare(b.number));
    return [
      { label: t("common.uploadFromComputer"), icon: <Upload size={16} />, opens: true, onSelect: () => pickUpload((atts) => update({ attachments: [...draft.attachments, ...atts] })) },
      project ? { label: t("common.from2", { name: project.name }), icon: <ProjectIcon project={project} />, opens: true, onSelect: () => setPicker(project.id) } : null,
      { label: project ? t("common.otherProject") : t("common.fromProjectStorage"), icon: <FolderOpen size={16} />, items: others.map((p) => ({ label: `${projectTitle(p, s)}`, icon: <ProjectIcon project={p} />, onSelect: () => setPicker(p.id) })) },
    ];
  };

  const tokenEntries = (): MenuEntry[] =>
    (paths ?? []).map((p) => ({
      label: p.label,
      hint: p.value || "—",
      onSelect: () => {
        // Editor mit Bildern: Wert gleich einsetzen (ohne Lücke: Platzhalter, aufgelöst beim Senden)
        if (richRef.current) return richRef.current.insert(p.value || `f{${p.path}}`);
        const [a, b] = body.current?.selection() ?? [draft.body.length, draft.body.length];
        body.current?.setCaret(insertToken("body", a, b, p.path));
      },
    }));

  const boxLabel = (id: ID) => {
    const b = s.mailboxes.find((x) => x.id === id)!;
    return b.kind === "shared" ? `${s.company.name} <${b.address}>` : `${b.name} <${b.address}>`;
  };

  // Senden in Microsoft 365 gescheitert (Mail #4): Grund zeigen, bis erneut gesendet wird
  const sendError = draft.id ? s.mails.find((m) => m.id === draft.id)?.sendError : undefined;

  return (
    <div
      ref={dropRef}
      data-composer=""
      className={`ml-composer${props.inline ? " is-inline" : ""}${mobile ? " is-mfull" : ""}`}
      onKeyDown={(e) => {
        // nur Tasten aus dem Entwurf selbst: Popups darin (Anhang-Vorschau, Dialoge) hängen woanders im DOM, ihr Esc
        // schloss sonst den Entwurf mit, Strg+Enter hätte gesendet
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          send();
        } else if (e.key === "Escape" && !props.inline && !document.querySelector(".ui-menu")) close();
      }}
    >
      {mobile ? (
        <div className="ml-mhead">
          <button type="button" className="ml-mhead-cancel" onClick={(e) => cancel(e.currentTarget)}>
            {t("common.cancel")}
          </button>
          <h3 className="app-ellipsis">{props.title ?? (draft.id ? t("common.draft") : props.inline ? t("common.reply") : t("mail.newMessage"))}</h3>
          <button type="button" className="ml-mhead-send" onClick={send} aria-label={t("common.send")} data-tip={t("common.send")}>
            <Send size={20} />
          </button>
        </div>
      ) : !props.inline && (
        <PopupHead className="app-pane-head" title={<h3>{props.title ?? (draft.id ? t("common.draft") : t("mail.newMessage"))}</h3>} close={{ onClick: close }} />
      )}
      {sendError?.unsicher ? (
        // nach unklarem Ausgang nichts gefunden: Senden nur als „Trotzdem senden“ mit Rückfrage (graph/exec.ts „mail.send“)
        <NichtSicher s={s} mailboxId={draft.mailboxId} onSendAnyway={() => prepareSend(true)} />
      ) : sendError && (
        <div className="ml-send-error" role="alert">
          <strong>{t("mail.notSent")}:</strong> {sendError.text}
        </div>
      )}
      <div className="ml-composer-fields">
        <div className="ml-field">
          <span className="ml-field-label">{t("common.from")}</span>
          <button
            type="button"
            className="ml-from"
            onClick={(e) => menu.openBelow(e.currentTarget, ownBoxes.map((b) => ({ label: boxLabel(b.id), checked: b.id === draft.mailboxId, onSelect: () => switchSender(b.id) })), t("common.sender"))}
          >
            <span className="app-ellipsis">{boxLabel(draft.mailboxId)}</span>
            <ChevronDown size={14} />
          </button>
        </div>
        <RecipientField
          fieldRef={recipients.to}
          label={t("common.to2")}
          s={s}
          projectId={projectId}
          value={draft.to}
          onChange={(to) => update({ to })}
          autoFocus={!draft.to.length && !props.inline}
          suggestEmpty
          trailing={
            !showCc && (
              <button type="button" className="ml-field-toggle" onClick={() => setShowCc(true)}>
                {t("mail.ccBcc")}
              </button>
            )
          }
        />
        {showCc && <RecipientField fieldRef={recipients.cc} label={t("mail.cc")} s={s} projectId={projectId} value={draft.cc} onChange={(cc) => update({ cc })} />}
        {showCc && <RecipientField fieldRef={recipients.bcc} label={t("mail.bcc")} s={s} projectId={projectId} value={draft.bcc} onChange={(bcc) => update({ bcc })} />}
        <div className="ml-field">
          <span className="ml-field-label">{t("common.subject")}</span>
          <TokenText
            ref={subjectRef}
            value={draft.subject}
            onChange={(v) => editText("subject", v)}
            paths={paths}
            marks={shown("subject")}
            onCaret={(at) => setCaret(at === null ? null : { field: "subject", at })}
            onPickToken={(a, b, path) => insertToken("subject", a, b, path)}
            ariaLabel={t("common.subject")}
            className="app-bare ml-subject-input"
            autoFocus={!props.inline && draft.to.length > 0 && !draft.subject}
          />
        </div>
      </div>
      {rich && (
        // Formatleiste wie im Verlauf (Rückmeldung 27.11.2026: Formatierung in beiden Darstellungen ausbauen);
        // nur bei „Mails mit Formatierung und Bildern senden“ (#232) – Klartext hat nichts zu formatieren
        <div className="ml-composer-fmt" ref={fmtBox}>
          <Formatleiste editor={() => fmtBox.current?.parentElement?.querySelector<HTMLElement>(".ml-rich") ?? null} compact={mobile} top />
        </div>
      )}
      {rich ? (
        <RichEditor
          key={richKey}
          ref={richRef}
          initial={draft.html ?? ""}
          onChange={editHtml}
          imageUrl={imageUrl}
          onImages={addImages}
          onFiles={(files) => void Promise.all(files.map(fileToAttachment)).then((atts) => (setDraft((d) => ({ ...d, attachments: [...d.attachments, ...atts] })), markDirty()))}
          ariaLabel={t("common.message")}
          placeholder={t("common.message")}
          className="ml-body-input"
          autoFocus={props.inline || (draft.to.length > 0 && !!draft.subject)}
        />
      ) : (
      <TokenText
        ref={body}
        multiline
        value={draft.body}
        onChange={(v) => editText("body", v)}
        paths={paths}
        marks={shown("body")}
        onCaret={(at) => setCaret(at === null ? null : { field: "body", at })}
        onPickToken={(a, b, path) => insertToken("body", a, b, path)}
        ariaLabel={t("common.message")}
        placeholder={paths ? t("mail.messageFForProjectValues") : t("common.message")}
        className="app-bare ml-body-input"
        autoFocus={props.inline || (draft.to.length > 0 && !!draft.subject)}
      />
      )}
      {rich && draft.quoted && parent && (
        // Verlauf wie Outlook: eingeklappt unter dem eigenen Text („…“), unverändert mitgesendet
        <div className={`ml-compose-quote${showQuote ? " is-open" : ""}`}>
          <button type="button" className="ml-quote-toggle" aria-expanded={showQuote} aria-label={showQuote ? t("mail.hideHistory") : t("mail.showHistory")} onClick={() => setShowQuote((v) => !v)} data-tip={showQuote ? t("mail.hideHistory") : t("mail.showHistory")}>
            {/^\s*(WG|FW|FWD)\s*:/i.test(draft.subject) ? <CornerUpRight size={13} aria-hidden /> : null}
            ···
          </button>
          {showQuote && (
            <div className="ml-compose-quote-body">
              <pre className="ml-quoted-head">{quoteText.trim().split("\n\n")[0]}</pre>
              <MailBody s={s} m={parent} fallback={<pre className="ml-quoted"><LocLinks text={parent.body} /></pre>} />
            </div>
          )}
        </div>
      )}
      {draft.attachments.some((a) => !a.inline) && (
        <div className="ml-atts">
          {draft.attachments.filter((a) => !a.inline).map((a) => (
            <AttachmentChip key={a.id} att={a} onOpen={() => setPreview(a)} onRemove={() => update({ attachments: draft.attachments.filter((x) => x.id !== a.id) })} />
          ))}
        </div>
      )}
      {caretInfo && (
        <TokenInfoBar info={caretInfo.info} value={caretInfo.value} projectId={project?.id ?? null} onFill={(v) => fillGap(caretInfo.token, v)} />
      )}
      {problems.length > 0 && (
        <div className="ml-problems">
          <Braces size={14} />
          <span className="app-ellipsis">{Array.from(new Set(problems.map((p) => p.message))).join(" · ")}</span>
        </div>
      )}
      <div className="ml-composer-foot" ref={foot}>
        {!mobile && (
          <Btn variant="primary" icon={<Send size={15} />} onClick={send} tip={`${t("common.send")}  ${kbd("Mod Enter")}`}>
            {t("common.send")}
          </Btn>
        )}
        <IconBtn label={t("common.attach")} icon={<Paperclip size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, attachEntries(), t("common.attach"))} />
        {rich && <IconBtn label={t("mail.insertImage")} icon={<ImagePlus size={16} />} onClick={pickImages} />}
        {paths && <IconBtn label={t("mail.insertPlaceholder")} icon={<Braces size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, tokenEntries(), t("common.placeholder"))} />}
        {draft.templateSource && project && <IconBtn label={t("mail.fillInProjectValuesAgain")} icon={<RefreshCw size={15} />} onClick={refreshFromTemplate} />}
        <IconBtn label={t("mail.signatureEdit")} icon={<PenLine size={15} />} onClick={() => setSigEdit(true)} />
        <span className="app-spacer" />
        {!mobile && <span className="app-muted ml-saved">{savedAt ? t("mail.saved", { time: fmtTime(savedAt) }) : ""}</span>}
        {!mobile && (
          <Btn variant="ghost" onClick={() => persist()} disabled={!dirty}>
            {t("mail.saveDraft")}
          </Btn>
        )}
        {!mobile && <IconBtn label={t("common.discard")} icon={<Trash2 size={16} />} onClick={discard} />}
        {props.inline && !mobile && <IconBtn label={t("common.close")} icon={<X size={16} />} onClick={close} />}
      </div>
      {picker && (
        <ProjectFilePicker
          s={s}
          projectId={picker}
          onClose={() => setPicker(null)}
          onPick={(files) => {
            void nodesToAttachments(files).then((atts) => update({ attachments: [...draft.attachments, ...atts] }));
            setPicker(null);
          }}
        />
      )}
      {preview && <PreviewDialog att={preview} onClose={() => setPreview(null)} />}
      {sigEdit && (
        <SignatureDialog
          mailboxId={draft.mailboxId}
          onClose={() => setSigEdit(false)}
          onSaved={(before, after) => swapInDraft(before, after)}
        />
      )}
      {menu.element}
    </div>
  );
}

/** Signatur des Absenderpostfachs (eigene aus „Signatur bearbeiten“, sonst Vorschlag – domain/signature.ts) */
export function signature(s: State, mailboxId: ID): string {
  return mailSignature(s, mailboxId);
}
