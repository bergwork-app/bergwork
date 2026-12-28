/** More than any model; a length beyond it is not believed. */
const LARGEST = 1024 * 1024 * 1024;

/**
 * Reads a download piece by piece and reports each one, so a progress bar moves. The announced length saves a second copy of a large
 * file but is not trusted: the file may be longer or shorter (compressed on the way, for example). `signal` ends it at once.
 */
export async function readDownload(response: Response, progress?: (loaded: number, total: number | null) => void,
  signal?: AbortSignal, expectedBytes?: number): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const header = Number(response.headers.get('content-length'));
  const total = expectedBytes ?? (Number.isSafeInteger(header) && header > 0 && header <= LARGEST ? header : null);
  if (!response.body) {
    const whole = new Uint8Array(await response.arrayBuffer());
    signal?.throwIfAborted();
    progress?.(whole.byteLength, total);
    return whole;
  }
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', stop, { once: true });
  let target: Uint8Array | null = null, length = 0;
  const beyond: Uint8Array[] = []; // What does not fit the announced length, or everything without one
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (expectedBytes !== undefined && length + value.byteLength > expectedBytes) throw new Error('Model exceeds its declared size.');
      if (total !== null) target ??= new Uint8Array(total);
      const fits = target ? Math.min(value.byteLength, target.byteLength - filled) : 0;
      if (target && fits) { target.set(fits === value.byteLength ? value : value.subarray(0, fits), filled); filled += fits; }
      if (fits < value.byteLength) beyond.push(fits ? value.subarray(fits) : value);
      length += value.byteLength;
      progress?.(length, total);
    }
  } catch (error) { stop(); throw error; } finally { signal?.removeEventListener('abort', stop); }
  if (target && !beyond.length) return filled === target.byteLength ? target : target.slice(0, filled);
  const bytes = new Uint8Array(length);
  if (target) bytes.set(target);
  let at = filled;
  for (const piece of beyond) { bytes.set(piece, at); at += piece.byteLength; }
  return bytes;
}
