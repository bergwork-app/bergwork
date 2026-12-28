// Byte ranges from Chromium's precise JS coverage (pure; used by playwright-coverage.ts, tested in
// test/unit/pdf-editor/test-suite-tooling.test.mjs).
export type Range = { startOffset: number; endOffset: number; count: number };
export type Entry = { url: string; source?: string; functions: { functionName: string; ranges: Range[] }[] };

/** Byte ranges with a non-zero count, from V8's nested block ranges (the innermost range decides). */
export function coveredRanges(entry: Entry): [number, number][] {
  const ranges = entry.functions.flatMap(fn => fn.ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const out: [number, number][] = [];
  const stack: Range[] = [];
  let pos = 0;
  const emit = (start: number, end: number, count: number) => {
    if (end <= start || count <= 0) return;
    const last = out[out.length - 1];
    if (last && last[1] >= start) last[1] = Math.max(last[1], end); else out.push([start, end]);
  };
  for (const range of ranges) {
    while (stack.length && stack[stack.length - 1].endOffset <= range.startOffset) {
      const top = stack.pop()!;
      emit(pos, top.endOffset, top.count);
      pos = Math.max(pos, top.endOffset);
    }
    if (stack.length) emit(pos, range.startOffset, stack[stack.length - 1].count);
    pos = Math.max(pos, range.startOffset);
    stack.push(range);
  }
  while (stack.length) {
    const top = stack.pop()!;
    emit(pos, top.endOffset, top.count);
    pos = Math.max(pos, top.endOffset);
  }
  return out;
}

/** Union of two sorted, non-overlapping range lists. */
export function union(a: [number, number][], b: [number, number][]) {
  const all = [...a, ...b].sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [s, e] of all) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]);
  }
  return out;
}

