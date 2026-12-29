// ZIP im Dateien-Reiter: Archiv lesen (zwischengespeichert), komprimieren, entpacken (über `importPrepared`, also
// dieselben Dateifunktionen wie beim Hochladen) und die Inhaltsliste in der Vorschau.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, FolderOpen, PackageOpen } from "../../ui/icons";
import type { FileNode, ID, State } from "../../domain/types";
import { categoryOf, createFile, extOf, isTextLike, mimeFor, zipEntries, type Target } from "../../domain/files";
import { storedBytes, storedContent } from "../../domain/stored-content";
import { zipBuild, zipExtract, zipListing, zipNameFor, zipStats, type ZipEntry } from "../../domain/files-zip";
import { deleteBlobs, getBlob, putBlob } from "../../domain/blobs";
import { mutate, useAppState } from "../../store/store";
import { Btn, fmtSize, IconBtn } from "../../ui/primitives";
import { FileIcon } from "./previews";
import { fileBlob } from "./download";
import type { Prepared } from "./upload";
import { t } from "../../i18n";

export const isZip = (n: Pick<FileNode, "kind" | "name">) => n.kind === "file" && extOf(n.name) === "zip";

/** Virtuelle Knoten im geöffneten Archiv: `@zip:<Datei-ID>:<Pfad>` */
export const ZIP_PREFIX = "@zip:";
export const zipNodeId = (fileId: ID, path: string) => `${ZIP_PREFIX}${fileId}:${path}`;
export function parseZipNodeId(id: ID): { fileId: ID; path: string } | null {
  if (!id.startsWith(ZIP_PREFIX)) return null;
  const rest = id.slice(ZIP_PREFIX.length);
  const i = rest.indexOf(":");
  return i < 0 ? null : { fileId: rest.slice(0, i), path: rest.slice(i + 1) };
}

// ---------------------------------------------------------------- Lesen

const cache = new Map<string, Promise<{ bytes: Uint8Array; entries: ZipEntry[] } | null>>();

/** Bytes und Inhaltsverzeichnis eines Archivs (je Inhalt nur einmal gelesen) */
export function readZip(node: FileNode): Promise<{ bytes: Uint8Array; entries: ZipEntry[] } | null> {
  const c = node.content;
  const key = c?.type === "blob" ? c.key : `${node.id}:${node.modifiedAt}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = (async () => {
      if (c?.type !== "blob") return null;
      const blob = await getBlob(c.key);
      if (!blob) return null;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      try {
        return { bytes, entries: zipListing(bytes) };
      } catch {
        return null;
      }
    })();
    cache.set(key, hit);
  }
  return hit;
}

/** undefined = lädt, null = kein lesbares Archiv */
export function useZip(node: FileNode | undefined, versuch = 0): { bytes: Uint8Array; entries: ZipEntry[] } | null | undefined {
  const [state, setState] = useState<{ key: string; value: { bytes: Uint8Array; entries: ZipEntry[] } | null } | null>(null);
  const key = node ? `${versuch}:${node.id}:${node.content?.type === "blob" ? node.content.key : node.modifiedAt}` : "";
  useEffect(() => {
    if (!node) return;
    let alive = true;
    void readZip(node).then((value) => alive && setState({ key, value }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!node) return null;
  return state?.key === key ? state.value : undefined;
}

/** Virtuelle Dateiknoten für die Einträge eines Archivordners (nur lesend) */
export function zipNodes(zip: FileNode, entries: ZipEntry[], list: ZipEntry[]): FileNode[] {
  return list.map((e) => ({
    id: zipNodeId(zip.id, e.path),
    rootId: zip.rootId,
    parentId: null,
    name: e.name,
    kind: e.folder ? "folder" : "file",
    mime: e.folder ? undefined : mimeFor(e.name),
    size: e.folder ? zipStats(entries, e.path).size : e.size,
    createdAt: zip.createdAt,
    modifiedAt: zip.modifiedAt,
    modifiedBy: zip.modifiedBy,
  }));
}

// ---------------------------------------------------------------- Schreiben

/** Auswahl als ZIP in `target` ablegen; liefert die ID des Archivs */
export async function compressNodes(s: State, nodes: FileNode[], target: Target, folderName: string | null): Promise<ID> {
  const files: { path: string; data: Uint8Array }[] = [];
  for (const { path, node } of zipEntries(s, nodes)) {
    if (path.endsWith("/")) {
      files.push({ path, data: new Uint8Array() });
      continue;
    }
    const { blob, name } = await fileBlob(node);
    files.push({ path: path.slice(0, path.length - node.name.length) + name, data: new Uint8Array(await blob.arrayBuffer()) });
  }
  const zipped = zipBuild(files);
  const key = await putBlob(new Blob([zipped as BlobPart], { type: "application/zip" }));
  let id = "";
  mutate(nodes.length === 1 ? t("files.compressed", { name: nodes[0]!.name }) : t("files.itemsCompressed", { count: nodes.length }), (d) => {
    const name = zipNameFor(d, target.rootId, target.parentId, nodes.map((n) => ({ name: n.name, folder: n.kind === "folder" })), folderName);
    id = createFile(d, { rootId: target.rootId, parentId: target.parentId, name, content: { type: "blob", key }, size: zipped.length, mime: "application/zip" }).id;
  });
  return id;
}

/**
 * Einträge als vorbereitete Inhalte für `importPrepared`: Text bis 1 MB bleibt bearbeitbar, alles andere als Blob.
 * `into` legt alles in einen neuen Ordner dieses Namens.
 */
export async function zipPrepared(bytes: Uint8Array, opts: { paths?: string[]; strip?: string; into?: string } = {}): Promise<Prepared[]> {
  const out: Prepared[] = [];
  const modified = new Date().toISOString();
  for (const { path, data } of zipExtract(bytes, opts.paths, opts.strip)) {
    const full = opts.into ? `${opts.into}/${path}` : path;
    if (path.endsWith("/")) {
      out.push({ path: full, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });
      continue;
    }
    const name = path.split("/").pop()!;
    const mime = mimeFor(name);
    // Entpacken: Bytes unverändert (windows-1252, UTF-16, BOM bleiben Rohdaten; domain/stored-content.ts)
    const content: Prepared["content"] = await storedBytes(data, isTextLike(name, mime), mime);
    out.push({ path: full, name, size: data.length, mime, modified, content });
  }
  if (opts.into && !out.length) out.push({ path: `${opts.into}/`, name: "", size: 0, mime: "", modified: "", content: { type: "text", text: "" } });
  return out;
}

/** Eine Datei aus dem Archiv als Blob (Vorschau, Herunterladen) */
export function zipFileBlob(bytes: Uint8Array, path: string): Blob | null {
  const hit = zipExtract(bytes, [path])[0];
  return hit ? new Blob([hit.data as BlobPart], { type: mimeFor(path) }) : null;
}

// ---------------------------------------------------------------- Vorschau

export interface ZipActions {
  open: (zip: FileNode, dir?: string) => void;
  extract: (zip: FileNode, paths?: string[]) => void;
  download: (zip: FileNode, path: string) => void;
}
export const ZipActionsContext = createContext<ZipActions | null>(null);

/** Inhaltsliste eines Archivs: Name, Größe, Ordner; Einzeldatei extrahieren, alles entpacken, wie Ordner öffnen */
export function ZipContent({ node, full }: { node: FileNode; full?: boolean }) {
  const zip = useZip(node);
  const actions = useContext(ZipActionsContext);
  const files = useMemo(() => (zip ? zip.entries.filter((e) => !e.folder) : []), [zip]);
  if (zip === undefined) return <div className="fx-noprev" />;
  if (zip === null)
    return (
      <div className="fx-noprev">
        <FileIcon node={node} size={44} />
        <span className="app-muted">{t("files.canTReadArchive")}</span>
      </div>
    );
  const st = zipStats(zip.entries);
  return (
    <div className={`fx-zip${full ? " is-full" : ""}`}>
      <div className="fx-zip-head">
        <span className="app-secondary app-num">
          {st.files} {st.files === 1 ? t("common.file") : t("common.files")}
          {st.folders > 0 && t("files.folders2", { count: st.folders })} · {fmtSize(st.size)}
        </span>
        {st.size > 0 && <span className="app-muted app-num">{t("files.packed2")} {fmtSize(st.packed)}</span>}
        <span className="app-spacer" />
        {actions && (
          <>
            <Btn variant="ghost" icon={<FolderOpen size={14} />} onClick={() => actions.open(node)}>
              {t("common.open2")}
            </Btn>
            <Btn icon={<PackageOpen size={14} />} onClick={() => actions.extract(node)}>
              {t("files.extractAll")}
            </Btn>
          </>
        )}
      </div>
      <div className="fx-zip-list" role="table" aria-label={t("files.archiveContents")}>
        <div className="fx-zip-row is-head" role="row">
          <span role="columnheader">{t("common.name")}</span>
          <span role="columnheader" className="is-num">
            {t("files.size")}
          </span>
          <span role="columnheader">{t("common.folder")}</span>
          <span />
        </div>
        {files.map((e) => {
          const dir = e.path.slice(0, e.path.length - e.name.length).replace(/\/$/, "");
          return (
            <div
              key={e.path}
              className="fx-zip-row"
              role="row"
              tabIndex={actions ? 0 : undefined}
              onDoubleClick={() => actions?.open(node, dir ? `${dir}/` : "")}
              onKeyDown={(ev) => ev.key === "Enter" && actions?.open(node, dir ? `${dir}/` : "")}
            >
              <span className="fx-zip-name" role="cell">
                <FileIcon node={{ kind: "file", name: e.name }} size={15} />
                <span className="app-ellipsis" data-tip={e.path}>
                  {e.name}
                </span>
              </span>
              <span role="cell" className="is-num app-num app-muted">
                {fmtSize(e.size)}
              </span>
              <span role="cell" className="app-muted app-ellipsis">
                {dir || "—"}
              </span>
              <span className="fx-zip-actions" role="cell">
                {actions && (
                  <>
                    <IconBtn small label={t("files.extract")} icon={<PackageOpen size={14} />} onClick={() => actions.extract(node, [e.path])} />
                    <IconBtn small label={t("common.download")} icon={<Download size={14} />} onClick={() => actions.download(node, e.path)} />
                  </>
                )}
              </span>
            </div>
          );
        })}
        {!files.length && <div className="fx-zip-empty app-muted">{t("files.emptyArchive")}</div>}
      </div>
    </div>
  );
}

/**
 * Datei in einem Archiv ansehen: Inhalt bei Bedarf auspacken und wie eine normale Datei zeigen (nur lesend).
 * `render` ist die normale Inhaltsansicht.
 */
export function ZipEntryContent({ node, render }: { node: FileNode; render: (n: FileNode) => ReactNode }) {
  const ref = parseZipNodeId(node.id);
  const zipNode = useAppStateNode(ref?.fileId);
  const zip = useZip(zipNode);
  const [loaded, setLoaded] = useState<FileNode | null>(null);
  useEffect(() => {
    if (!zip || !ref) return;
    let alive = true;
    let key: string | null = null;
    void (async () => {
      const blob = zipFileBlob(zip.bytes, ref.path);
      if (!blob || !alive) return;
      const mime = mimeFor(node.name);
      const content = await storedContent(blob, isTextLike(node.name, mime));
      if (content.type === "blob") key = content.key;
      if (alive) setLoaded({ ...node, content });
    })();
    return () => {
      alive = false;
      if (key) void deleteBlobs([key]);
    };
  }, [zip, node.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (zip === null) return <div className="fx-noprev app-muted">{t("files.canTReadArchive")}</div>;
  if (!loaded) return <div className="fx-noprev" />;
  return <>{render(loaded)}</>;
}

function useAppStateNode(id: ID | undefined): FileNode | undefined {
  const s = useAppState();
  return id ? s.files.find((f) => f.id === id) : undefined;
}

export const isZipPreview = (node: FileNode) => categoryOf(node) === "archive" && isZip(node) && node.content?.type === "blob";
