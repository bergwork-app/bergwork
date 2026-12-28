// Termine (.ics) und Kontakte (.vcf) als Karte – dieselben Karten wie bei Mail-Anhängen (features/mail/AttachmentCards).

import type { ViewProps } from "../FilePreview";
import { IcsCard, VcfCard } from "../../mail/AttachmentCards";
import { Loading, decodeText, useAsync, useFailOn } from "./common";

export default function CardView({ source, kind, fail }: ViewProps) {
  const r = useAsync(source.key, async () => {
    const bytes = await source.bytes();
    return bytes ? decodeText(bytes) : null;
  });
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const content = { type: "text" as const, text: r.value };
  return <div className="pv-card">{kind === "ics" ? <IcsCard content={content} /> : <VcfCard content={content} />}</div>;
}
