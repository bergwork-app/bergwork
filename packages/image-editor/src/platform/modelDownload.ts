import { sha256Hex } from '../io/sha256';
import type { ModelRequest } from './hosts/types';
import { readDownload } from './readDownload';

export function matchesModel(bytes: Uint8Array, request: ModelRequest): boolean {
  return bytes.byteLength === request.byteLength && sha256Hex(bytes) === request.sha256;
}

/** Cache-only checks have no sources. Only fully verified bytes may reach either host's cache. */
export async function downloadModelBytes(request: ModelRequest, progress?: (loaded: number, total: number | null) => void,
  signal?: AbortSignal): Promise<Uint8Array | null> {
  signal?.throwIfAborted();
  if (!request.userInitiated || !request.urls?.length) return null;
  let failure: unknown;
  for (const [index, url] of request.urls.entries()) {
    if (index) progress?.(0, request.byteLength);
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, { signal });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error(`Model download failed with HTTP ${response.status}.`);
      }
      const bytes = await readDownload(response, progress, signal, request.byteLength);
      signal?.throwIfAborted();
      if (!matchesModel(bytes, request)) throw new Error('Model size or checksum does not match the manifest.');
      return bytes;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      failure = error;
    }
  }
  throw new Error('Could not download the model. Check your connection and try again.', { cause: failure });
}
