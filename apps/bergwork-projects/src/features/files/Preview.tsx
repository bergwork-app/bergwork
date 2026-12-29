// Vorschau rechts (nur bei Auswahl) und Vollansicht: Text bearbeiten, CSV als Tabelle, Bilder/PDF, generierte Inhalte.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../../ui/nachladen";
import { textSelected } from "./textSelection";
import { ChevronLeft, ChevronRight, Download, Eye, Expand, Mail, MoreHorizontal, Share2, Star, Table2, Type } from "../../ui/icons";
import { APP_NAMES, officeAppOf, officeDesktopUrl, officeWebUrl } from "../../domain/m365";
import { OpenInButton } from "../m365/OpenIn";
import type { FileNode, State } from "../../domain/types";
import { categoryOf, displayPath, folderStats, nodeById, typeLabel } from "../../domain/files";
import { plainFormat, type TextFormat } from "../../domain/stored-content";
import { saveEditedText } from "./text-save";
import { person } from "../../domain/selectors";
import { useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, Btn, fmtSize, IconBtn, PopupHead, Segments, useMobile } from "../../ui/primitives";
import { FileIcon, GeneratedArt, artRatio } from "./previews";
import { fmtDate } from "./format";
import { isZipPreview, ZipContent, ZipEntryContent } from "./zip";
import { DeviceEntryContent, isDeviceNode } from "./deviceView";
import { isBlobText, BlobText } from "./LocalContent";
import { FilePreview } from "../preview/FilePreview";
import { nodeSource } from "../preview/source";
import { previewKindOf } from "../preview/formats";

// Lesende Darstellung bearbeitbarer Texte (Hervorhebung, Markdown, CSV mit Trennzeichen) – erst bei Bedarf geladen
const TextRead = nachladen("text", () => import("../preview/views/TextView").then((m) => ({ default: m.TextRead })), { platzhalter: <div className="pv-loading" /> });
import { t } from "../../i18n";
import { isFavorite } from "../../domain/file-favorites";
import { kbd } from "../../i18n/keys";
import { DetailBack } from "../../ui/detail";
import { trapTab } from "../../ui/focusTrap";
import { overlayOpen } from "../../ui/keys";
import { focusToRestore } from "../../ui/trigger";

// ---------------------------------------------------------------- Inhalt

export function ContentView({ node, full }: { node: FileNode; full?: boolean }) {
  const c = node.content;
  const cat = categoryOf(node);
  // Datei auf einem tragbaren Gerät (#263): Zwischenkopie, dann dieselbe Vorschau
  if (isDeviceNode(node)) return <DeviceEntryContent node={node} full={full} none={(extra) => <NoPreview node={node}>{extra}</NoPreview>} />;
  if (node.id.startsWith("@zip:") && !c) return node.kind === "folder" ? <NoPreview node={node} /> : <ZipEntryContent node={node} render={(n) => <ContentView node={n} full={full} />} />;
  if (node.kind === "folder") return <FolderSummary node={node} />;
  if (c?.type === "text") return <TextContent key={node.id} node={node} text={c.text} full={full} />;
  if (c?.type === "generated") {
    return (
      <div className={`fx-art${full ? " is-full" : ""} is-${c.preview}`} style={{ aspectRatio: String(artRatio(c)) }}>
        <GeneratedArt content={c} />
      </div>
    );
  }
  // Desktop: Nur-online-Dateien nie automatisch lesen (lädt herunter) – der Vorschau-Baustein nimmt dann das Bild aus
  // Microsoft 365 bzw. liest kleine Dateien dort (features/preview/FilePreview.tsx)
  if (c?.type === "blob" && node.cloud === "online") return <FilePreview key={node.id} source={nodeSource(node)} full={full} />;
  // Punktwolke aus Microsoft 365 ohne Inhalt auf diesem Gerät (Ablage ohne lokalen Ordner, #366): Karte mit „Draufsicht laden“
  if (!c && node.kind === "file" && node.graph?.webUrl && previewKindOf(node.name, node.mime) === "pointcloud") return <FilePreview key={node.id} source={nodeSource(node)} full={full} />;
  if (isZipPreview(node)) return <ZipContent node={node} full={full} />;
  // Textdateien als Rohdaten (Sync-Ordner; windows-1252, UTF-16, BOM): Kodierung erkennen, beim Speichern beibehalten
  if (isBlobText(node)) return <BlobText node={node} render={(text, format) => <TextContent key={node.id} node={node} text={text} format={format} full={full} />} />;
  if (c?.type === "blob") return <FilePreview key={node.id} source={nodeSource(node)} full={full} />;
  void cat;
  return <NoPreview node={node} />;
}

function NoPreview({ node, children }: { node: FileNode; children?: ReactNode }) {
  return (
    <div className="fx-noprev">
      <FileIcon node={node} size={44} />
      <span className="app-muted">{typeLabel(node)}</span>
      {children}
    </div>
  );
}

function FolderSummary({ node }: { node: FileNode }) {
  const s = useAppState();
  const st = folderStats(s, node.id);
  return (
    <div className="fx-noprev">
      <FileIcon node={node} size={56} />
      <span className="app-secondary">
        {st.files} {st.files === 1 ? t("common.file") : t("common.files")} · {st.folders} {st.folders === 1 ? t("common.folder") : t("common.folder")} · {fmtSize(st.size)}
      </span>
    </div>
  );
}

function TextContent({ node, text, format = plainFormat(text), full }: { node: FileNode; text: string; format?: TextFormat; full?: boolean }) {
  // CSV als Tabelle, Markdown gerendert, Code hervorgehoben – Bearbeiten im Textfeld über den Umschalter
  const kind = categoryOf(node) === "csv" ? "csv" : previewKindOf(node.name, node.mime);
  const readable = kind === "csv" || kind === "markdown" || (kind === "text" && !/\.(txt|log)$/i.test(node.name));
  // Dateien in einem geöffneten Archiv sind nur lesbar
  const readOnly = node.id.startsWith("@");
  const [edit, setEdit] = useState<{ draft: string; original: string; format: TextFormat; etag?: string }>();
  const [mode, setMode] = useState<"view" | "text">(readable ? "view" : "text");
  const draft = edit?.draft ?? text;
  const dirty = !!edit;
  const latest = useRef(edit);
  latest.current = edit;
  // Ungespeichertes beim Verlassen sichern, auch wenn der Abgleich die Vorschau gerade ausgetauscht hat.
  useEffect(() => () => {
    const l = latest.current;
    if (l) void saveEditedText(node.id, l.draft, l.format, l.etag);
  }, [node.id]);
  const save = async () => {
    if (!edit || !latest.current) return;
    latest.current = undefined;
    setEdit(undefined);
    if (await saveEditedText(node.id, draft, edit.format, edit.etag)) toast(t("files.saved", { name: node.name }));
  };
  return (
    <div className={`fx-text${full ? " is-full" : ""}`}>
      <div className="fx-text-bar">
        {readable && (
          <Segments
            label={t("common.display")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "view", label: kind === "csv" ? <Table2 size={14} /> : <Eye size={14} />, tip: kind === "csv" ? t("common.table") : t("common.preview") },
              { value: "text", label: <Type size={14} />, tip: t("files.editText") },
            ]}
          />
        )}
        <span className="app-spacer" />
        {dirty && <span className="app-muted">{t("files.modified")}</span>}
        {readOnly ? (
          <span className="app-muted">{t("files.readonly")}</span>
        ) : (
          <Btn variant={dirty ? "primary" : "ghost"} disabled={!dirty} onClick={save} tip={`${t("common.save")}  ${kbd("Mod S")}`}>
            {t("common.save")}
          </Btn>
        )}
      </div>
      {readable && mode === "view" ? (
        <TextRead text={draft} name={node.name} kind={kind === "csv" ? "csv" : kind === "markdown" ? "markdown" : "text"} />
      ) : (
        <textarea
          className="fx-textarea"
          value={draft}
          readOnly={readOnly}
          spellCheck={false}
          aria-label={t("files.contentsOf", { name: node.name })}
          onChange={(e) => {
            const value = e.target.value;
            const base = edit ?? { original: text, format, etag: node.graph?.etag };
            setEdit(value === base.original ? undefined : { ...base, draft: value });
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              save();
            }
            e.stopPropagation();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Eigenschaften (Notion)

export function NodeProps({ s, node, onOpenFolder }: { s: State; node: FileNode; onOpenFolder: (n: FileNode) => void }) {
  const by = person(s, node.modifiedBy);
  const mail = node.sourceMailId ? s.mails.find((m) => m.id === node.sourceMailId) : undefined;
  const parent = nodeById(s, node.parentId) ?? null;
  const stats = node.kind === "folder" && !node.id.startsWith("@zip:") ? folderStats(s, node.id) : null;
  const projectId = s.fileRoots.find((r) => r.id === node.rootId)?.projectId ?? (mail ? s.conversations[mail.conversationId] : undefined);
  return (
    <div className="app-props fx-props">
      <span className="app-prop-label">{t("common.type2")}</span>
      <span className="app-prop-value">{typeLabel(node)}</span>
      <span className="app-prop-label">{t("files.size")}</span>
      <span className="app-prop-value app-num">{stats ? t("files.items3", { size: fmtSize(stats.size), count: stats.files + stats.folders }) : fmtSize(node.size ?? 0)}</span>
      <span className="app-prop-label">{t("files.modified")}</span>
      <span className="app-prop-value">
        {fmtDate(node.modifiedAt)}
        {by && (
          <>
            <Avatar person={by} size={18} /> <span className="app-ellipsis">{by.name}</span>
          </>
        )}
      </span>
      <span className="app-prop-label">{t("files.created2")}</span>
      <span className="app-prop-value">{fmtDate(node.createdAt)}</span>
      <span className="app-prop-label">{t("common.location")}</span>
      <button type="button" className="app-prop-value fx-linkish" onClick={() => onOpenFolder(node)} data-tip={t("files.openFolder")}>
        <span className="app-ellipsis">{displayPath(s, parent, node.rootId)}</span>
      </button>
      {mail && (
        <>
          <span className="app-prop-label">{t("common.source2")}</span>
          <button type="button" className="app-prop-value fx-linkish" onClick={() => navigate({ projectId: projectId ?? null, tab: "mail", item: mail.id })} data-tip={t("files.openEmail")}>
            <Mail size={14} />
            <span className="app-ellipsis">
              {mail.from.name} · {mail.subject}
            </span>
          </button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Vorschau-Spalte

export function PreviewPane(props: {
  nodes: FileNode[];
  onClose: () => void;
  onFull: (n: FileNode) => void;
  onDownload: (n: FileNode[]) => void;
  onMenu: (el: HTMLElement, n: FileNode) => void;
  onOpenFolder: (n: FileNode) => void;
  onFavorite: (n: FileNode) => void;
  onShare?: (n: FileNode) => void;
}) {
  const s = useAppState();
  const mobile = useMobile();
  const nodes = props.nodes;
  if (nodes.length > 1) {
    const size = nodes.reduce((sum, n) => sum + (n.kind === "folder" ? folderStats(s, n.id).size : n.size ?? 0), 0);
    return (
      <div className="app-peek fx-peek">
        <PopupHead
          className="app-peek-head"
          title={<span className="app-ellipsis fx-peek-name">{t("files.itemsSelectedCount", { count: nodes.length })}</span>}
          actions={<IconBtn label={t("common.download")} icon={<Download size={16} />} onClick={() => props.onDownload(nodes)} />}
          close={{ label: t("common.clearSelection"), onClick: props.onClose }}
        />
        <div className="app-peek-body">
          <div className="fx-multi">
            {nodes.slice(0, 5).map((n, i) => (
              <span key={n.id} style={{ transform: `translate(${i * 10}px, ${i * 8}px) rotate(${(i - 2) * 3}deg)` }}>
                <FileIcon node={n} size={40} />
              </span>
            ))}
          </div>
          <p className="app-secondary fx-multi-text">
            {nodes.filter((n) => n.kind === "file").length} {t("files.files")} {nodes.filter((n) => n.kind === "folder").length} {t("files.folders")} {fmtSize(size)}
          </p>
        </div>
      </div>
    );
  }
  const node = nodes[0]!;
  const root = s.fileRoots.find((r) => r.id === node.rootId);
  const office = node.kind === "file" ? officeAppOf(node.name) : null;
  return (
    <div className="app-peek fx-peek">
      <PopupHead
        className="app-peek-head"
        title={
          <>
            <FileIcon node={node} />
            <span className="app-ellipsis fx-peek-name" title={node.name}>
              {node.name}
            </span>
          </>
        }
        actions={
          <>
            {office && root && <OpenInButton app={office} compact url={(mobile ? officeWebUrl(s, root, node) : officeDesktopUrl(s, root, node))!} label={t("common.openIn", { APP_NAMES: APP_NAMES[office] })} />}
            {props.onShare && !node.id.startsWith("@") && <IconBtn label={t("files.share")} icon={<Share2 size={16} />} onClick={() => props.onShare!(node)} />}
            {!node.id.startsWith("@") && <IconBtn label={isFavorite(s, node) ? t("files.unpinFromQuickAccess") : t("files.pinToQuickAccess")} icon={<Star size={16} fill={isFavorite(s, node) ? "currentColor" : "none"} />} on={isFavorite(s, node)} onClick={() => props.onFavorite(node)} />}
            <IconBtn label={t("common.download")} icon={<Download size={16} />} onClick={() => props.onDownload([node])} />
            <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => props.onMenu(e.currentTarget, node)} />
          </>
        }
        expand={node.kind === "file" ? { label: t("files.fullView"), shortcut: "Enter", icon: <Expand size={16} />, onClick: () => props.onFull(node) } : undefined}
        close={{ label: t("files.closePreview"), onClick: props.onClose }}
      />
      <div className="app-peek-body fx-peek-body">
        <div className="fx-peek-content" onDoubleClick={() => node.kind === "file" && node.content?.type !== "text" && !textSelected() && props.onFull(node)}>
          <ContentView node={node} />
        </div>
        <NodeProps s={s} node={node} onOpenFolder={props.onOpenFolder} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Vollansicht (angedockt über der Ansicht)

export function FullView(props: { nodes: FileNode[]; index: number; onIndex: (i: number) => void; onClose: () => void; onDownload: (n: FileNode[]) => void; onMenu: (el: HTMLElement, n: FileNode) => void; onOpenFolder: (n: FileNode) => void; /** Fundstellen-Leiste der Inhaltssuche */ find?: ReactNode }) {
  const s = useAppState();
  const mobile = useMobile();
  const node = props.nodes[props.index];
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Fokus hinein, beim Schließen zurück auf die Datei bzw. den Knopf, von dem aus sie geöffnet wurde
    const prev = focusToRestore();
    ref.current?.focus();
    return () => {
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!node) props.onClose();
  }, [node, props]);
  if (!node) return null;
  const go = (d: number) => {
    const n = props.nodes.length;
    if (n > 1) props.onIndex((props.index + d + n) % n);
  };
  return (
    <div
      ref={ref}
      className="fx-full"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={node.name}
      onKeyDown={(e) => {
        // Tab bleibt in der Vollansicht (nicht in die Liste dahinter)
        if (e.key === "Tab" && !overlayOpen()) return void trapTab(e.nativeEvent, ref.current);
        if ((e.target as HTMLElement).closest("textarea, input, [contenteditable='true']")) return;
        // Leertaste schließt wie im Explorer – aber nur die Ansicht selbst, auf einem Knopf löst sie den Knopf aus
        if (e.key === "Escape" || (e.key === " " && e.target === e.currentTarget)) props.onClose();
        // Umschalt+Pfeil erweitert eine Textmarkierung (#176), blättert nicht
        else if (e.key === "ArrowRight" && !e.shiftKey) go(1);
        else if (e.key === "ArrowLeft" && !e.shiftKey) go(-1);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <PopupHead
        className="app-toolbar fx-full-bar"
        back={mobile && <DetailBack shortcut="Esc" icon={<ChevronLeft size={18} />} onBack={props.onClose} />}
        title={
          <>
            <FileIcon node={node} />
            <span className="app-ellipsis fx-full-name">{node.name}</span>
          </>
        }
        nav={
          props.nodes.length > 1 && (
            <>
              <span className="app-muted app-num fx-full-count">
                {props.index + 1} / {props.nodes.length}
              </span>
              <IconBtn label={t("common.previous")} shortcut="←" icon={<ChevronLeft size={16} />} onClick={() => go(-1)} />
              <IconBtn label={t("common.next2")} shortcut="→" icon={<ChevronRight size={16} />} onClick={() => go(1)} />
            </>
          )
        }
        actions={
          <>
            <IconBtn label={t("common.download")} icon={<Download size={16} />} onClick={() => props.onDownload([node])} />
            <IconBtn label={t("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => props.onMenu(e.currentTarget, node)} />
          </>
        }
        close={mobile ? undefined : { shortcut: "Esc", onClick: props.onClose }}
      />
      {props.find}
      <div className="fx-full-body">
        <ContentView key={node.id} node={node} full />
      </div>
      {mobile && (
        <div className="fx-full-props">
          <NodeProps s={s} node={node} onOpenFolder={props.onOpenFolder} />
        </div>
      )}
    </div>
  );
}
