// Pairwise (all-pairs) combinations for test matrices with three or more factors: every pair of values from two
// different factors appears in at least one generated case, instead of the full product. Faults that need one value
// or the interplay of two values (most of them) are still caught; three-way interplay is not guaranteed.
// Deterministic (no randomness), so the same cases run every time. With two factors the result is the full product.
//   const cases = pairwise({ doc: DOCS, op: OPS, order: ORDERS });   // [{ doc, op, order }, …]
//   missingPairs({ doc: DOCS, op: OPS, order: ORDERS }, cases)       // [] (the proof; the unit test checks it)

export type Factors = Record<string, readonly unknown[]>;
export type Case<F extends Factors> = { [K in keyof F]: F[K][number] };

const pairKey = (a: string, i: number, b: string, j: number) => `${a}=${i}|${b}=${j}`;

/** Index pairs (factor a value i, factor b value j) that a case covers. */
function pairsOf(names: string[], row: number[]) {
  const keys: string[] = [];
  for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) keys.push(pairKey(names[a], row[a], names[b], row[b]));
  return keys;
}

function allPairs(names: string[], sizes: number[]) {
  const keys = new Set<string>();
  for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++)
    for (let i = 0; i < sizes[a]; i++) for (let j = 0; j < sizes[b]; j++) keys.add(pairKey(names[a], i, names[b], j));
  return keys;
}

/** Greedy all-pairs: each step adds the case that covers the most pairs not yet covered (first one on a tie). */
export function pairwise<F extends Factors>(factors: F): Case<F>[] {
  const names = Object.keys(factors);
  const sizes = names.map(n => factors[n].length);
  if (sizes.some(s => s === 0)) return [];
  const uncovered = allPairs(names, sizes);
  const rows: number[][] = [];
  if (names.length < 2) rows.push(...Array.from({ length: sizes[0] ?? 0 }, (_, i) => [i]));
  while (uncovered.size) {
    // Seed with the first uncovered pair, then fill the other factors one at a time with the value that covers most.
    const [first] = uncovered;
    const [[fa, fi], [fb, fj]] = first.split('|').map(p => p.split('=')).map(([n, v]) => [names.indexOf(n), Number(v)]);
    const row: number[] = names.map(() => -1);
    row[fa] = fi; row[fb] = fj;
    for (let f = 0; f < names.length; f++) {
      if (row[f] >= 0) continue;
      let best = 0, bestGain = -1;
      for (let v = 0; v < sizes[f]; v++) {
        let gain = 0;
        for (let g = 0; g < names.length; g++) {
          if (g === f || row[g] < 0) continue;
          const key = f < g ? pairKey(names[f], v, names[g], row[g]) : pairKey(names[g], row[g], names[f], v);
          if (uncovered.has(key)) gain++;
        }
        if (gain > bestGain) { best = v; bestGain = gain; }
      }
      row[f] = best;
    }
    for (const key of pairsOf(names, row)) uncovered.delete(key);
    rows.push(row);
  }
  return rows.map(row => Object.fromEntries(names.map((n, f) => [n, factors[n][row[f]]])) as Case<F>);
}

/** The proof: pairs of values that no case covers (empty for a complete pairwise set). */
export function missingPairs<F extends Factors>(factors: F, cases: Case<F>[]) {
  const names = Object.keys(factors);
  const sizes = names.map(n => factors[n].length);
  const uncovered = allPairs(names, sizes);
  for (const c of cases) {
    const row = names.map(n => factors[n].indexOf(c[n]));
    for (const key of pairsOf(names, row)) uncovered.delete(key);
  }
  return [...uncovered].map(key => Object.fromEntries(key.split('|').map(p => p.split('=')).map(([n, i]) => [n, factors[n][Number(i)]])));
}
