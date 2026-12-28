// PDF im eingebauten Betrachter (WebView2/WebKit); bis er geladen hat, steht das gemerkte Seitenbild davor
// (LocalContent.tsx PdfFrame, Rückmeldung 20.11.: PDF fiel als langsam auf). Illustrator-Dateien (.ai) sind seit CS meist
// PDF-kompatibel – ohne PDF-Kopf geht es zur nächsten Stufe.

import type { ViewProps } from "../FilePreview";
import { PdfFrame } from "../../files/LocalContent";
import { Loading, useAsync, useFailOn, useObjectUrl } from "./common";
import { useSourceUrl } from "./ImageView";
import { headOf } from "../source";

export default function PdfView({ source, full, fail }: ViewProps) {
  const isAi = /\.ai$/i.test(source.name);
  return isAi ? <AiView source={source} full={full} fail={fail} /> : <Pdf source={source} full={full} fail={fail} />;
}

function Pdf({ source, full, fail }: Pick<ViewProps, "source" | "full" | "fail">) {
  const url = useSourceUrl(source, "application/pdf");
  useFailOn(url === null, fail);
  if (!url) return <Loading />;
  if (source.node) return <PdfFrame node={source.node} url={url} full={full} />;
  return <iframe className={`fx-pdf${full ? " is-full" : ""}`} src={url} title={source.name} />;
}

function AiView({ source, full, fail }: Pick<ViewProps, "source" | "full" | "fail">) {
  const r = useAsync(source.key, async () => {
    const head = await headOf(source, 8);
    if (!head || String.fromCharCode(...head.subarray(0, 5)) !== "%PDF-") return null;
    return source.bytes();
  });
  const url = useObjectUrl(r.state === "ok" ? r.value : null, "application/pdf");
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (!url) return <Loading />;
  return <iframe className={`fx-pdf${full ? " is-full" : ""}`} src={url} title={source.name} />;
}
