// Ruhige Diagramme ohne Bibliothek: gestapelte Säulen (Verlauf), Balkenliste (Verteilung), Verbrauchsbalken,
// Kennzahl. Dünne Marken, 4-px-Rundung am Datenende, 2-px-Lücke zwischen Stapelteilen, eine Achse,
// Beschriftung in Textfarben, Hover-Tooltip, Klick öffnet die zugrunde liegenden Segmente.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { TaskColor } from "../../domain/types";
import type { Bin, Group } from "../../domain/insights";
import { fmtDuration } from "../../domain/dates";
import { colorVar } from "../../ui/primitives";
import { t } from "../../i18n";
import { fmtNumber } from "../../i18n/format";
import "../../i18n/einstellungen";
import { onActivate } from "../../ui/keys";
import { CalendarDays } from "../../ui/icons";

export interface Series {
  key: string;
  label: string;
  /** "gap" = Arbeitszeit ohne Tätigkeit (neutral, ohne Datenfarbe) */
  color: TaskColor | "gap";
  /** Zeit aus einem Projekttermin: Kalendersymbol */
  event?: boolean;
}

/** Kennzeichen für Zeit aus Projektterminen (statt Erklärtext, #289) */
export const EventMark = () => <CalendarDays size={13} className="ins-event-mark" aria-label={t("common.event")} />;

const fillOf = (c: Series["color"] | undefined) => (c === "gap" ? "var(--ins-gap)" : colorVar(c ?? "grey"));

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const MIN = 60_000;
const HOUR = 3_600_000;
/** Achsenschritte passend zur Größenordnung: unter einer Stunde in Minuten, darüber in ganzen Stunden (#289) */
const STEPS = [1, 2, 5, 10, 15, 30].map((m) => m * MIN).concat([1, 2, 4, 5, 8, 10, 20, 25, 40, 50, 100, 200, 250, 500, 1000, 2000, 5000].map((h) => h * HOUR));
export function niceAxis(maxMs: number): { max: number; step: number } {
  for (const step of STEPS) if (maxMs / step <= 4) return { max: Math.max(step, Math.ceil(maxMs / step) * step), step };
  return { max: maxMs, step: maxMs / 4 };
}
/** Achsenbeschriftung: „15 min“, „2 h“ */
export const axisLabel = (v: number) => (v === 0 ? "0" : v < HOUR ? `${Math.round(v / MIN)} min` : `${fmtNumber(v / HOUR)} h`);

/** Rechteck mit runden oberen Ecken (Datenende), unten eckig (Grundlinie) */
function roundTop(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function Legend({ items, extra }: { items: Series[]; extra?: ReactNode }) {
  return (
    <div className="ins-legend" aria-label={t("insights.legend")}>
      {items.map((s) => (
        <span key={s.key} className="ins-legend-item">
          <i style={{ background: fillOf(s.color) }} />
          {s.event && <EventMark />}
          <span className="app-ellipsis">{s.label}</span>
        </span>
      ))}
      {extra}
    </div>
  );
}

/** Gestapelte Säulen je Zeitabschnitt; optional Sollmarke je Abschnitt (gleiche Einheit, eine Achse) */
export function Columns(props: { bins: Bin[]; series: Series[]; target?: number[]; picked?: string | null; onPick?: (b: Bin) => void; height?: number; label: string; today?: string | null }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = props.height ?? 200;
  const pad = { l: 48, r: 8, t: 10, b: 24 };
  const plotW = Math.max(0, width - pad.l - pad.r);
  const plotH = height - pad.t - pad.b;
  const n = props.bins.length;
  const maxMs = Math.max(1, ...props.bins.map((b) => b.ms), ...(props.target ?? []));
  const { max, step } = niceAxis(maxMs);
  // Werte in ms
  const y = (v: number) => pad.t + plotH - (v / max) * plotH;
  const band = n ? plotW / n : 0;
  const barW = Math.max(2, Math.min(24, band * 0.62));
  const every = Math.max(1, Math.ceil((n * 34) / Math.max(1, plotW)));
  const order = new Map(props.series.map((s, i) => [s.key, i]));
  const color = new Map(props.series.map((s) => [s.key, s.color]));
  const label = new Map(props.series.map((s) => [s.key, s.label]));
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  const hb = hover !== null ? props.bins[hover] : undefined;

  return (
    <div ref={ref} className="ins-chart" style={{ height }} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={props.label}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} className="ins-gridline" />
              <text x={pad.l - 8} y={y(v)} dy="0.32em" textAnchor="end" className="ins-axis">
                {axisLabel(v)}
              </text>
            </g>
          ))}
          {props.bins.map((b, i) => {
            const cx = pad.l + band * i + band / 2;
            const x = cx - barW / 2;
            const parts = [...b.parts].sort((p, q) => (order.get(p.key) ?? 99) - (order.get(q.key) ?? 99));
            let acc = 0;
            const dim = props.picked && props.picked !== b.key;
            const rects = parts.map((p, j) => {
              const h0 = acc;
              acc += p.ms;
              const top = y(acc);
              const bottom = y(h0);
              const last = j === parts.length - 1;
              const h = Math.max(0, bottom - top - (j > 0 ? 2 : 0));
              if (h < 0.5) return null;
              const fill = fillOf(color.get(p.key));
              return last ? <path key={p.key} d={roundTop(x, top, barW, h, 4)} fill={fill} /> : <rect key={p.key} x={x} y={top} width={barW} height={h} fill={fill} />;
            });
            // erfasste Zeit bleibt sichtbar, auch wenn sie neben langen Tagen kaum Höhe hätte
            const total = y(0) - y(b.ms);
            const stub = b.ms > 0 && total < 3 ? <path d={roundTop(x, y(0) - 3, barW, 3, 1.5)} fill={fillOf(color.get(parts.at(-1)?.key ?? ""))} /> : null;
            const tgt = props.target?.[i];
            const today = props.today === b.key;
            const active = b.ms > 0 || !!tgt;
            return (
              <g key={b.key} className={`ins-col${dim ? " is-dim" : ""}${hover === i ? " is-hover" : ""}${today ? " is-today" : ""}`}>
                {today && <rect x={pad.l + band * i} y={pad.t} width={band} height={plotH} className="ins-today" />}
                {stub ?? rects}
                {tgt ? <line x1={x - 4} x2={x + barW + 4} y1={y(tgt)} y2={y(tgt)} className="ins-target" /> : null}
                {(i % every === 0 || today) && (
                  <text x={cx} y={height - 6} textAnchor="middle" className="ins-axis">
                    {b.label}
                  </text>
                )}
                <rect
                  x={pad.l + band * i}
                  y={pad.t}
                  width={band}
                  height={plotH}
                  className={`ins-hit${b.ms ? "" : " is-empty"}`}
                  role="button"
                  tabIndex={b.ms ? 0 : -1}
                  aria-label={`${b.title}: ${fmtDuration(b.ms)}`}
                  onMouseEnter={() => setHover(active ? i : null)}
                  onFocus={() => setHover(active ? i : null)}
                  onBlur={() => setHover(null)}
                  onClick={() => b.ms && props.onPick?.(b)}
                  onKeyDown={onActivate(() => b.ms && props.onPick?.(b))}
                />
              </g>
            );
          })}
          <line x1={pad.l} x2={width - pad.r} y1={y(0)} y2={y(0)} className="ins-baseline" />
        </svg>
      )}
      {hb && hover !== null && (
        <div className="ins-tip" style={{ left: Math.min(Math.max(8, pad.l + band * hover + band / 2 - 100), Math.max(8, width - 208)), top: 4 }}>
          <div className="ins-tip-title">{hb.title}</div>
          {hb.ms > 0 && (
            <div className="ins-tip-row is-total">
              <span>{t("insights.total")}</span>
              <b className="app-num">{fmtDuration(hb.ms)}</b>
            </div>
          )}
          {props.target?.[hover] ? (
            <div className="ins-tip-row">
              <span>{t("insights.target")}</span>
              <span className="app-num">{fmtDuration(props.target[hover]!)}</span>
            </div>
          ) : null}
          {[...hb.parts]
            .sort((p, q) => q.ms - p.ms)
            .slice(0, 5)
            .map((p) => (
              <div key={p.key} className="ins-tip-row">
                <i style={{ background: fillOf(color.get(p.key)) }} />
                <span className="app-ellipsis">{label.get(p.key) ?? t("insights.other")}</span>
                <span className="app-num">{fmtDuration(p.ms)}</span>
              </div>
            ))}
          {hb.ms > 0 && <div className="ins-tip-hint">{t("insights.clickForSegments")}</div>}
        </div>
      )}
    </div>
  );
}

/** Verteilung als Balkenliste (Beschriftung links, Wert rechts, Klick → Segmente) */
export function BarList(props: { groups: Group[]; picked?: string | null; onPick?: (g: Group) => void; value: (g: Group) => ReactNode; sub?: (g: Group) => ReactNode; limit?: number }) {
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...props.groups.map((g) => g.ms));
  const limit = props.limit ?? 8;
  const shown = all ? props.groups : props.groups.slice(0, limit);
  return (
    <div className="ins-bars" role="list">
      {shown.map((g) => (
        <button key={g.key} type="button" role="listitem" className={`ins-bar${props.picked === g.key ? " is-on" : ""}${props.picked && props.picked !== g.key ? " is-dim" : ""}`} onClick={() => props.onPick?.(g)}>
          <span className="ins-bar-label app-ellipsis">
            {g.event && <EventMark />}
            {g.label}
          </span>
          <span className="ins-bar-track">
            <span style={{ width: `${(g.ms / max) * 100}%`, background: colorVar(g.color) }} />
          </span>
          <span className="ins-bar-value app-num">{props.value(g)}</span>
          {props.sub && <span className="ins-bar-sub app-num">{props.sub(g)}</span>}
        </button>
      ))}
      {props.groups.length > limit && (
        <button type="button" className="ins-more" onClick={() => setAll(!all)}>
          {all ? t("insights.less") : t("insights.all", { count: props.groups.length })}
        </button>
      )}
    </div>
  );
}

/** Verbrauch gegen ein Budget: Füllung trägt den Zustand (bis 80 % ruhig, dann Warnung, über 100 % Fehler) */
export function Meter({ used, label }: { used: number | null; label: string }) {
  if (used === null) return <span className="ins-meter is-empty" aria-label={t("insights.noBudget", { label })} />;
  const tone = used > 1 ? "is-over" : used >= 0.8 ? "is-warn" : "";
  return (
    <span className={`ins-meter ${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)} aria-label={label}>
      <span style={{ width: `${Math.min(100, used * 100)}%` }} />
    </span>
  );
}

export function Stat({ label, value, sub, tone, children }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "warn" | "over" | "ok"; children?: ReactNode }) {
  return (
    <div className={`ins-stat${tone ? ` is-${tone}` : ""}`}>
      <span className="ins-stat-label">{label}</span>
      <span className="ins-stat-value app-num">{value}</span>
      {sub && <span className="ins-stat-sub">{sub}</span>}
      {children}
    </div>
  );
}
