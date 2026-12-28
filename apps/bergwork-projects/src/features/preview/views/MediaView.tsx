// Video und Ton: was WebView2/WebKit abspielt (MP4/H.264, WebM, MOV je nach Codec, MP3, M4A, WAV, OGG, FLAC). Sonst
// nächste Stufe (Standbild von Windows bzw. Microsoft 365).

import { useState } from "react";
import type { ViewProps } from "../FilePreview";
import { Loading, useFailOn } from "./common";
import { useSourceUrl } from "./ImageView";

export default function MediaView({ source, kind, full, fail }: ViewProps) {
  const url = useSourceUrl(source, source.mime || (kind === "video" ? "video/mp4" : "audio/mpeg"));
  const [broken, setBroken] = useState(false);
  useFailOn(url === null || broken, fail);
  if (!url) return <Loading />;
  if (kind === "audio") return <audio className="pv-audio" src={url} controls onError={() => setBroken(true)} />;
  return <video className={`pv-img${full ? " is-full" : ""}`} src={url} controls onError={() => setBroken(true)} />;
}
