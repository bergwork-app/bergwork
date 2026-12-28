// Desktop-Vorschau für Dateien im Sync-Ordner (Nur-online-Dateien zeigt der Vorschau-Baustein features/preview):
//  - Lokale Textdateien (und Textdateien als Rohdaten, z. B. windows-1252): Inhalt bei Bedarf lesen (er steht nicht im
//    Zustand), Kodierung erkennen und bearbeitbar zeigen; Speichern behält Kodierung, BOM und Zeilenenden.

import { useEffect, useState, type ReactNode } from "react";
import type { FileNode } from "../../domain/types";
import { isTextLike, rootById } from "../../domain/files";
import { fileWebUrl } from "../../domain/m365";
import { getBlob } from "../../domain/blobs";
import { TEXT_MAX, type TextFormat } from "../../domain/stored-content";
import { getState } from "../../store/store";
import { graphThumbUrl } from "../preview/graph";
import { FileIcon } from "./previews";
import { usePdfPage } from "./contents/jump";
import { t as tr } from "../../i18n";

/** Textdatei als Rohdaten (Sync-Ordner, oder nicht verlustfrei als UTF-8 lesbar), deren Inhalt die Vorschau liest */
export const isBlobText = (node: FileNode) =>
  node.kind === "file" && node.content?.type === "blob" && node.cloud !== "online" && (node.size ?? 0) <= TEXT_MAX && isTextLike(node.name, node.mime);

/** Liest die Bytes, erkennt Kodierung/BOM/Zeilenenden (domain/text-encoding.ts) – Speichern nimmt dasselbe Format wieder */
export function BlobText({ node, render }: { node: FileNode; render: (text: string, format: TextFormat) => ReactNode }) {
  const key = node.content?.type === "blob" ? node.content.key : "";
  const [loaded, setLoaded] = useState<{ text: string; format: TextFormat } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setLoaded(undefined);
    void Promise.all([getBlob(key), import("../../domain/text-encoding")]).then(async ([b, { readEditable }]) => live && setLoaded(b ? readEditable(new Uint8Array(await b.arrayBuffer())) : null));
    return () => {
      live = false;
    };
  }, [key]);
  if (loaded === undefined) return <div className="fx-noprev" />;
  if (loaded === null) {
    return (
      <div className="fx-noprev">
        <FileIcon node={node} size={44} />
        <span className="app-muted">{tr("files.contentNoLongerAvailable")}</span>
      </div>
    );
  }
  return <>{render(loaded.text, loaded.format)}</>;
}

/**
 * Vorschaubild aus Microsoft 365 (`/shares/u!…/driveItem/thumbnails`), ohne die Datei herunterzuladen – auf der Platte
 * gemerkt je Datei und Stand (eTag bzw. Änderungszeit/Größe), damit dieselbe Datei beim nächsten Mal sofort erscheint.
 * Bis 0.1.16 stand hier statt der Bilddaten das Antwort-Objekt in der Adresse – Vorschaubilder erschienen nie.
 */
export function graphThumbnail(node: FileNode): Promise<string | null> {
  const s = getState();
  const root = rootById(s, node.rootId);
  if (!root) return Promise.resolve(null);
  const version = node.graph?.etag ?? `${node.modifiedAt}:${node.size ?? 0}`;
  return graphThumbUrl({ webUrl: node.graph?.webUrl ?? fileWebUrl(s, root, node), key: `${node.graph?.id ?? node.id}@${version}` });
}

/**
 * PDF im eingebauten Betrachter; bis er geladen hat, steht das gemerkte Seitenbild (Microsoft 365, auf der Platte
 * gemerkt) davor – Rückmeldung 20.11.: PDF-Vorschauen fielen als langsam auf.
 */
export function PdfFrame({ node, url, full }: { node: FileNode; url: string; full?: boolean }) {
  const [thumb, setThumb] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // Inhaltssuche: auf die Seite der Fundstelle blättern (eingebauter Betrachter versteht `#page=`)
  const page = usePdfPage(node.id);
  useEffect(() => {
    let live = true;
    setReady(false);
    setThumb(null);
    if (node.graph?.id || node.graph?.webUrl) void graphThumbnail(node).then((t) => live && setThumb(t));
    return () => {
      live = false;
    };
  }, [node.id, node.modifiedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`fx-pdf-wrap${full ? " is-full" : ""}`}>
      <iframe className={`fx-pdf${full ? " is-full" : ""}`} src={page ? `${url}#page=${page}` : url} title={node.name} onLoad={() => setReady(true)} />
      {!ready && thumb && <img className="fx-pdf-thumb" src={thumb} alt="" draggable={false} />}
    </div>
  );
}
