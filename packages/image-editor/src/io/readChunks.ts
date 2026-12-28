/**
 * Each read owns a fresh stream. Let the reader go with it. In WebKitGTK 2.54,
 * releaseLock() can deadlock with garbage collection (WebKit bug 330031).
 */
export async function* readChunks(source: { stream(): ReadableStream<Uint8Array> }): AsyncGenerator<Uint8Array> {
  const reader = source.stream().getReader();
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { complete = true; return; }
      if (value.byteLength) yield value;
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined);
  }
}
