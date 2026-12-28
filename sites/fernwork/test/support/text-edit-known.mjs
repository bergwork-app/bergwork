// The known deviations of the text edit measurement (test/e2e/pdf-real-text-edit.spec.ts), like offen.json of the matrix: one
// entry per file, operation and check. The list only shrinks: a new deviation is red, one that is gone has to come out.
// `wackelt` holds what is red in some runs and green in others on the same code: neither new nor gone.
import { existsSync, readFileSync } from 'node:fs';

/** What went wrong in a cell, as names of checks; the text of an error, which follows them, becomes `fehler`. */
export function checksOf(reason) {
  const parts = String(reason ?? '').split(',').map(part => part.trim()).filter(Boolean), text = parts.findIndex(part => !/^[a-z][a-z0-9_]*$/.test(part));
  return [...new Set(text < 0 ? parts : [...parts.slice(0, text), 'fehler'])].sort();
}

export const loadKnownEdits = file => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { offen: {}, wackelt: {} });

/** cells: [{ bedienung, grund }] of the red operations of one test, `ran`: every operation that was measured. */
export function judgeEdits(known, file, cells, ran) {
  const red = new Map(cells.map(cell => [cell.bedienung, checksOf(cell.grund)]));
  const open = known.offen?.[file] ?? {}, shaky = known.wackelt?.[file] ?? {}, neu = [], weg = [];
  for (const [operation, checks] of red) {
    const fresh = checks.filter(check => !open[operation]?.includes(check) && !shaky[operation]?.includes(check));
    if (fresh.length) neu.push(`${operation}: ${fresh.join(',')}`);
  }
  for (const operation of ran) {
    const now = red.get(operation) ?? [];
    if (now.includes('fehler')) continue; // it broke off: what comes after was not checked
    const gone = (open[operation] ?? []).filter(check => !now.includes(check));
    if (gone.length) weg.push(`${operation}: ${gone.join(',')}`);
  }
  return { neu, weg };
}

/** One deviation by name: `file · operation: check`. */
export const editKey = (file, operation, check) => `${file} · ${operation}: ${check}`;

/**
 * The list against several runs of the same code, each { red: { file: { operation: [checks] } }, ran: { file: [operations] } }.
 * weggefallen: measured in every run and red in none. geblieben: red in at least one. nicht_gemessen: neither, it stays on the list.
 * neu: red in a run and not on the list; goes on the list only with a cause (`causes`, by name): somebody looked at it.
 */
export function compareEdits(known, runs, causes = {}) {
  const next = { offen: {}, wackelt: {}, ursachen: {} }, out = { weggefallen: [], geblieben: [], nicht_gemessen: [], neu: [], aufgenommen: [], next };
  const times = (file, operation, check) => runs.filter(run => run.red[file]?.[operation]?.includes(check)).length;
  const measured = (file, operation) => runs.every(run => run.ran[file]?.includes(operation) && !run.red[file]?.[operation]?.includes('fehler'));
  const put = (list, file, operation, check) => { const checks = ((next[list][file] ??= {})[operation] ??= []); if (!checks.includes(check)) checks.push(check); };
  const each = (list, look) => { for (const [file, operations] of Object.entries(list ?? {})) for (const [operation, checks] of Object.entries(operations)) for (const check of checks) look(file, operation, check); };
  const listed = new Set();
  for (const name of ['offen', 'wackelt']) each(known[name], (file, operation, check) => {
    const key = editKey(file, operation, check), seen = times(file, operation, check);
    if (listed.has(key)) return;
    listed.add(key);
    if (!seen && measured(file, operation)) { out.weggefallen.push(key); return; }
    out[seen ? 'geblieben' : 'nicht_gemessen'].push(key);
    put(!seen ? name : seen === runs.length ? 'offen' : 'wackelt', file, operation, check);
    if (known.ursachen?.[key]) next.ursachen[key] = known.ursachen[key];
  });
  for (const run of runs) each(run.red, (file, operation, check) => {
    const key = editKey(file, operation, check);
    if (listed.has(key)) return;
    listed.add(key);
    const cause = String(causes[key] ?? '').trim();
    if (!cause) { out.neu.push(key); return; }
    out.aufgenommen.push(key); next.ursachen[key] = cause;
    put(times(file, operation, check) === runs.length ? 'offen' : 'wackelt', file, operation, check);
  });
  for (const name of ['weggefallen', 'geblieben', 'nicht_gemessen', 'neu', 'aufgenommen']) out[name].sort();
  for (const name of ['offen', 'wackelt']) next[name] = Object.fromEntries(Object.entries(next[name]).sort(([a], [b]) => (a < b ? -1 : 1)));
  return out;
}

// How far a value may move between two measurements before somebody looks at the picture.
const LOOK_STEPS = { strichstaerke: 0.08, breite: 0.06, stil: 0.12, hoehe_neue_zeichen: 0.06 };

/**
 * The words that look different in a second measurement, whether better or worse: also those still within the limits, and those
 * that were red before, which no list of new deviations names. On 2026-12-24 a word lost its bold that way (govdocs1/341709:
 * stroke 0.99 to 0.85, limit 0.8, red for `stil` before and after). Two runs of the same code give none.
 *
 * @param {object[]} before cells of a run (zellen.jsonl) @param {object[]} after the same of another
 * @returns {{ file: string, operation: string, moved: Record<string, [number, number]> }[]}
 */
export function changedLooks(before, after) {
  const of = cells => new Map(cells.map(cell => [`${cell.datei}\n${cell.bedienung}`, cell]));
  const old = of(before);
  return [...of(after)].flatMap(([key, { datei: file, bedienung: operation, messwerte: now = {} }]) => {
    const was = old.get(key)?.messwerte ?? {};
    const moved = Object.fromEntries(Object.entries(LOOK_STEPS).flatMap(([name, step]) => {
      const values = [was[name]?.wert, now[name]?.wert];
      return values.every(Number.isFinite) && Math.abs(values[1] - values[0]) >= step - 1e-9 ? [[name, values]] : [];
    }));
    return Object.keys(moved).length ? [{ file, operation, moved }] : [];
  }).sort((left, right) => (left.file + left.operation < right.file + right.operation ? -1 : 1));
}
