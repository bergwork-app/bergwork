// @ts-check

/**
 * Save pressed again while one runs: that one may have taken its state before the last change. One more follows it, however often
 * it was pressed, and only when something is left to save or another place is to be chosen (Save as).
 * @param {{
 *   running: (documentId: string) => Promise<any>,
 *   left: (documentId: string, saved: any) => Promise<'changed' | 'same' | 'gone'>,
 *   save: (options: object) => Promise<any>,
 * }} host `left`: what the finished save left; 'gone' when the document is no longer in front
 */
export function createSaveAgain({ running, left, save }) {
  const waiting = new Map();
  return (documentId, options = {}) => {
    const chooseTarget = options.chooseTarget === true;
    const asked = waiting.get(documentId);
    if (asked) {
      asked.chooseTarget ||= chooseTarget;
      return asked.done;
    }
    const next = { chooseTarget, done: Promise.resolve() };
    waiting.set(documentId, next);
    next.done = (async () => {
      let result, again = false;
      try {
        result = await running(documentId);
        // A failed or cancelled save has said so: nothing follows it by itself.
        const now = result?.saved ? await left(documentId, result) : 'gone';
        again = now === 'changed' || (next.chooseTarget && now === 'same');
      } finally {
        waiting.delete(documentId);
      }
      return again ? save(next.chooseTarget ? { chooseTarget: true } : {}) : result;
    })();
    return next.done;
  };
}
