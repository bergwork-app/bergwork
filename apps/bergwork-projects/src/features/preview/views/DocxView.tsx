// Word-Dokumente (DOCX/DOCM/DOTX) in eigener Darstellung: docx-preview (Apache-2.0) baut Seiten aus dem XML, nah am
// Layout (nicht pixelgenau – dafür gibt es die Microsoft-Ansicht auf Klick). Das Ergebnis läuft durch DOMPurify und
// steht in einem abgeschotteten Rahmen ohne Skripte; Bilder als data:-URLs.

import { useEffect, useRef, useState } from "react";
import type { ViewProps } from "../FilePreview";
import { remember } from "../cache";
import { Loading, useAsync, useFailOn } from "./common";

/** DOCX → eigenständiges, bereinigtes HTML-Dokument (Stil + Seiten) */
export async function docxDocument(bytes: Uint8Array): Promise<string> {
  const [{ renderAsync }, { default: DOMPurify }] = await Promise.all([import("docx-preview"), import("dompurify")]);
  const host = document.createElement("div");
  const styles = document.createElement("div");
  await renderAsync(bytes, host, styles, {
    className: "docx",
    inWrapper: true,
    ignoreWidth: false,
    ignoreHeight: false,
    breakPages: true,
    useBase64URL: true,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    experimental: false,
  });
  const purify = DOMPurify();
  const clean = (html: string) => purify.sanitize(html, { ADD_TAGS: ["style", "section", "article", "header", "footer"], ADD_ATTR: ["style", "class"], FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "link", "meta", "base"], WHOLE_DOCUMENT: false, ALLOWED_URI_REGEXP: /^(?:data:image\/|#)/i });
  const css = [...styles.querySelectorAll("style"), ...host.querySelectorAll("style")].map((s) => s.textContent ?? "").join("\n").replace(/@import[^;]+;/g, "").replace(/url\((?!["']?data:)[^)]*\)/g, "none");
  host.querySelectorAll("style").forEach((s) => s.remove());
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"><style>html,body{margin:0;background:#e9e8e4}.docx-wrapper{background:#e9e8e4!important;padding:16px!important}.docx-wrapper>section.docx{box-shadow:0 1px 3px rgba(0,0,0,.18)!important;margin-bottom:16px!important}</style><style>${css}</style></head><body>${clean(host.innerHTML)}</body></html>`;
}

export default function DocxView({ source, full, fail }: ViewProps) {
  const r = useAsync(source.key, () =>
    remember(`docx|${source.key}`, async () => {
      const bytes = await source.bytes();
      return bytes ? docxDocument(bytes) : null;
    }),
  );
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  return <SandboxDoc html={r.value} title={source.name} full={full} />;
}

/** HTML im Rahmen ohne Skripte; Höhe in der Seitenleiste fest, in der Vollansicht füllend */
export function SandboxDoc({ html, title, full }: { html: string; title: string; full?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    // schmale Seitenleiste: Seiten auf die Breite verkleinern
    const f = ref.current;
    if (!f) return;
    const fit = () => {
      const page = f.contentDocument?.querySelector<HTMLElement>("section.docx");
      const w = page?.offsetWidth ?? 0;
      const avail = f.clientWidth - 32;
      setZoom(w > avail && w > 0 ? Math.max(0.3, avail / w) : 1);
    };
    f.addEventListener("load", fit);
    const ro = new ResizeObserver(fit);
    ro.observe(f);
    return () => {
      f.removeEventListener("load", fit);
      ro.disconnect();
    };
  }, [html]);
  useEffect(() => {
    const body = ref.current?.contentDocument?.body;
    if (body) body.style.zoom = String(zoom);
  }, [zoom]);
  return <iframe ref={ref} className={`pv-doc${full ? " is-full" : ""}`} sandbox="allow-same-origin" srcDoc={html} title={title} referrerPolicy="no-referrer" />;
}
