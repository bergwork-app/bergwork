// Anhänge für Mail und Chat: Symbol, Chip, Vorschau (generiert, Text, hochgeladen), Download,
// Upload und Auswahl aus der Projektablage.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Download, Folder, FolderOpen, Search } from "../../ui/icons";
import type { Attachment, FileContent, FileNode, ID, State } from "../../domain/types";
import { getBlob, putBlob } from "../../domain/blobs";
import { applyExternal, getState, uid } from "../../store/store";
import { findIn } from "../../domain/draft";
import { appLog, errorText } from "../../platform/applog";
import { toast } from "../../store/ui";
import { filesync } from "../../platform/filesync-here";
import { TransferCanceled, startTransfer, type TransferHandle } from "../../platform/transfers";
import "./shared.css";
import { Lesestand, Btn, Dialog, Empty, ProjectIcon, fmtSize } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { t } from "../../i18n";
import { isIcsName, isVcfName } from "../../domain/ics";
import { IcsCard, VcfCard } from "./AttachmentCards";
import { FilePreview } from "../preview/FilePreview";
import { attachmentSource } from "../preview/source";
import { matcher } from "../../domain/fold";

// Symbol, Chip, generierte Vorschau: attachment-chip.tsx (klein, in der Mail-Startansicht; #264)
export { AttachmentChip, AttachmentIcon, GeneratedPreview } from "./attachment-chip";
import { AttachmentIcon, GeneratedPreview } from "./attachment-chip";

// ---------------------------------------------------------------- Vorschau-Dialog

function useBlobUrl(content: FileContent | undefined) {
  const [state, setState] = useState<{ url: string; type: string; text?: string } | null>(null);
  useEffect(() => {
    if (content?.type !== "blob") return;
    let url = "";
    let alive = true;
    void getBlob(content.key).then(async (b) => {
      if (!b || !alive) return;
      url = URL.createObjectURL(b);
      const text = b.type.startsWith("text/") || b.type.includes("json") || b.type.includes("xml") ? await (await import("../../domain/text-encoding")).blobText(b) : undefined;
      if (alive) setState({ url, type: b.type, text });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [content]);
  return state;
}

export function ContentPreview({ name, mime, content }: { name: string; mime?: string; content?: FileContent }) {
  const blob = useBlobUrl(content);
  if (content?.type === "generated") return <GeneratedPreview content={content} />;
  if (content?.type === "text") return <pre className="ml-preview-text">{content.text}</pre>;
  if (content?.type === "blob") {
    if (!blob) return <Loading fill className="ml-preview-empty" />;
    if (blob.type.startsWith("image/")) return <img className="ml-preview-img" src={blob.url} alt={name} />;
    if (blob.type === "application/pdf") return <iframe className="ml-preview-frame" src={blob.url} title={name} />;
    if (blob.text !== undefined) return <pre className="ml-preview-text">{blob.text}</pre>;
  }
  return (
    <Empty icon={<AttachmentIcon name={name} mime={mime} size={28} />}>
      {t("mail.noPreviewFor")} {name.split(".").pop()?.toUpperCase() ?? t("mail.thisType")}
    </Empty>
  );
}

/**
 * Offenes Vorschau-Popup, das einen Umbau der Ansicht übersteht: der Chat baut beim Wechsel Handy/nebeneinander
 * (760 px) einen neuen Baum, die Unterhaltung hängt neu ein und verlor das Popup (Rückmeldung 27.11. zu #230; die
 * Mail-Ansicht hält Leser/Entwurf stattdessen an fester Stelle, MailView.tsx `rightNode`). Der alte Baustein legt es beim Aushängen ab (Layout-Aufräumen, Mutationsphase), der neue mit gleichem
 * Schlüssel holt es im selben Commit ab (Layout-Effekt); später Eingehängtes bekommt nichts.
 */
const handoff = new Map<string, { value: unknown; at: number }>();
export function usePreviewState<T>(key: string): [T | null, (v: T | null) => void] {
  const [value, setValue] = useState<T | null>(null);
  const current = useRef<T | null>(null);
  current.current = value;
  useLayoutEffect(() => {
    const h = handoff.get(key);
    handoff.delete(key);
    if (h && Date.now() - h.at < 1000) setValue(h.value as T);
    return () => {
      if (current.current) handoff.set(key, { value: current.current, at: Date.now() });
    };
  }, [key]);
  return [value, setValue];
}

export function PreviewDialog(props: { att: Attachment; onClose: () => void; actions?: ReactNode }) {
  // Anhänge echter Mails kommen ohne Inhalt: beim Öffnen aus Microsoft 365 nachladen
  const [loaded, setLoaded] = useState<{ content?: FileContent; failed?: boolean }>({ content: props.att.content });
  useEffect(() => {
    if (props.att.content) return;
    let live = true;
    void loadAttachmentContent(props.att, { quiet: true }).then((content) => live && setLoaded({ content, failed: !content }));
    return () => void (live = false);
  }, [props.att]);
  const att = { ...props.att, content: loaded.content };
  return (
    <Dialog
      title={att.name}
      icon={<AttachmentIcon name={att.name} mime={att.mime} />}
      onClose={props.onClose}
      width={760}
      className="ml-preview-dialog"
      footer={
        <>
          <span className="app-muted app-num" style={{ marginRight: "auto", whiteSpace: "nowrap" }}>
            {fmtSize(att.size)}
          </span>
          {props.actions}
          <Btn icon={<Download size={15} />} onClick={() => void downloadAttachment(att)}>
            {t("common.download")}
          </Btn>
        </>
      }
    >
      <div className="ml-preview">
        {!att.content && att.graph && !loaded.failed ? (
          <Loading fill className="ml-preview-empty" />
        ) : isIcsName(att.name, att.mime) && att.content ? (
          <IcsCard content={att.content} />
        ) : isVcfName(att.name, att.mime) && att.content ? (
          <VcfCard content={att.content} />
        ) : att.content?.type === "blob" || att.content?.type === "text" || (!att.content && att.graph?.extra?.share) ? (
          // derselbe Vorschau-Baustein wie im Dateien-Reiter (PDF, Office, Pläne, Mails, Bilder …); Teams-Dateien zusätzlich
          // mit Vorschaubild/Microsoft-Ansicht über /shares
          <FilePreview full source={attachmentSource(att, att.content, att.graph?.extra?.share || att.graph?.extra?.hosted ? "chat" : "attachment")} />
        ) : (
          <ContentPreview name={att.name} mime={att.mime} content={att.content} />
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Download / Upload

/** Speichern wie alle Downloads der App: Download-Ordner + Übertragungsliste (platform/filesync) */
const save = async (blob: Blob, name: string, handle?: TransferHandle) => (await filesync()).saveDownload(blob, name, handle);

/**
 * Inhalt eines Mailanhangs aus Microsoft 365 nachladen (der Abgleich liest nur Name/Größe). Legt ihn in IndexedDB ab,
 * merkt den Schlüssel am Anhang (ohne Abgleich, ohne Undo) und gibt ihn zurück; `undefined` = nicht ladbar.
 * `quiet`: Laden für die Vorschau – zählt im Übertragungssymbol, klappt die Liste aber nicht auf.
 */
export async function loadAttachmentContent(att: Pick<Attachment, "id" | "mime" | "content" | "graph"> & Partial<Pick<Attachment, "name" | "size">>, options: { quiet?: boolean; report?: TransferHandle } = {}): Promise<FileContent | undefined> {
  if (att.content) return att.content;
  let handle: TransferHandle | undefined;
  const s = getState();
  const mail = s.mails.find((m) => m.attachments.some((a) => a.id === att.id));
  // Anlage einer Teams-Nachricht (Bild im Text, Datei-Verweis): eigener Weg, gleicher Vorschau-Baustein
  if (!mail && s.chat.some((m) => m.attachments?.some((a) => a.id === att.id))) return (await import("../chat/content")).loadChatAttachment(att);
  // geteilte Projektkopien (.eml in der Ablage) tragen keine Outlook-ID
  if (!mail || (!mail.shared && (!mail.graph || !att.graph))) return undefined;
  try {
    const sync = (await import("../../graph/boot")).graphSync();
    if (!sync) return undefined;
    const box = s.mailboxes.find((b) => b.id === mail.mailboxId);
    const address = !box || (box.kind === "personal" && (box.ownerId === s.me || !box.ownerId)) ? "me" : box.address;
    const [{ attachmentContent }, { base64ToBytes }] = await Promise.all([import("../../graph/pull"), import("../../graph/http")]);
    const started = Date.now();
    // Fortschritt in der Übertragungsliste (Rückmeldung 20.11.: der Fortschritt ist nirgends zu sehen)
    // Herunterladen (#278): ein Eintrag für Laden und Speichern statt zwei
    handle = options.report ?? startTransfer({ name: att.name ?? "", kind: "attachment", total: att.size, quiet: options.quiet });
    const report = handle;
    let bytes: Uint8Array;
    if (mail.shared) {
      const [{originalMailBytes},{mimeAttachments}] = await Promise.all([import("../../graph/mail-original"),import("../../graph/mime")]);
      const originals = mimeAttachments(await originalMailBytes(s,mail,sync.transport,(n,total)=>report.progress(n,total)));
      // Gleiche Dateinamen bleiben über ihre Reihenfolge unterscheidbar.
      const index = mail.attachments.filter(a=>a.name===att.name).findIndex(a=>a.id===att.id);
      const found = originals.filter(a=>a.name===att.name)[Math.max(0,index)];
      if (!found) throw new Error("mail-attachment-unavailable");
      bytes = found.bytes;
    } else {
      const b64 = await attachmentContent(sync.transport, address, mail.graph!.id, att.graph!.id, (loaded, total) => report.progress(loaded, total ?? att.size));
      bytes = base64ToBytes(b64);
    }
    if (report.canceled) throw new TransferCanceled();
    const blob = new Blob([bytes as BlobPart], { type: att.mime || "application/octet-stream" });
    const key = await putBlob(blob);
    applyExternal((d) => {
      const a = findIn(d.mails, (m) => m.id === mail.id)?.attachments.find((x) => x.id === att.id);
      if (a && !a.content) a.content = { type: "blob", key };
    });
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "mail", `Anhang nachgeladen: ${Math.round(blob.size / 1024)} kB in ${Date.now() - started} ms`);
    if (!options.report) handle.done();
    return { type: "blob", key };
  } catch (error) {
    if (!options.report) handle?.fail(error);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "mail", `Anhang nicht ladbar: ${errorText(error)}`);
    return undefined;
  }
}

/** Lädt den Inhalt herunter. Generierte Beispielinhalte werden als SVG-Vorschau gespeichert. */
export async function downloadAttachment(input: Pick<Attachment, "name" | "mime" | "content"> & Partial<Pick<Attachment, "id" | "graph" | "size">>) {
  // sofort oben in der Liste (#278, Rückmeldung 30.11.2026: Downloads aus dem Chat fehlen oben in der Download-Liste) –
  // auch während der Inhalt aus Microsoft 365 lädt und wenn er nicht ladbar ist; vorher erschien ein Chat-Anhang erst
  // nach dem Laden und bei einem Fehler gar nicht
  const handle = startTransfer({ name: input.name, kind: "download", total: input.size });
  let att = input;
  if (!att.content && att.id) {
    att = { ...att, content: await loadAttachmentContent({ id: att.id, mime: att.mime, content: undefined, graph: att.graph, name: att.name, size: att.size }, { report: handle }) };
  }
  const c = att.content;
  if (c?.type === "blob") {
    const b = await getBlob(c.key);
    if (b) return save(b, att.name, handle);
  }
  if (c?.type === "text") return save(new Blob([c.text], { type: att.mime || "text/plain" }), att.name, handle);
  if (c?.type === "generated") {
    const host = document.createElement("div");
    const { createRoot } = await import("react-dom/client");
    const { flushSync } = await import("react-dom");
    const root = createRoot(host);
    flushSync(() => root.render(<GeneratedPreview content={c} />));
    const css = getComputedStyle(document.documentElement);
    const markup = (host.querySelector("svg")?.outerHTML ?? "<svg/>").replace(/var\((--[\w-]+)\)/g, (_, v: string) => css.getPropertyValue(v).trim() || "#888");
    root.unmount();
    const base = att.name.replace(/\.[^.]+$/, "");
    return save(new Blob([markup.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')], { type: "image/svg+xml" }), `${base}.svg`, handle);
  }
  // Kein Inhalt (nicht ladbar, offline): ehrlich melden statt einer leeren Datei – in der Liste und als Hinweis
  handle.fail(t("transfers.notLoadable"));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "download", `Anhang nicht gespeichert: kein Inhalt (${c ? `${c.type}, Speicher leer` : att.graph ? "aus Microsoft 365 nicht ladbar" : "ohne Verweis"})`);
  toast(t("common.couldnTDownload", { name: att.name }));
}

/** Datei vom Rechner → Anhang (Inhalt in IndexedDB) */
export async function fileToAttachment(file: File): Promise<Attachment> {
  const key = await putBlob(file);
  return { id: uid("att"), name: file.name, mime: file.type || "application/octet-stream", size: file.size, content: { type: "blob", key } };
}

/** Öffnet die Dateiauswahl des Systems */
export function pickUpload(onPicked: (atts: Attachment[]) => void, multiple = true, opts?: { accept?: string; capture?: "environment" | "user" }) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = multiple;
  // Handy: Kamera direkt bzw. nur Fotos/Videos (Eingabeleiste im Chat)
  if (opts?.accept) input.accept = opts.accept;
  if (opts?.capture) input.setAttribute("capture", opts.capture);
  input.onchange = async () => {
    const files = Array.from(input.files ?? []);
    if (files.length) onPicked(await Promise.all(files.map(fileToAttachment)));
  };
  input.click();
}

export function nodeToAttachment(f: FileNode): Attachment {
  // Datei in OneDrive/SharePoint: Verweis mitnehmen – liegt sie nur dort (Ablage hier nicht synchronisiert), holt
  // `mail.send` den Inhalt aus Microsoft 365 (#319); Teams verlinkt sie
  const driveId = f.graph?.id ? f.graph.extra?.driveId : undefined;
  const source = driveId ? { source: { driveId, itemId: f.graph!.id, ...(f.graph!.webUrl ? { webUrl: f.graph!.webUrl } : {}) } } : {};
  return { id: uid("att"), name: f.name, mime: f.mime ?? "application/octet-stream", size: f.size ?? 0, content: f.content, ...source };
}

/**
 * Dateien als Anhänge; „nur online“ (OneDrive-Platzhalter) wird dafür gezielt heruntergeladen und als Kopie
 * angehängt – sonst stünde ein leerer bzw. fehlender Anhang in der Mail.
 */
export async function nodesToAttachments(files: FileNode[]): Promise<Attachment[]> {
  const online = files.filter((f) => f.cloud === "online" && f.content?.type === "blob");
  if (online.length) toast(online.length === 1 ? t("mail.downloading", { name: online[0]!.name }) : t("mail.downloadingFiles", { count: online.length }));
  const out: Attachment[] = [];
  for (const f of files) {
    if (!online.includes(f)) {
      out.push(nodeToAttachment(f));
      continue;
    }
    // still: sichtbar: Toast „konnte nicht herunterladen“ direkt darunter
    const blob = await filesync()
      .then((m) => m.downloadLocal(f))
      .catch(() => undefined);
    if (!blob) {
      toast(t("common.couldnTDownload", { name: f.name }));
      continue;
    }
    out.push({ ...nodeToAttachment(f), size: blob.size, content: { type: "blob", key: await putBlob(blob) } });
  }
  return out;
}

// ---------------------------------------------------------------- Projektdatei wählen

export function ProjectFilePicker(props: { s: State; projectId: ID; onPick: (files: FileNode[]) => void; onClose: () => void }) {
  const { s, projectId } = props;
  const rootId = `root:${projectId}`;
  const [folder, setFolder] = useState<ID | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<ID[]>([]);
  const nodes = useMemo(() => s.files.filter((f) => f.rootId === rootId && !f.trashedAt), [s.files, rootId]);
  const needle = q.trim();
  const hit = matcher(needle); // Suchform der App (domain/fold.ts): „gerateliste“, „strasse“
  const list = needle
    ? nodes.filter((f) => f.kind === "file" && hit(f.name))
    : nodes.filter((f) => f.parentId === folder).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "de") : a.kind === "folder" ? -1 : 1));
  const crumbs: FileNode[] = [];
  for (let id = folder; id; ) {
    const n = nodes.find((x) => x.id === id);
    if (!n) break;
    crumbs.unshift(n);
    id = n.parentId;
  }
  const project = s.projects.find((p) => p.id === projectId);
  const toggle = (id: ID) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Dialog
      title={t("mail.attachProjectFile")}
      onClose={props.onClose}
      width={560}
      footer={
        <>
          <span className="app-muted" style={{ marginRight: "auto" }}>
            {picked.length ? t("mail.selected", { count: picked.length }) : ""}
          </span>
          <Btn variant="ghost" onClick={props.onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!picked.length} onClick={() => props.onPick(nodes.filter((n) => picked.includes(n.id)))}>
            {t("common.attach")}
          </Btn>
        </>
      }
    >
      <label className="app-search ml-picker-search">
        <Search size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("mail.searchFiles")} aria-label={t("mail.searchFiles")} autoFocus />
      </label>
      {!needle && (
        <div className="ml-crumbs">
          <button type="button" onClick={() => setFolder(null)}>
            {project && <ProjectIcon project={project} size={14} />}
            {project?.number} {project?.name}
          </button>
          {crumbs.map((c) => (
            <span key={c.id}>
              <ChevronRight size={12} />
              <button type="button" onClick={() => setFolder(c.id)}>
                {c.name}
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="ml-picker-list" role="listbox" aria-multiselectable>
        {list.map((n) =>
          n.kind === "folder" ? (
            <button key={n.id} type="button" className="app-row ml-picker-row" onClick={() => setFolder(n.id)}>
              <Folder size={16} className="app-muted" />
              <span className="app-ellipsis">{n.name}</span>
              <ChevronRight size={14} className="app-muted" style={{ marginLeft: "auto" }} />
            </button>
          ) : (
            <button key={n.id} type="button" role="option" aria-selected={picked.includes(n.id)} className={`app-row ml-picker-row${picked.includes(n.id) ? " is-selected" : ""}`} onClick={() => toggle(n.id)} onDoubleClick={() => props.onPick([n])}>
              <AttachmentIcon name={n.name} mime={n.mime} />
              <span className="app-ellipsis">{n.name}</span>
              <span className="app-muted app-num" style={{ marginLeft: "auto" }}>
                {fmtSize(n.size)}
              </span>
            </button>
          ),
        )}
        {!list.length && <Lesestand mitte ablage={rootId}><Empty icon={<FolderOpen size={20} />}>{needle ? t("common.noResults") : t("mail.folderIsEmpty")}</Empty></Lesestand>}
      </div>
    </Dialog>
  );
}
