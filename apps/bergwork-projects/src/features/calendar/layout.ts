// Anordnung überlappender Blöcke einer Tagesspalte (wie Google/Notion Calendar):
// ohne Überschneidung volle Breite; beginnen Blöcke fast gleichzeitig, stehen sie nebeneinander und dehnen
// sich nach rechts aus, soweit dort frei ist; beginnt ein Block deutlich später, liegt er eingerückt über dem
// früheren (dessen Titel bleibt oben sichtbar). Würden Spalten schmaler als die Mindestbreite, wird die Gruppe
// nur noch eingerückt gestapelt.

export interface LayoutItem<T> {
  item: T;
  /** Minuten ab 0:00 */
  start: number;
  end: number;
}

export interface Placed<T> extends LayoutItem<T> {
  col: number;
  /** belegte Spalten ab `col` */
  span: number;
  /** Spalten der Überschneidungsgruppe */
  cols: number;
  /** Einrückstufe (über einem früher beginnenden Block) */
  indent: number;
  /** Stapelreihenfolge innerhalb der Spalte (später beginnend = weiter oben) */
  z: number;
}

export interface LayoutOptions {
  /** Beginnen zwei Blöcke weniger als so viele Minuten auseinander, stehen sie nebeneinander */
  close?: number;
  /** Breite der Spur in px (unbekannt: keine Mindestbreitenprüfung) */
  width?: number;
  minCol?: number;
  indentPx?: number;
}

const overlaps = (a: LayoutItem<unknown>, b: LayoutItem<unknown>) => a.start < b.end && b.start < a.end;

export function layoutDay<T>(items: LayoutItem<T>[], opts: LayoutOptions = {}): Placed<T>[] {
  const close = opts.close ?? 30;
  const minCol = opts.minCol ?? 48;
  const indentPx = opts.indentPx ?? 12;
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    if (!cluster.length) return;
    const cols = Math.max(...cluster.map((p) => p.col + 1));
    const tooNarrow = opts.width !== undefined && cols > 1 && opts.width / cols < minCol;
    if (tooNarrow) {
      // nur noch Kaskade: jeder Block eine Stufe über dem tiefsten früheren, mit dem er sich überschneidet
      const maxIndent = Math.max(0, Math.floor((opts.width! - minCol) / indentPx));
      cluster.forEach((p, i) => {
        const below = cluster.slice(0, i).filter((q) => overlaps(p, q));
        p.col = 0;
        p.span = 1;
        p.cols = 1;
        p.indent = below.length ? Math.min(maxIndent, Math.max(...below.map((q) => q.indent)) + 1) : 0;
        p.z = i;
      });
    } else {
      for (const p of cluster) {
        p.cols = cols;
        let span = 1;
        while (p.col + span < cols && !cluster.some((q) => q.col === p.col + span && overlaps(p, q))) span += 1;
        p.span = span;
        // Einrückung nur so weit, dass der Block die Mindestbreite behält
        if (opts.width !== undefined) p.indent = Math.min(p.indent, Math.max(0, Math.floor(((opts.width / cols) * span - minCol) / indentPx)));
      }
    }
    out.push(...cluster);
    cluster = [];
  };

  for (const it of sorted) {
    if (it.start >= clusterEnd) flush();
    // Spalte: erste, in der kein überlappender Block fast gleichzeitig beginnt
    const conflict = (p: Placed<T>) => overlaps(p, it) && it.start - p.start < close;
    let col = 0;
    while (cluster.some((p) => p.col === col && conflict(p))) col += 1;
    const under = cluster.filter((p) => p.col === col && overlaps(p, it));
    const indent = under.length ? Math.max(...under.map((p) => p.indent)) + 1 : 0;
    cluster.push({ ...it, col, span: 1, cols: 1, indent, z: cluster.length });
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}

/** Beginn (Minuten) des ersten Blocks, der über `p` liegt und dessen Inhalt verdeckt */
export function coveredAt<T>(placed: Placed<T>[], p: Placed<T>): number | undefined {
  let at: number | undefined;
  for (const q of placed) {
    if (q === p || q.z <= p.z || q.start <= p.start || q.start >= p.end) continue;
    if (q.col >= p.col + p.span || p.col >= q.col + q.span) continue;
    at = at === undefined ? q.start : Math.min(at, q.start);
  }
  return at;
}

/** Vereinigung von Zeiträumen (Minuten), sortiert */
export function unionRanges(ranges: { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/**
 * Sichtbarer Stundenbereich im Tages-/Wochenraster (Rückmeldung 20.11.: nur 6 bis 20 Uhr zeigen, den Rest scrollen):
 * 6–20 Uhr, erweitert um die Arbeitszeit (Outlook bzw. persönliche Einrichtung) mit einer Stunde Luft.
 */
export function visibleHours(workStart = "08:00", workEnd = "17:00"): { from: number; to: number } {
  const h = (x: string) => Number(x.slice(0, 2)) + Number(x.slice(3, 5)) / 60;
  const from = Math.max(0, Math.min(6, Math.floor(h(workStart)) - 1));
  const to = Math.min(24, Math.max(20, Math.ceil(h(workEnd)) + 1));
  return { from, to };
}

/** Mindesthöhe eines Blocks im Raster (eine Textzeile) */
export const BLOCK_MIN = 18;

/**
 * Stundenhöhe, damit der sichtbare Bereich die Höhe füllt. Nie so klein, dass ein 30-min-Termin (Mindesthöhe plus
 * 1 px Lücke) über seine Endlinie ragt – lieber scrollen, wie Outlook und Google (#299).
 */
export function hourHeight(bodyPx: number, range: { from: number; to: number }, min = 2 * (BLOCK_MIN + 1)): number {
  if (!bodyPx) return 48;
  return Math.max(min, Math.floor(bodyPx / (range.to - range.from)));
}

/** Balken auf Zeilen verteilen: jeder in die erste Zeile, in der seine Spalten frei sind */
export function packBars<T extends { first: number; last: number }>(items: T[]): (T & { row: number })[] {
  const ends: number[] = [];
  return [...items]
    .sort((a, b) => a.first - b.first || b.last - b.first - (a.last - a.first))
    .map((it) => {
      let row = ends.findIndex((e) => e < it.first);
      if (row < 0) row = ends.length;
      ends[row] = it.last;
      return { ...it, row };
    });
}
