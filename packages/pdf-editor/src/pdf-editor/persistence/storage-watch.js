// @ts-check
import { t as tr } from '../i18n.js';
// A browser storage that hangs reports no error: a backup (workspace record, command journal) then waits for good, and
// nobody is told that the work on screen is not kept (desktop app under full load, 2026-12-26). The watch counts how long
// the backup at the head of the queue has had no answer. It counts ticks, not the clock: a page that is itself stalled,
// while it copies a large PDF for instance, must not take the storage for silent.

const TICK_MS = 1_000;
const SILENT_AFTER = 10;
// A storage that has answered and is writing gets time by size, as slow as a crowded disk (2 MB per tick).
const BYTES_PER_TICK = 2 * 1024 * 1024;

const limitFor = bytes => SILENT_AFTER + Math.ceil(Math.max(0, Number(bytes) || 0) / BYTES_PER_TICK);

/** The PDF bytes in stored documents: what a save of them has to write. */
export function storedDocumentBytes(entries = []) {
  let total = 0;
  for (const entry of entries) {
    for (const source of entry?.sources || []) {
      total += Number(source?.bytes?.byteLength || 0) + Number(source?.sessionBaseBytes?.byteLength || 0);
    }
  }
  return total;
}

export class StorageWatch {
  /** @type {Set<{ ticks: number, limit: number }>} */
  #waits = new Set();
  /** @type {Set<() => void>} */
  #listeners = new Set();
  #timers;
  #timer = null;

  constructor({ timers = globalThis } = {}) {
    this.#timers = timers;
  }

  /** A backup has been waiting for an answer for too long. */
  get silent() {
    return [...this.#waits].some(wait => wait.ticks >= wait.limit);
  }

  /** Called every second while a backup runs, and when one has ended. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /**
   * One backup, from the moment it is its turn. `answered(bytes)`: the storage has answered and now writes that much.
   * The watch only looks on: the promise returned is the backup's own, so nothing that waits for it runs a step later.
   * @template T
   * @param {(answered: (bytes: number) => void) => Promise<T>} work
   * @param {number} [bytes]
   * @returns {Promise<T>}
   */
  run(work, bytes = 0) {
    const wait = { ticks: 0, limit: limitFor(bytes) };
    this.#waits.add(wait);
    this.#timer ??= this.#timers.setInterval(() => {
      for (const running of this.#waits) running.ticks += 1;
      this.#notify();
    }, TICK_MS);
    const ended = () => {
      this.#waits.delete(wait);
      if (!this.#waits.size) {
        this.#timers.clearInterval(this.#timer);
        this.#timer = null;
      }
      this.#notify();
    };
    const saving = work(written => { Object.assign(wait, { ticks: 0, limit: limitFor(written) }); });
    saving.then(ended, ended);
    return saving;
  }

  #notify() {
    for (const listener of [...this.#listeners]) listener();
  }
}

/** `lastVisitKept`: the PDFs of the last visit were not read at this start and are still stored. */
export function storageSilentNotice({ desktop = false, lastVisitKept = false } = {}) {
  return tr("Your changes cannot be backed up or saved right now: the storage on this device does not answer. ") +
    tr("Please stop editing. If this message stays, {v1}. ", { v1: desktop ? tr("restart the app") : tr("reload the page") }) +
    tr("Changes made since the last backup are lost then.") +
    (lastVisitKept ? tr(" PDFs from your last visit are kept and tried again at the next start.") : '');
}
