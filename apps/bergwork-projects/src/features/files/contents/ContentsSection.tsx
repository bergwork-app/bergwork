// Abschnitt „In Inhalten“ unter den Namenstreffern (Konzept Suche: Slack-Zähler am Umschalter, VS-Code-Fundzeilen als
// Mini-Vorschau, Acrobat-Sprung in der großen Vorschau). Je Datei: Name, Ort, Herkunft (Lokal / Microsoft 365 /
// Texterkennung), die ersten Fundzeilen mit markiertem Begriff und „S. 3, Z. 14“, weitere aufklappbar. Klick auf eine
// Zeile öffnet die große Vorschau an dieser Stelle. Stand des Index und der Microsoft-Suche nur als Tooltip am Kopf
// (Rückmeldung 21.11.: keine Erklärzeilen in der Oberfläche).

import { useEffect, useState } from "react";
import type { State } from "../../../domain/types";
import { rootById, rootLabel } from "../../../domain/files";
import type { ContentSpot, FulltextStatus } from "../../../platform/types";
import { fileIndex } from "../../../platform/fileindex";
import { CloudOff } from "../../../ui/icons";
import { fmtBytes } from "../../../i18n/format";
import { FileIcon } from "../previews";
import { t as tr } from "../../../i18n";
import "../../../i18n/suche";
import type { ContentHit, ContentResult } from "./engine";

/** „S. 3, Z. 14“ (bzw. Folie/Blatt) */
export function spotAt(hit: Pick<ContentHit, "unit">, spot: ContentSpot): string {
  const parts: string[] = [];
  if (spot.page) parts.push(tr(hit.unit === "slide" ? "suche.slide" : hit.unit === "sheet" ? "suche.sheet" : "suche.page", { n: spot.page }));
  if (spot.line) parts.push(tr("suche.line", { n: spot.line }));
  return parts.join(", ");
}

/** Zeile mit markierten Teilen (ungerade Teile sind Treffer) */
export function SpotText({ parts }: { parts: string[] }) {
  return (
    <span className="fx-cspot-text">
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
    </span>
  );
}

function Badge({ hit }: { hit: ContentHit }) {
  if (hit.ocr) return <span className="fx-cbadge is-ocr" data-tip={tr("suche.ocrTip")}>{tr("suche.badgeOcr")}</span>;
  if (hit.source === "m365") return <span className="fx-cbadge is-m365" data-tip={tr("suche.m365Tip")}>{tr("suche.badgeM365")}</span>;
  // Zustand (Web-Vorschau, Handy): kein Abzeichen – nichts wurde auf diesem Gerät gelesen
  if (hit.source === "state") return null;
  return <span className="fx-cbadge" data-tip={tr("suche.localTip")}>{tr("suche.badgeLocal")}</span>;
}

/** Ort: Ablage › Ordner (ohne Dateinamen) */
function where(s: State, hit: ContentHit): string {
  const root = hit.rootId ? rootById(s, hit.rootId) : undefined;
  const folder = hit.rel?.split("/").slice(0, -1).join(" › ") ?? "";
  if (root) return [rootLabel(s, root), folder].filter(Boolean).join(" › ");
  try {
    return decodeURIComponent(new URL(hit.webUrl ?? "").pathname).split("/").slice(-3, -1).join(" › ");
  } catch {
    return "";
  }
}

const COLLAPSED = 2;

function HitRow({ s, hit, onOpen }: { s: State; hit: ContentHit; onOpen: (hit: ContentHit, spot: number) => void }) {
  const [open, setOpen] = useState(false);
  const shown = open ? hit.spots : hit.spots.slice(0, COLLAPSED);
  const folded = hit.spots.length - shown.length;
  return (
    <div className="fx-chit" data-key={hit.key}>
      <button type="button" className="fx-chit-head" onClick={() => onOpen(hit, 0)}>
        <FileIcon node={{ kind: "file", name: hit.name }} size={16} />
        <span className="fx-chit-name app-ellipsis">{hit.name}</span>
        <span className="fx-chit-where app-muted app-ellipsis">{where(s, hit)}</span>
        <Badge hit={hit} />
      </button>
      {shown.length > 0 && (
        <div className="fx-cspots">
          {shown.map((spot, i) => (
            <button type="button" key={i} className="fx-cspot" onClick={() => onOpen(hit, i)}>
              {spotAt(hit, spot) && <span className="fx-cspot-at app-num">{spotAt(hit, spot)}</span>}
              <SpotText parts={spot.parts} />
            </button>
          ))}
        </div>
      )}
      <span className="fx-cmore">
        {folded > 0 && (
          <button type="button" className="app-link" onClick={() => setOpen(true)}>
            {tr("suche.moreSpots", { count: folded + hit.more })}
          </button>
        )}
        {!folded && hit.more > 0 && (
          <button type="button" className="app-link" data-tip={tr("suche.moreInPreview")} onClick={() => onOpen(hit, hit.spots.length - 1)}>
            {tr("suche.moreSpots", { count: hit.more })}
          </button>
        )}
        {open && (
          <button type="button" className="app-link" onClick={() => setOpen(false)}>
            {tr("suche.fewerSpots")}
          </button>
        )}
      </span>
    </div>
  );
}

/** Stand des Index auf diesem Gerät (Desktop) als Tooltip-Text: gelesen, offen, Texterkennung, Pause, Platz */
function useIndexStatus(): string | null {
  const [st, setSt] = useState<FulltextStatus | null>(null);
  useEffect(() => {
    const api = fileIndex();
    if (!api) return;
    let live = true;
    // still: Inhaltssuche nicht verfügbar: es bleiben die Namenstreffer
    const load = () => void api.fulltextStatus().then((x) => live && setSt(x)).catch(() => undefined);
    load();
    const timer = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  if (!st) return null;
  if (!st.enabled) return tr("suche.indexOff");
  const parts = [tr("suche.statusDone", { count: st.documents, size: fmtBytes(st.bytes ?? 0) })];
  if (st.pending) parts.push(tr("suche.statusReading", { count: st.pending }));
  if (st.ocrPending) parts.push(tr("suche.statusOcr", { count: st.ocrPending }));
  if (st.paused) parts.push(tr(st.paused === "battery" ? "suche.pausedBattery" : st.paused === "fullscreen" ? "suche.pausedFullscreen" : "suche.pausedBusy"));
  if (st.pdf === false) parts.push(tr("suche.pdfMissing"));
  if (st.ocrMissing) parts.push(tr("suche.ocrMissing"));
  return parts.join(". ");
}

export function ContentsSection({ s, result, onOpen }: { s: State; result: ContentResult; onOpen: (hit: ContentHit, spot: number) => void }) {
  const status = useIndexStatus();
  const tip = [result.loading ? tr(result.hits.length ? "suche.m365Searching" : "suche.searching") : null, result.m365 === "failed" ? tr("suche.m365Failed") : null, status].filter(Boolean).join(". ");
  return (
    <section className="fx-contents" aria-label={tr("suche.inContents")}>
      <header className="fx-section-head" data-tip={tip || undefined}>
        <span>{tr("suche.inContents")}</span>
        <span className="app-muted app-num">{result.capped ? `${result.total}+` : result.total}</span>
        {result.loading && <span className="fx-ctoggle-busy" aria-hidden />}
        {result.m365 === "failed" && <CloudOff size={13} className="app-muted" aria-label={tr("suche.m365Failed")} />}
      </header>
      {result.hits.map((h) => (
        <HitRow key={h.key} s={s} hit={h} onOpen={onOpen} />
      ))}
      {!result.loading && !result.hits.length && <div className="fx-contents-empty app-muted">{tr("suche.noContents")}</div>}
    </section>
  );
}
