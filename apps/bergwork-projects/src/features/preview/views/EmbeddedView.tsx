// Vorschaubilder: aus der Datei selbst (PPTX, ODF, iWork, DWG, RAW, PSD, EPS, SketchUp, EPUB-Umschlag), von Windows
// (installierte Handler, Hilfsprozess) oder aus Microsoft 365. Je Datei und Stand auf der Platte gemerkt.

import { platform } from "../../../platform";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import type { EmbeddedImage } from "../embedded";
import { extOfName } from "../formats";
import { inWorker } from "../run";
import { onDisk } from "../cache";
import { graphThumbUrl } from "../graph";
import type { PreviewSource } from "../source";
import { InfoList, Loading, RgbaCanvas, useAsync, useFailOn, useObjectUrl } from "./common";

type Shown = { kind: "url"; url: string } | { kind: "image"; img: EmbeddedImage & { title?: string; author?: string } };


type Img = EmbeddedImage & { title?: string; author?: string };
const DIRECT = new Set(["image/jpeg", "image/png", "image/bmp"]);

/** Eingebettetes Bild lesen (Worker); JPEG/PNG/BMP je Datei und Stand auf der Platte gemerkt (große RAW nicht neu lesen) */
async function embedded(src: PreviewSource, signal: AbortSignal): Promise<Shown | null> {
  const ext = extOfName(src.name);
  let fresh: Img | null = null;
  const extract = async () => {
    const bytes = await src.bytes();
    if (!bytes) return null;
    return inWorker<Img | null>({ task: "embedded", ext }, bytes, signal);
  };
  if (ext === "epub") fresh = await extract();
  else {
    const blob = await onDisk<Blob>("embedded", src.key, async () => {
      fresh = await extract();
      return fresh && DIRECT.has(fresh.mime) ? new Blob([fresh.data as BlobPart], { type: fresh.mime }) : null;
    });
    if (!fresh && blob) return { kind: "image", img: { mime: blob.type as EmbeddedImage["mime"], data: new Uint8Array(await blob.arrayBuffer()), from: "raw" } };
  }
  return fresh ? { kind: "image", img: fresh } : null;
}

/** Windows-Vorschaubild: Pfad der Datei bzw. Zwischendatei für Anhänge */
async function windowsImage(src: PreviewSource): Promise<Shown | null> {
  const api = platform.files?.preview;
  if (!api) return null;
  const blob = await onDisk<Blob>("shell", src.key, async () => {
    let path = src.localPath;
    if (!path) {
      const bytes = await src.bytes();
      if (!bytes) return null;
      path = await api.tempFile(src.name, bytes);
    }
    const png = await api.shellImage(path, 1024);
    return png ? new Blob([png as BlobPart], { type: "image/png" }) : null;
  });
  return blob ? { kind: "image", img: { mime: "image/png", data: new Uint8Array(await blob.arrayBuffer()), from: "office" } } : null;
}

function load(src: PreviewSource, stage: "embedded" | "windows" | "m365", signal: AbortSignal): Promise<Shown | null> {
  if (stage === "windows") return windowsImage(src);
  if (stage === "m365") return graphThumbUrl(src).then((url) => (url ? { kind: "url", url } : null));
  return embedded(src, signal);
}

export function StageImage({ source, stage, full, fail }: { source: PreviewSource; stage: "embedded" | "windows" | "m365"; full?: boolean; fail: () => void }) {
  const r = useAsync(`${source.key}:${stage}`, (signal) => load(source, stage, signal));
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  return <Shown shown={r.value} name={source.name} full={full} />;
}

/** Eigene Darstellung der Arten „embedded“ und „epub“: das eingebettete Bild (EPUB mit Titel/Autor) */
export default function EmbeddedView({ source, full, fail }: ViewProps) {
  const r = useAsync(`${source.key}:embedded`, (signal) => embedded(source, signal));
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const img = r.value.kind === "image" ? r.value.img : null;
  return (
    <div className="pv-stack">
      <Shown shown={r.value} name={source.name} full={full} />
      {img?.title && <InfoList rows={[["title", img.title], ...(img.author ? [["author", img.author] as [string, string]] : [])]} />}
    </div>
  );
}

function Shown({ shown, name, full }: { shown: Shown; name: string; full?: boolean }) {
  if (shown.kind === "url") return <img className={`pv-img${full ? " is-full" : ""}`} src={shown.url} alt={name} draggable={false} />;
  return <ImageBytes img={shown.img} name={name} full={full} />;
}

export function ImageBytes({ img, name, full }: { img: EmbeddedImage; name: string; full?: boolean }) {
  const direct = img.mime === "image/jpeg" || img.mime === "image/png" || img.mime === "image/bmp";
  const url = useObjectUrl(direct ? img.data : null, img.mime);
  const tiff = useAsync(img.mime === "image/tiff" ? `tiff:${img.data.length}:${img.data[100] ?? 0}` : "", async (signal) => (img.mime === "image/tiff" ? inWorker<{ rgba: Uint8ClampedArray; width: number; height: number }>({ task: "tiff" }, img.data, signal) : null));
  if (img.mime === "image/x-rgba" && img.width && img.height) return <RgbaCanvas rgba={img.data} width={img.width} height={img.height} full={full} label={name} />;
  if (img.mime === "image/tiff") return tiff.state === "ok" && tiff.value ? <RgbaCanvas rgba={tiff.value.rgba} width={tiff.value.width} height={tiff.value.height} full={full} label={name} /> : <Loading />;
  return url ? <img className={`pv-img${full ? " is-full" : ""}`} src={url} alt={name} draggable={false} /> : <Loading />;
}
