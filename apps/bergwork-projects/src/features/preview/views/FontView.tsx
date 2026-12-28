// Schriften (TTF/OTF/WOFF/WOFF2): Schrift aus den Bytes laden (FontFace, keine Adresse nötig) und Muster zeigen.

import { useEffect, useState } from "react";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { Loading, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

let seq = 0;
// i18n-ignore (Zeichensatz-Muster, kein UI-Text)
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ ÄÖÜ\nabcdefghijklmnopqrstuvwxyz äöüß\n0123456789 €&@?!";

export default function FontView({ source, fail }: ViewProps) {
  const r = useAsync(source.key, async () => {
    const bytes = await source.bytes();
    if (!bytes) return null;
    const family = `bw-vorschau-${(seq += 1)}`;
    const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer);
    await face.load();
    document.fonts.add(face);
    return { family, face };
  });
  const [sample, setSample] = useState("");
  useEffect(() => () => void (r.state === "ok" && r.value && document.fonts.delete(r.value.face)), [r]);
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const family = r.value.family;
  const text = sample || t("vorschau.fontSample");
  return (
    <div className="pv-font" style={{ fontFamily: `"${family}"` }}>
      <input className="pv-font-input app-input" value={sample} placeholder={t("vorschau.fontSample")} onChange={(e) => setSample(e.target.value)} aria-label={t("vorschau.fontSampleLabel")} style={{ fontFamily: "var(--ui-font)" }} />
      {/* i18n-ignore (Zeichensatz-Muster, kein UI-Text) */}
      <div className="pv-font-abc">{ALPHABET}</div>
      {[48, 32, 24, 16, 12].map((size) => (
        <div key={size} className="pv-font-line" style={{ fontSize: size }}>
          <span className="pv-font-size">{size}</span>
          {text}
        </div>
      ))}
    </div>
  );
}
