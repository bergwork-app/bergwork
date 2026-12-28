// @ts-check
// One print at a time. An app that prints itself answers only when the printer has everything, seconds after the dialog is
// gone; a second Ctrl+P in that time did nothing and said nothing.

/**
 * @param {{ say: (text: string) => void }} options
 * `run(print)`: `print(handedOver)` calls `handedOver` once the pages are drawn. Asked again after that, the next print follows
 * by itself; before, the first one is still on the screen and nothing is queued. Resolves to whether this call printed.
 */
export function createPrintTurns({ say }) {
  /** @type {'preparing' | 'finishing' | null} */
  let phase = null;
  /** @type {null | ((handedOver: () => void) => Promise<void>)} */
  let next = null;
  const run = async print => {
    if (phase === 'finishing') {
      next = print;
      say('The last print is still being finished. The next one follows.');
      return false;
    }
    if (phase) {
      say('The print is still being prepared.');
      return false;
    }
    phase = 'preparing';
    try {
      await print(() => { phase = 'finishing'; });
    } finally {
      phase = null;
      const following = next;
      next = null;
      if (following) void run(following).catch(() => {});
    }
    return true;
  };
  return { run };
}
