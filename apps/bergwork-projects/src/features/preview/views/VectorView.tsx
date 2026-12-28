// Pläne und Geodaten in einer 2D-Darstellung: DXF, DWG (Desktop: acadrust → DXF), GeoJSON, KML/KMZ, GPX, Shape,
// Messpunkte (GSI, LandXML, JobXML, Koordinatenlisten). Zoomen mit dem Mausrad, Verschieben durch Ziehen,
// Doppelklick passt ein; Ebenen ein/aus; Steckbrief und – bei Geodaten/Punkten – Tabelle.

import { useEffect, useMemo, useRef, useState } from "react";
import { Layers, Maximize, Table2, Map as MapIcon } from "../../../ui/icons";
import { IconBtn, Segments } from "../../../ui/primitives";
import { platform } from "../../../platform";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { inWorker } from "../run";
import { onDisk, remember } from "../cache";
import { extOfName, type PreviewKind } from "../formats";
import type { PreviewSource } from "../source";
import type { VectorModel } from "../parse/vector";
import { InfoList, Loading, decodeText, fmtNum, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

async function loadModel(src: PreviewSource, kind: PreviewKind, signal: AbortSignal): Promise<VectorModel | null> {
  const ext = extOfName(src.name);
  if (kind === "dwg") {
    const api = platform.files?.preview;
    if (!api) return null;
    const dxf = await onDisk<string>("dwg", src.key, async () => {
      let path = src.localPath;
      if (!path) {
        const bytes = await src.bytes();
        if (!bytes) return null;
        path = await api.tempFile(src.name, bytes);
      }
      return decodeText(await api.dwgToDxf(path));
    });
    if (!dxf) return null;
    return inWorker<VectorModel>({ task: "dxf", label: "DWG" }, new TextEncoder().encode(dxf), signal); // i18n-ignore (Formatname)
  }
  const bytes = await src.bytes();
  if (!bytes) return null;
  if (kind === "dxf") return inWorker<VectorModel>({ task: "dxf" }, bytes, signal);
  if (kind === "geojson") return inWorker<VectorModel>({ task: "geojson" }, bytes, signal);
  if (kind === "survey") return inWorker<VectorModel>({ task: "survey", ext }, bytes, signal);
  if (kind === "kml" || kind === "gpx") return (await import("../parse/geo")).xmlGeoModel(bytes, ext);
  if (kind === "shape") {
    const [dbf, prj, cpg] = await Promise.all([src.sibling?.("dbf"), src.sibling?.("prj"), src.sibling?.("cpg")]);
    return inWorker<VectorModel>({ task: "shape", dbf: dbf ?? null, prj: prj ? decodeText(prj) : null, cpg: cpg ? decodeText(cpg) : null }, bytes, signal);
  }
  return null;
}

export default function VectorView({ source, kind, full, fail }: ViewProps) {
  const r = useAsync(`${source.key}:${kind}`, (signal) => remember(`vector|${kind}|${source.key}`, () => loadModel(source, kind, signal)));
  useFailOn(r.state === "error" || (r.state === "ok" && (!r.value || (!r.value.paths.length && !r.value.points.length && !r.value.texts.length))), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  return <VectorPane model={r.value} full={full} name={source.name} />;
}

function VectorPane({ model, full, name }: { model: VectorModel; full?: boolean; name: string }) {
  const [hidden, setHidden] = useState<Set<number>>(() => new Set(model.layers.flatMap((l, i) => (l.visible ? [] : [i]))));
  const [mode, setMode] = useState<"map" | "table">("map");
  const [layersOpen, setLayersOpen] = useState(false);
  const fitRef = useRef<() => void>(() => undefined);
  const info: [string, string][] = model.info.map(([k, v]) => [k, /^\d+$/.test(v) ? fmtNum(Number(v)) : v]);
  return (
    <div className={`pv-vector${full ? " is-full" : ""}`}>
      <div className="pv-vector-bar">
        {model.table && (
          <Segments label={t("common.display")} value={mode} onChange={setMode} options={[{ value: "map", label: <MapIcon size={14} />, tip: t("vorschau.drawing") }, { value: "table", label: <Table2 size={14} />, tip: t("common.table") }]} />
        )}
        <span className="app-spacer" />
        {mode === "map" && model.layers.length > 1 && <IconBtn small label={t("vorschau.layers")} icon={<Layers size={14} />} on={layersOpen} onClick={() => setLayersOpen((o) => !o)} />}
        {mode === "map" && <IconBtn small label={t("vorschau.fit")} icon={<Maximize size={14} />} onClick={() => fitRef.current()} />}
      </div>
      {mode === "map" ? (
        <div className="pv-vector-stage" data-tip={model.truncated ? t("vorschau.truncated") : undefined}>
          <VectorCanvas model={model} hidden={hidden} fitRef={fitRef} label={name} />
          {layersOpen && (
            <div className="pv-layers" role="dialog" aria-label={t("vorschau.layers")}>
              {model.layers.map((l, i) =>
                l.count ? (
                  <label key={i} className="pv-layer">
                    <input type="checkbox" checked={!hidden.has(i)} onChange={() => setHidden((h) => { const n = new Set(h); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
                    <span className="pv-swatch" style={{ background: l.color ?? "var(--ui-fg-primary)" }} />
                    <span className="app-ellipsis">{layerName(l.name)}</span>
                    <span className="app-muted app-num">{fmtNum(l.count)}</span>
                  </label>
                ) : null,
              )}
            </div>
          )}
        </div>
      ) : (
        <AttrTable table={model.table!} />
      )}
      <InfoList rows={info} />
    </div>
  );
}

const layerName = (n: string) => (n === "polygon" || n === "line" || n === "point" || n === "points" ? t(`vorschau.layer.${n}` as "vorschau.layer.line") : n);

function AttrTable({ table }: { table: NonNullable<VectorModel["table"]> }) {
  return (
    <div className="fx-csv pv-table-wrap" data-tip={table.total > table.rows.length ? t("vorschau.firstRows", { count: fmtNum(table.rows.length), total: fmtNum(table.total) }) : undefined}>
      <table className="app-table">
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c}>{["id", "e", "n", "h", "code", "hz", "v", "sd", "hd", "th"].includes(c) ? t(`vorschau.col.${c}` as "vorschau.col.id") : c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} className={/^-?[\d.,]+$/.test(v) ? "app-num is-num" : undefined}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Zeichnen

interface View {
  scale: number;
  /** Bildmitte in Weltkoordinaten (relativ zum Ursprung) */
  cx: number;
  cy: number;
}

/** Helle Farben auf hellem Grund abdunkeln (Gelb/Weiß aus CAD) */
function readable(color: string, light: boolean): string {
  if (!light) return color;
  const n = parseInt(color.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum < 0.7) return color;
  const f = 0.55;
  return `rgb(${Math.round(r * f)},${Math.round(g * f)},${Math.round(b * f)})`;
}

function VectorCanvas({ model, hidden, fitRef, label }: { model: VectorModel; hidden: Set<number>; fitRef: React.MutableRefObject<() => void>; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // Ursprung in die Mitte des Ausschnitts: Path2D rechnet mit float – große Landeskoordinaten würden sonst zittern
  const origin = useMemo(() => [(model.view[0] + model.view[2]) / 2, (model.view[1] + model.view[3]) / 2] as const, [model]);
  const kx = model.geographic ? Math.cos((((model.view[1] + model.view[3]) / 2) * Math.PI) / 180) : 1;
  const paths = useMemo(() => {
    const groups = new Map<string, { layer: number; color: string | null; closed: boolean; path: Path2D }>();
    const c = model.coords;
    for (const p of model.paths) {
      const color = p.c >= 0 ? model.colors[p.c]! : model.layers[p.l]!.color;
      const key = `${p.l}|${color ?? ""}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { layer: p.l, color, closed: false, path: new Path2D() }));
      g.path.moveTo((c[p.s * 2]! - origin[0]) * kx, c[p.s * 2 + 1]! - origin[1]);
      for (let i = 1; i < p.n; i += 1) g.path.lineTo((c[(p.s + i) * 2]! - origin[0]) * kx, c[(p.s + i) * 2 + 1]! - origin[1]);
      if (p.closed) g.path.closePath();
    }
    return [...groups.values()];
  }, [model, origin, kx]);
  const fitView = (): View => {
    const w = Math.max(1e-9, (model.view[2] - model.view[0]) * kx);
    const h = Math.max(1e-9, model.view[3] - model.view[1]);
    // Rand für Punktbeschriftungen und Linien am Rand
    return { scale: Math.min((size.w - 80) / w, (size.h - 56) / h) || 1, cx: 0, cy: 0 };
  };
  const [view, setView] = useState<View | null>(null);
  const v = view ?? (size.w ? fitView() : null);
  fitRef.current = () => setView(null);

  useEffect(() => {
    const el = canvas.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !v || !size.w) return;
    const raf = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(size.w * dpr);
      el.height = Math.round(size.h * dpr);
      const ctx = el.getContext("2d");
      if (!ctx) return;
      const css = getComputedStyle(el);
      const bg = css.getPropertyValue("--ui-bg-view").trim() || "#fff";
      const fg = css.getPropertyValue("--ui-fg-primary").trim() || "#222";
      const light = luminance(bg) > 0.5;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, el.width, el.height);
      const s = v.scale * dpr;
      const tx = el.width / 2 - v.cx * s;
      const ty = el.height / 2 + v.cy * s;
      ctx.setTransform(s, 0, 0, -s, tx, ty);
      ctx.lineWidth = (model.kind === "geo" ? 1.2 : 1) / s;
      ctx.lineJoin = "round";
      for (const g of paths) {
        if (hidden.has(g.layer)) continue;
        ctx.strokeStyle = g.color ? readable(g.color, light) : fg;
        ctx.stroke(g.path);
      }
      // Punkte und Texte in Bildschirmkoordinaten
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const toScreen = (x: number, y: number) => [tx + (x - origin[0]) * kx * s, ty - (y - origin[1]) * s] as const;
      const visible = model.points.filter((p) => !hidden.has(p.l));
      const labels = visible.length <= 3000;
      ctx.font = `${11 * dpr}px var(--ui-font, sans-serif)`;
      for (const p of visible) {
        const [x, y] = toScreen(p.x, p.y);
        if (x < -20 || y < -20 || x > el.width + 20 || y > el.height + 20) continue;
        const color = model.layers[p.l]!.color;
        ctx.fillStyle = color ? readable(color, light) : model.kind === "survey" ? "#d24b3c" : fg;
        ctx.fillRect(x - 2.5 * dpr, y - 2.5 * dpr, 5 * dpr, 5 * dpr);
        if (labels && p.label) {
          ctx.fillStyle = fg;
          ctx.fillText(p.label, x + 5 * dpr, y - 4 * dpr);
        }
      }
      let drawn = 0;
      for (const tx0 of model.texts) {
        if (hidden.has(tx0.l)) continue;
        const px = tx0.h * s;
        if (px < 4 * dpr) continue;
        const [x, y] = toScreen(tx0.x, tx0.y);
        if (x < -400 || y < -100 || x > el.width + 400 || y > el.height + 100) continue;
        if ((drawn += 1) > 4000) break;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((-tx0.r * Math.PI) / 180);
        ctx.fillStyle = tx0.c ? readable(tx0.c, light) : fg;
        ctx.font = `${px}px "Arial Narrow", Arial, sans-serif`;
        const lines = tx0.t.split("\n");
        lines.forEach((line, i) => ctx.fillText(line, 0, i * px * 1.25));
        ctx.restore();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [v, size, paths, hidden, model, origin, kx]);

  // Zoomen am Mauszeiger, Verschieben durch Ziehen
  const drag = useRef<{ x: number; y: number; v: View } | null>(null);
  const onWheel = (e: React.WheelEvent) => {
    if (!v) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const mx = e.clientX - rect.left - size.w / 2;
    const my = e.clientY - rect.top - size.h / 2;
    const f = Math.exp(-e.deltaY * 0.0015);
    const wx = v.cx + mx / v.scale;
    const wy = v.cy - my / v.scale;
    const scale = v.scale * f;
    setView({ scale, cx: wx - mx / scale, cy: wy + my / scale });
  };
  return (
    <canvas
      ref={canvas}
      className="pv-vector-canvas"
      role="img"
      aria-label={label}
      style={{ width: size.w, height: size.h }}
      onWheel={onWheel}
      onPointerDown={(e) => {
        if (!v) return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, v };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        setView({ scale: d.v.scale, cx: d.v.cx - (e.clientX - d.x) / d.v.scale, cy: d.v.cy + (e.clientY - d.y) / d.v.scale });
      }}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={() => setView(null)}
    />
  );
}

function luminance(color: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return /rgb\((\d+),\s*(\d+),\s*(\d+)/.test(color) ? 0.5 : 1;
  const n = parseInt(m[1]!, 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
