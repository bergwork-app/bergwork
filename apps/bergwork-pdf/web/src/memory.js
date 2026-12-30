// Room for a large PDF. Without it a save under Windows crawled or never ended (0.1.3, 100 MB on 8 GB). Never a barrier: whoever
// knows better goes on, and where nothing says how much is free, nothing is asked.
//
// Measured with 0.1.4 on Windows, 8 GB (2026-12-28): from before opening to the lowest point while saving 100 MB took 2.4 to
// 2.6 GB of the free memory, 200 MB 3.9 to 4.1 GB; the save alone 1.2 and 1.4 to 1.6 GB. One kind of file only.

const LARGE = 50 * 1024 * 1024;
const VIEW_ONLY = 256 * 1024 * 1024; // above it a PDF is only viewed (MAX_DOCUMENT_BYTES of the engine)
const ANSWER_LIMIT = 3_000;

const neededToSave = bytes => 700_000_000 + 4 * bytes;
const neededToWork = bytes => 1_000_000_000 + 15 * bytes;

/** `{ needed, free }` when the free memory falls short, else null. */
async function shortage(needed, available) {
  let timer;
  const free = await Promise.race([
    Promise.resolve().then(available).catch(() => null),
    new Promise(resolve => { timer = setTimeout(() => resolve(null), ANSWER_LIMIT); }),
  ]);
  clearTimeout(timer);
  return Number.isFinite(free) && free >= 0 && free < needed ? { needed, free } : null;
}

/** Before a save. `ask({ needed, free })` answers 'again', 'anyway' or anything else for "not now". */
export async function roomToSave(bytes, available, ask) {
  if (!Number.isFinite(bytes) || bytes < LARGE || bytes > VIEW_ONLY) return true;
  for (;;) {
    const short = await shortage(neededToSave(bytes), available);
    if (!short) return true;
    const answer = await ask(short);
    if (answer !== 'again') return answer === 'anyway';
  }
}

/** When a file is opened: what it may be short of, to be said and nothing more. */
export const roomToWork = async (bytes, available) =>
  (bytes >= LARGE && bytes <= VIEW_ONLY ? shortage(neededToWork(bytes), available) : null);

// readFile also runs when another program changes a PDF. Warn at most once
// per path in this session. A check with enough memory does not count.
export function openMemoryNotice(available, show) {
  const warned = new Set();
  return async (path, name, bytes) => {
    if (warned.has(path)) return;
    const short = await roomToWork(bytes, available);
    if (!short || warned.has(path)) return;
    warned.add(path);
    show(name, short);
  };
}

/** In GB with one decimal: what is needed rounded up, what is free rounded down. */
export function inGigabytes({ needed, free }, locale) {
  const say = tenths => (tenths / 10).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return { needed: say(Math.ceil(needed / 1e8)), free: say(Math.floor(free / 1e8)) };
}
