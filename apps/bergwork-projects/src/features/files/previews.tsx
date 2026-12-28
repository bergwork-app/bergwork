// Vorschaubilder: generierte Inhalte als SVG (Plan, Foto, Tabelle, Dokument, CAD, Punktwolke),
// hochgeladene Inhalte aus IndexedDB, Dateisymbole.

import { useEffect, useId, useState, type ReactElement } from "react";
import {
  File, FileArchive, FileAxis3d, FileCode2, FileImage, FileSpreadsheet, FileText, Folder, Mail, PenTool, ScanLine, Sheet,
} from "../../ui/icons";
import type { FileContent, FileNode } from "../../domain/types";
import { categoryOf, type FileCategory } from "../../domain/files";
import { getBlob } from "../../domain/blobs";
import { centroid, docData, fmtNum, heightColor, photoScene, planGeometry, pointCloud, ptsAttr, sheetData, wrap, type PlanGeometry } from "../../demo/generated";
import { useDemo, type Demo } from "../../demo/useDemo";
import { t } from "../../i18n";
import { listIconOf, useTypeInfo } from "./fileTypes";

type Generated = Extract<FileContent, { type: "generated" }>;

// ---------------------------------------------------------------- Symbole

const CAT_ICON: Record<FileCategory, typeof File> = {
  folder: Folder, pdf: FileText, image: FileImage, sheet: FileSpreadsheet, doc: FileText, text: FileText, csv: Sheet, cad: PenTool,
  points: ScanLine, archive: FileArchive, code: FileCode2, mail: Mail, other: File,
};

/**
 * Dateisymbol. Unter Windows (Desktop) das Symbol des Programms, mit dem die Datei geöffnet wird (Rückmeldung 20.11.:
 * es fehlt das Symbol des Programms, mit dem eine Datei geöffnet wird) – das Dateityp-Symbol des Explorers verrät es nicht
 * immer (TXT: weißes Blatt statt Editor, Windows-Test 0.1.15). Hat das Programm kein eigenes Symbol, das
 * Dateityp-Symbol; ohne zugeordnetes Programm das eigene Symbol je Dateiart. Mit `opensWith` zusätzlich der Hinweis
 * „Öffnet mit: …“. Große Ansichten (Kacheln) behalten das eigene Symbol (Windows liefert 32 px).
 */
export function FileIcon({ node, size = 16, opensWith }: { node: Pick<FileNode, "kind" | "name" | "mime">; size?: number; opensWith?: boolean }) {
  const info = useTypeInfo(node.kind === "file" && size <= 32 ? node.name : null);
  const src = listIconOf(info);
  if (info?.appName && src) {
    const tip = opensWith ? t("openWith.opensWith", { app: info.appName }) : undefined;
    return (
      <span className="fx-icon is-system" aria-hidden data-tip={tip}>
        <img src={src} width={size} height={size} alt="" draggable={false} />
      </span>
    );
  }
  const cat = categoryOf(node);
  const Cmp = cat === "points" ? FileAxis3d : CAT_ICON[cat];
  return (
    <span className={`fx-icon is-${cat}`} aria-hidden>
      <Cmp size={size} strokeWidth={1.6} fill={cat === "folder" ? "currentColor" : "none"} fillOpacity={cat === "folder" ? 0.18 : 0} />
    </span>
  );
}

// ---------------------------------------------------------------- Blob-URLs

const urlCache = new Map<string, Promise<string | null>>();

export function blobUrl(key: string): Promise<string | null> {
  let p = urlCache.get(key);
  if (!p) {
    // Fehlt der Inhalt (z. B. Datei nur online), nicht merken: nach dem Herunterladen erneut versuchen
    p = getBlob(key).then((b) => (b ? URL.createObjectURL(b) : null)).catch(() => null).then((u) => {
      if (!u) urlCache.delete(key);
      return u;
    });
    urlCache.set(key, p);
  }
  return p;
}

/** Objekt-URL eines hochgeladenen Inhalts; `undefined` = lädt, `null` = fehlt */
export function useBlobUrl(key: string | undefined): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setUrl(undefined);
    if (!key) {
      setUrl(null);
      return;
    }
    blobUrl(key).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [key]);
  return url;
}

// ---------------------------------------------------------------- Generierte Zeichnungen

const FONT = "Inter, Arial, sans-serif";

export function GeneratedArt({ content, width, height }: { content: Generated; width?: number; height?: number }): ReactElement {
  const size = { width, height, xmlns: "http://www.w3.org/2000/svg" };
  const demo = useDemo();
  switch (content.preview) {
    case "plan":
      return <PlanSvg geo={planGeometry(content.seed, demo.profile)} title={content.title ?? demo.profile.plan.title} demo={demo} {...size} />;
    case "cad":
      return <CadSvg geo={planGeometry(content.seed, demo.profile)} title={content.title ?? t("files.drawing")} demo={demo} {...size} />;
    case "photo":
      return <PhotoSvg seed={content.seed} {...size} />;
    case "points":
      return <PointsSvg seed={content.seed} {...size} />;
    case "sheet":
      return <SheetSvg seed={content.seed} title={content.title ?? t("common.table")} demo={demo} {...size} />;
    case "pdf":
    case "doc":
    default:
      return <DocSvg seed={content.seed} title={content.title ?? t("common.document")} report={content.preview === "pdf"} demo={demo} {...size} />;
  }
}

/** Seitenverhältnis (Breite/Höhe) einer generierten Vorschau */
export function artRatio(content: Generated) {
  if (content.preview === "doc" || content.preview === "pdf") return 210 / 297;
  if (content.preview === "sheet") return 3 / 2;
  if (content.preview === "photo" || content.preview === "points") return 4 / 3;
  return 420 / 297;
}

type SvgSize = { width?: number; height?: number; xmlns: string };

function PlanSvg({ geo, title, demo, ...size }: { geo: PlanGeometry; title: string; demo: Demo } & SvgSize) {
  const hatch = `h${useId().replace(/:/g, "")}`;
  const road = [...geo.road.top, ...[...geo.road.bottom].reverse()];
  const mid = geo.road.top[Math.floor(geo.road.top.length / 2)]!;
  return (
    <svg viewBox="0 0 420 297" {...size} role="img" aria-label={title} fontFamily={FONT}>
      <defs>
        <pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke="#c0392b" strokeWidth="0.7" opacity="0.5" />
        </pattern>
      </defs>
      <rect width="420" height="297" fill="#fbfbf8" />
      <rect x="6" y="6" width="408" height="285" fill="none" stroke="#222" strokeWidth="0.8" />
      <polygon points={ptsAttr(road)} fill="#ececea" stroke="#777" strokeWidth="0.6" />
      <text x={mid[0]} y={mid[1] + 14} fontSize="7" fill="#555" textAnchor="middle" letterSpacing="2">
        {geo.road.name.toUpperCase()}
      </text>
      {geo.lots.map((p, i) => (
        <polygon key={i} points={ptsAttr(p.pts)} fill={p.target ? `url(#${hatch})` : "none"} stroke="#2b2b2b" strokeWidth={p.target ? 1.3 : 0.6} />
      ))}
      {geo.buildings.map((b, i) => (
        <polygon key={i} points={ptsAttr(b.pts)} fill={b.main ? "#e6b8b0" : "#d6d6d2"} stroke={b.main ? "#a33" : "#555"} strokeWidth="0.6" />
      ))}
      {geo.trees.map(([x, y, rr], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r={rr} fill="none" stroke="#4f8a4a" strokeWidth="0.5" />
          <circle cx={x} cy={y} r="0.7" fill="#4f8a4a" />
        </g>
      ))}
      {geo.lots.map((p, i) => {
        const [cx, cy] = centroid(p.pts);
        return (
          <text key={i} x={cx} y={cy + (p.target ? 18 : 2)} fontSize={p.target ? 7 : 5.5} fill="#222" textAnchor="middle" fontStyle="italic" fontWeight={p.target ? 600 : 400}>
            {p.label}
          </text>
        );
      })}
      {geo.lots.flatMap((p, i) => p.pts.map(([x, y], j) => <circle key={`${i}-${j}`} cx={x} cy={y} r="1.1" fill="#fff" stroke="#222" strokeWidth="0.5" />))}
      <g transform="translate(392 30)">
        <polygon points="0,-14 5,6 0,2 -5,6" fill="#222" />
        <text y="16" fontSize="7" textAnchor="middle" fill="#222">N</text>
      </g>
      <g transform="translate(20 268)" fontSize="5" fill="#333">
        <rect width="20" height="3" fill="#222" />
        <rect x="20" width="20" height="3" fill="#fff" stroke="#222" strokeWidth="0.4" />
        <rect x="40" width="20" height="3" fill="#222" />
        <text y="11">0</text>
        <text x="58" y="11">30 m</text>
      </g>
      <g transform="translate(296 256)" fontSize="5.5" fill="#222">
        <rect width="114" height="31" fill="#fff" stroke="#222" strokeWidth="0.6" />
        <line x1="0" y1="12" x2="114" y2="12" stroke="#222" strokeWidth="0.4" />
        <text x="4" y="8.5" fontSize="7" fontWeight="700">{title}</text>
        <text x="4" y="20">{demo.profile.plan.areaLabel} {geo.area}</text>
        <text x="4" y="27">{t("files.scale")} {geo.scale}</text>
        <text x="110" y="27" textAnchor="end">{demo.company}</text>
      </g>
    </svg>
  );
}

function CadSvg({ geo, title, demo, ...size }: { geo: PlanGeometry; title: string; demo: Demo } & SvgSize) {
  const target = geo.lots.find((p) => p.target) ?? geo.lots[0]!;
  return (
    <svg viewBox="0 0 420 297" {...size} role="img" aria-label={title} fontFamily={FONT}>
      <rect width="420" height="297" fill="#1d2127" />
      <g stroke="#2a3038" strokeWidth="0.4">
        {Array.from({ length: 21 }, (_, i) => <line key={`v${i}`} x1={i * 21} y1="0" x2={i * 21} y2="297" />)}
        {Array.from({ length: 15 }, (_, i) => <line key={`h${i}`} x1="0" y1={i * 21} x2="420" y2={i * 21} />)}
      </g>
      <polyline points={ptsAttr(geo.road.top)} fill="none" stroke="#8a8f98" strokeWidth="0.7" />
      <polyline points={ptsAttr(geo.road.bottom)} fill="none" stroke="#8a8f98" strokeWidth="0.7" />
      {geo.lots.map((p, i) => <polygon key={i} points={ptsAttr(p.pts)} fill="none" stroke="#e8e8e8" strokeWidth="0.6" />)}
      {geo.buildings.map((b, i) => <polygon key={i} points={ptsAttr(b.pts)} fill="none" stroke={b.main ? "#ff5a52" : "#d98d5a"} strokeWidth={b.main ? 1.2 : 0.7} />)}
      {geo.trees.map(([x, y, rr], i) => <circle key={i} cx={x} cy={y} r={rr} fill="none" stroke="#5fc46a" strokeWidth="0.5" />)}
      {target.pts.map(([x, y], i) => {
        const [x2, y2] = target.pts[(i + 1) % target.pts.length]!;
        const len = Math.hypot(x2 - x, y2 - y) * 0.36;
        return (
          <g key={i}>
            <line x1={x} y1={y} x2={x2} y2={y2} stroke="#3fd0e6" strokeWidth="0.5" strokeDasharray="2 1.5" />
            <text x={(x + x2) / 2} y={(y + y2) / 2 - 2} fontSize="5" fill="#3fd0e6" textAnchor="middle">
              {len.toLocaleString(demo.profile.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </text>
          </g>
        );
      })}
      {geo.lots.map((p, i) => {
        const [cx, cy] = centroid(p.pts);
        return (
          <text key={i} x={cx} y={cy} fontSize="5.5" fill="#f2d14b" textAnchor="middle">
            {p.label}
          </text>
        );
      })}
      <rect x="0" y="279" width="420" height="18" fill="#15181d" />
      <text x="8" y="291" fontSize="6.5" fill="#aeb4bd">{title} {t("files.modelLayersBoundaryBuildingDimensions")}</text>
    </svg>
  );
}

function PhotoSvg({ seed, ...size }: { seed: number } & SvgSize) {
  const sc = photoScene(seed);
  const id = `s${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 400 300" {...size} role="img" aria-label={t("common.photo")}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={sc.sky[0]} />
          <stop offset="1" stopColor={sc.sky[1]} />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={sc.field} />
          <stop offset="1" stopColor={sc.near} />
        </linearGradient>
      </defs>
      <rect width="400" height="300" fill={`url(#${id})`} />
      {sc.sun && <circle cx={sc.sun[0]} cy={sc.sun[1]} r="16" fill="#fff6d8" opacity="0.9" />}
      <polygon points={ptsAttr(sc.mountains[0]!)} fill={sc.far} opacity="0.75" />
      <polygon points={ptsAttr(sc.mountains[1]!)} fill={sc.far} />
      <polygon points={ptsAttr(sc.hills)} fill={sc.mid} />
      <rect y="215" width="400" height="85" fill={`url(#${id}f)`} />
      {sc.stripes && Array.from({ length: 9 }, (_, i) => <line key={i} x1={i * 50 - 40} y1="300" x2={200 + (i - 4) * 10} y2="216" stroke={sc.near} strokeWidth="2" opacity="0.35" />)}
      {sc.house && (
        <g transform="translate(250 176)">
          <rect width="56" height="38" fill="#e8e2d6" />
          <polygon points="-6,0 28,-22 62,0" fill="#9b4b3a" />
          <rect x="10" y="12" width="9" height="10" fill="#5d6b78" />
          <rect x="34" y="12" width="9" height="10" fill="#5d6b78" />
          <rect x="22" y="22" width="10" height="16" fill="#6b5340" />
        </g>
      )}
      {sc.trees.map(([x, y, s], i) => (
        <g key={i}>
          <rect x={x - 1.5} y={y} width="3" height={s * 0.6} fill="#5a4630" />
          <ellipse cx={x} cy={y - s * 0.3} rx={s * 0.55} ry={s * 0.8} fill={sc.near} />
        </g>
      ))}
      {sc.tripod && (
        <g transform="translate(110 238)" stroke="#2c2c2c" strokeWidth="2.2" strokeLinecap="round">
          <line x1="0" y1="0" x2="-14" y2="52" />
          <line x1="0" y1="0" x2="14" y2="52" />
          <line x1="0" y1="0" x2="2" y2="55" />
          <rect x="-7" y="-16" width="14" height="14" rx="2" fill="#f2c230" stroke="#2c2c2c" strokeWidth="1.2" />
          <rect x="-3" y="-22" width="6" height="7" rx="1" fill="#3a3a3a" stroke="none" />
        </g>
      )}
    </svg>
  );
}

function PointsSvg({ seed, ...size }: { seed: number } & SvgSize) {
  const pts = pointCloud(seed, 1400)
    .map((p) => ({ sx: 200 + (p.x - p.y) * 165, sy: 150 + (p.x + p.y - 1) * 72 - p.z * 70, z: p.z, d: p.x + p.y }))
    .sort((a, b) => a.d - b.d);
  return (
    <svg viewBox="0 0 400 300" {...size} role="img" aria-label={t("files.pointCloud")}>
      <rect width="400" height="300" fill="#0f1114" />
      {pts.map((p, i) => <rect key={i} x={p.sx.toFixed(1)} y={p.sy.toFixed(1)} width="1.8" height="1.8" fill={heightColor(p.z)} />)}
      <g transform="translate(16 272)" fontSize="7" fill="#9aa0a8" fontFamily={FONT}>
        {[0, 0.25, 0.5, 0.75, 1].map((z, i) => <rect key={z} x={i * 14} y="0" width="14" height="5" fill={heightColor(z)} />)}
        <text y="15">480 m</text>
        <text x="70" y="15" textAnchor="end">512 m</text>
      </g>
    </svg>
  );
}

function SheetSvg({ seed, title, demo, ...size }: { seed: number; title: string; demo: Demo } & SvgSize) {
  const data = sheetData(seed, demo.profile, title);
  const cols = [0, 150, 190, 230, 270, 300];
  const rowH = 14;
  const rows = Math.max(12, data.rows.length + 4);
  const total = data.rows.reduce((s, r) => s + Number(r[4] ?? 0), 0);
  return (
    <svg viewBox="0 0 300 200" {...size} role="img" aria-label={title} fontFamily={FONT}>
      <rect width="300" height="200" fill="#fff" />
      <rect width="300" height="12" fill="#f0f1f3" />
      {["A", "B", "C", "D", "E"].map((c, i) => (
        <text key={c} x={(cols[i]! + cols[i + 1]!) / 2} y="8.5" fontSize="6" fill="#666" textAnchor="middle">
          {c}
        </text>
      ))}
      <g transform="translate(0 12)">
        {Array.from({ length: rows }, (_, r) => <line key={r} x1="0" y1={r * rowH} x2="300" y2={r * rowH} stroke="#e1e3e6" strokeWidth="0.5" />)}
        {cols.map((x) => <line key={x} x1={x} y1="0" x2={x} y2={rows * rowH} stroke="#e1e3e6" strokeWidth="0.5" />)}
        {seed !== 0 && (
          <>
            <text x="4" y="10" fontSize="7.5" fontWeight="700" fill="#111">{title}</text>
            <rect x="0" y={rowH} width="300" height={rowH} fill="#eef3ee" />
            {data.head.map((h, i) => (
              <text key={h} x={i === 0 ? 4 : cols[i + 1]! - 4} y={rowH + 10} fontSize="6.5" fontWeight="600" fill="#222" textAnchor={i === 0 ? "start" : "end"}>
                {h}
              </text>
            ))}
            {data.rows.map((row, r) => row.map((v, i) => (
              <text key={`${r}-${i}`} x={i === 0 ? 4 : cols[i + 1]! - 4} y={(r + 2) * rowH + 10} fontSize="6.5" fill="#222" textAnchor={i === 0 ? "start" : "end"}>
                {fmtNum(v, demo.profile.locale)}
              </text>
            )))}
            <text x="4" y={(data.rows.length + 2) * rowH + 10} fontSize="6.5" fontWeight="700" fill="#111">{t("files.netTotal")}</text>
            <text x="296" y={(data.rows.length + 2) * rowH + 10} fontSize="6.5" fontWeight="700" fill="#111" textAnchor="end">{fmtNum(Math.round(total * 100) / 100, demo.profile.locale)}</text>
          </>
        )}
      </g>
    </svg>
  );
}

function DocSvg({ seed, title, report, demo, ...size }: { seed: number; title: string; report: boolean; demo: Demo } & SvgSize) {
  const d = docData(seed, demo.profile, title);
  const table = demo.profile.docTable;
  let y = 62;
  const lines: ReactElement[] = [];
  for (const [pi, p] of d.paragraphs.entries()) {
    for (const [li, l] of wrap(p, 70).entries()) {
      if (y > 262) break;
      lines.push(
        <text key={`${pi}-${li}`} x="24" y={y} fontSize="5.2" fill="#333">
          {l}
        </text>,
      );
      y += 7.4;
    }
    y += 5;
    if (pi === 1 && d.table && y < 210) {
      const top = y - 4;
      lines.push(
        <g key="table" fontSize="5" fill="#333">
          {[0, 1, 2, 3, 4].map((r) => <rect key={r} x="24" y={top + r * 9} width="162" height="9" fill={r === 0 ? "#eef0f2" : "none"} stroke="#c9ccd1" strokeWidth="0.4" />)}
          {table.head().map((h, i) => <text key={h} x={28 + i * 40} y={top + 6.3} fontWeight="600">{h}</text>)}
          {[1, 2, 3, 4].map((r) => table.row(seed, r).map((v, i) => <text key={`${r}${i}`} x={28 + i * 40} y={top + r * 9 + 6.3}>{v}</text>))}
        </g>,
      );
      y += 52;
    }
  }
  return (
    <svg viewBox="0 0 210 297" {...size} role="img" aria-label={title} fontFamily={FONT}>
      <rect width="210" height="297" fill="#fff" />
      {seed !== 0 && (
        <>
          <text x="186" y="20" fontSize="6" fill="#666" textAnchor="end" fontWeight="600">{demo.company}</text>
          <text x="186" y="27" fontSize="4.5" fill="#888" textAnchor="end">{demo.profile.tagline}</text>
          {report && <rect x="24" y="14" width="16" height="16" rx="2" fill="#2b2f36" />}
          {report && <text x="32" y="25" fontSize="7" fill="#fff" textAnchor="middle" fontWeight="700">{demo.company.charAt(0).toUpperCase()}</text>}
          <text x="24" y="46" fontSize="9" fontWeight="700" fill="#111">{wrap(title, 34)[0]}</text>
          <text x="186" y="46" fontSize="5" fill="#666" textAnchor="end">{d.date}</text>
          <line x1="24" y1="51" x2="186" y2="51" stroke="#d5d7db" strokeWidth="0.5" />
          {lines}
          {report && (
            <g fontSize="4.5" fill="#666">
              <line x1="24" y1="276" x2="90" y2="276" stroke="#999" strokeWidth="0.4" />
              <text x="24" y="282">{t("files.placeDateSignature")}</text>
              <text x="186" y="282" textAnchor="end">{t("files.page1Of1")}</text>
            </g>
          )}
        </>
      )}
    </svg>
  );
}

// ---------------------------------------------------------------- Miniatur (Kacheln)

export function Thumb({ node }: { node: FileNode }) {
  const c = node.content;
  const url = useBlobUrl(c?.type === "blob" && categoryOf(node) === "image" ? c.key : undefined);
  if (node.kind === "file" && c?.type === "generated") {
    return (
      <span className={`fx-thumb is-art is-${c.preview}`}>
        <GeneratedArt content={c} />
      </span>
    );
  }
  if (url) {
    return (
      <span className="fx-thumb is-art">
        <img src={url} alt="" draggable={false} />
      </span>
    );
  }
  if (c?.type === "text" && c.text.trim()) {
    return (
      <span className="fx-thumb is-text">
        <span>{c.text.slice(0, 400)}</span>
      </span>
    );
  }
  return <TileFromPreview node={node} wanted={node.kind === "file" && !(c?.type === "blob" && categoryOf(node) === "image")} />;
}

/**
 * Kachelbild aus der Vorschau (eingebettetes Bild, Windows, Microsoft 365 – features/preview/tile.ts, nachgeladen);
 * bis dahin bzw. ohne Bild das Symbol. Abbruch beim Wegscrollen (Kachel wird ausgehängt).
 */
function TileFromPreview({ node, wanted }: { node: FileNode; wanted: boolean }) {
  const [img, setImg] = useState<string | null>(null);
  const stamp = `${node.id}|${node.modifiedAt}|${node.size ?? 0}|${node.cloud ?? ""}|${node.content?.type === "blob" ? node.content.key : ""}`;
  useEffect(() => {
    setImg(null);
    if (!wanted) return;
    const ctl = new AbortController();
    let made: string | null = null;
    void import("../preview/tile")
      .then((m) => m.requestTile(node, ctl.signal))
      .then((r) => {
        if (!r || ctl.signal.aborted) return;
        setImg("url" in r ? r.url : (made = URL.createObjectURL(r.blob)));
      })
      // still: Vorschaubild: ohne Inhalt bleibt das Symbol, nächster Versuch nach dem Herunterladen
      .catch(() => undefined);
    return () => {
      ctl.abort();
      if (made) URL.revokeObjectURL(made);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- neu nur bei neuem Stand der Datei
  }, [stamp, wanted]);
  if (img) {
    return (
      <span className="fx-thumb is-art is-shot">
        <img src={img} alt="" draggable={false} />
      </span>
    );
  }
  return (
    <span className="fx-thumb is-icon">
      <FileIcon node={node} size={40} />
    </span>
  );
}
