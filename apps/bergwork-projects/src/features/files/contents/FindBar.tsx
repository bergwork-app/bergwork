// Fundstellen-Leiste in der großen Vorschau (wie Acrobat/Outlook): „2 von 6 · S. 3 · Z. 14“, die Zeilen um die Stelle
// mit Markierung, F3 / Umschalt+F3 springen weiter. PDFs blättern dazu auf die Seite. Den Text liefert der lokale Index
// (alle Formate, auch Scans); Treffer aus Microsoft 365 zeigen ihren Ausschnitt.

import { usePaneGate } from "../../../store/nav";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "../../../ui/icons";
import { IconBtn } from "../../../ui/primitives";
import { fileIndex } from "../../../platform/fileindex";
import { getState } from "../../../store/store";
import type { PageText } from "../../../platform/types";
import { openAppLink } from "../../m365/OpenIn";
import { t as tr } from "../../../i18n";
import "../../../i18n/suche";
import { fold, type ContentHit } from "./engine";
import { SpotText, spotAt } from "./ContentsSection";
import { setPdfPage } from "./jump";

/** Zeilen um `line` (1-basiert), markiert sind die Wörter, die die Fundstelle markiert */
export function contextLines(text: string, line: number, marks: string[], around = 1): { line: number; parts: string[] }[] {
  const lines = text.split("\n");
  const wanted = new Set(marks.map((m) => fold(m)));
  const out: { line: number; parts: string[] }[] = [];
  for (let n = Math.max(1, line - around); n <= Math.min(lines.length, line + around); n += 1) {
    const raw = (lines[n - 1] ?? "").replace(/\s+/g, " ").trim();
    const parts: string[] = [];
    let at = 0;
    const re = /[\p{L}\p{N}]+(?:[.,]\d+)*/gu;
    for (let m = re.exec(raw); m; m = re.exec(raw)) {
      if (!wanted.has(fold(m[0]))) continue;
      parts.push(raw.slice(at, m.index), m[0]);
      at = m.index + m[0].length;
    }
    parts.push(raw.slice(at));
    out.push({ line: n, parts: parts.map((p) => (p.length > 220 ? `${p.slice(0, 220)}…` : p)) });
  }
  return out;
}

export function FindBar({ nodeId, hit, spot, onSpot }: { nodeId: string; hit: ContentHit; spot: number; onSpot: (i: number) => void }) {
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const [pages, setPages] = useState<PageText[] | null>(null);
  useEffect(() => {
    let live = true;
    setPages(null);
    const api = fileIndex();
    if (hit.source === "local" && api && hit.rootId && hit.rel) void api.fulltextText(hit.rootId, hit.rel).then((p) => live && setPages(p)).catch(() => live && setPages([]));
    else {
      // Zustand (Web-Vorschau, Handy): Textinhalt steht schon in der App
      const node = hit.nodeId ? getState().files.find((f) => f.id === hit.nodeId) : undefined;
      setPages(node?.content?.type === "text" ? [{ text: node.content.text }] : []);
    }
    return () => {
      live = false;
    };
  }, [hit.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = hit.spots.length;
  const cur = hit.spots[Math.min(spot, count - 1)];
  // PDF: auf die Seite blättern
  useEffect(() => {
    if (cur?.page && hit.unit === "page") setPdfPage(nodeId, cur.page);
    return () => setPdfPage(nodeId, null);
  }, [nodeId, cur?.page, hit.unit]);
  // F3 / Umschalt+F3
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if (e.key !== "F3" || count < 2) return;
      e.preventDefault();
      onSpot((spot + (e.shiftKey ? count - 1 : 1)) % count);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spot, count, onSpot]);
  const context = useMemo(() => {
    if (!cur?.line || !pages) return null;
    const page = pages.filter((p) => (p.page ?? 0) === (cur.page ?? 0) && !!p.ocr === !!cur.ocr)[0] ?? pages.find((p) => (p.page ?? 0) === (cur.page ?? 0));
    if (!page) return null;
    return contextLines(page.text, cur.line, cur.parts.filter((_, i) => i % 2 === 1));
  }, [pages, cur]);
  if (!cur) return null;
  return (
    <div className="fx-find" role="region" aria-label={tr("suche.matches")}>
      <div className="fx-find-bar">
        <span className="fx-find-title">{tr("suche.matches")}</span>
        <span className="app-muted app-num">{tr("suche.matchOf", { n: Math.min(spot, count - 1) + 1, count })}</span>
        {spotAt(hit, cur) && <span className="fx-cspot-at app-num">{spotAt(hit, cur)}</span>}
        {cur.ocr && <span className="fx-cbadge is-ocr" data-tip={tr("suche.ocrTip")}>{tr("suche.badgeOcr")}</span>}
        <span className="app-spacer" />
        {hit.webUrl && <IconBtn label={tr("suche.openInBrowser")} icon={<ExternalLink size={15} />} onClick={() => openAppLink(hit.webUrl!)} />}
        <IconBtn label={tr("suche.prevMatch")} shortcut="⇧F3" icon={<ChevronUp size={16} />} disabled={count < 2} onClick={() => onSpot((spot + count - 1) % count)} />
        <IconBtn label={tr("suche.nextMatch")} shortcut="F3" icon={<ChevronDown size={16} />} disabled={count < 2} onClick={() => onSpot((spot + 1) % count)} />
      </div>
      <div className="fx-find-lines">
        {context ? (
          context.map((l) => (
            <div key={l.line} className={`fx-find-line${l.line === cur.line ? " is-current" : ""}`}>
              <span className="fx-find-no app-num app-muted">{l.line}</span>
              <SpotText parts={l.parts} />
            </div>
          ))
        ) : (
          <div className="fx-find-line is-current">
            <SpotText parts={cur.parts} />
          </div>
        )}
      </div>
    </div>
  );
}
