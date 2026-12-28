// Bilder, die WebView2/WebKit selbst zeigen (JPG, PNG, GIF, WebP, AVIF, BMP, ICO, SVG – SVG nur als <img>, also ohne
// Skripte). Kann der Browser es doch nicht (beschädigt, exotische Variante), geht es zur nächsten Stufe.

import { useState } from "react";
import { useBlobUrl } from "../../files/previews";
import type { ViewProps } from "../FilePreview";
import { Loading, useAsync, useFailOn, useObjectUrl } from "./common";

const MIME: Record<string, string> = { svg: "image/svg+xml", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon" };

/** Objekt-URL: Dateien der Ablage über den gemeinsamen Zwischenspeicher, sonst aus den Bytes */
export function useSourceUrl(source: ViewProps["source"], mime: string): string | null | undefined {
  const blobKey = source.node?.content?.type === "blob" && !source.onlineOnly ? source.node.content.key : undefined;
  const shared = useBlobUrl(blobKey);
  const r = useAsync(blobKey ? "" : source.key, () => (blobKey ? Promise.resolve(null) : source.bytes()));
  const own = useObjectUrl(r.state === "ok" ? r.value : null, mime);
  if (blobKey) return shared;
  if (r.state === "loading") return undefined;
  return r.state === "ok" && r.value ? own ?? undefined : null;
}

export default function ImageView({ source, full, fail }: ViewProps) {
  const ext = source.name.split(".").pop()?.toLowerCase() ?? "";
  const url = useSourceUrl(source, source.mime?.startsWith("image/") ? source.mime : MIME[ext] ?? "image/jpeg");
  const [broken, setBroken] = useState(false);
  useFailOn(url === null || broken, fail);
  if (!url) return <Loading />;
  return <img className={`pv-img${full ? " is-full" : ""}`} src={url} alt={source.name} draggable={false} onError={() => setBroken(true)} />;
}
