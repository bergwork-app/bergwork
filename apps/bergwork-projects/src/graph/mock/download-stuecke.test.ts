// Download-Adresse des Mocks (#366) mit Range, große Datei (#367, Windows-Abnahme 0.1.89): jedes Stück baute die ganze
// Datei neu, über ein Zwischen-Array je Byte – 89 MB brauchten 176 s, 176 MB endeten mit „invalid array length“.
// Synthetische Bytes nur im Speicher, keine Bürodaten.
import { describe, expect, it } from "vitest";
import { createMockGraph } from "./server";
import { putFile } from "./store";
import { starte, tempoIt } from "../../testing/tempo";

const MB = 1024 * 1024;

describe("Mock-Download in Stücken (#367)", () => {
  tempoIt("Range-Stücke einer 50-MB-Datei: richtige Bytes, je Stück unter 1 s", async (t) => {
    const mock = createMockGraph();
    const d = [...mock.tenant.drives.values()][0]!;
    const size = 50 * MB;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + (i >>> 16)) & 255;
    const item = putFile(d, d.rootId, "Scan-367.laz", Buffer.from(bytes).toString("base64"), "application/octet-stream");
    const url = `https://graph.microsoft.com/mock-download/${encodeURIComponent(d.id)}/${encodeURIComponent(item.id)}?tempauth=probe`;
    // wie der Download in Rust (src-tauri/src/preview/fetch.rs): 16-MB-Stücke, das letzte kürzer
    const STEP = 16 * MB;
    for (let from = 0; from < size; from += STEP) {
      const to = Math.min(from + STEP, size) - 1;
      const ende = starte("wand");
      const res = await mock.fetch(url, { headers: { range: `bytes=${from}-${to}` } });
      const got = new Uint8Array(await res.arrayBuffer());
      t.unter(`Stück ab ${from / MB} MB`, ende(), 1000);
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${from}-${to}/${size}`);
      expect(got.length).toBe(to - from + 1);
      expect(Buffer.compare(got, bytes.subarray(from, to + 1)), `Bytes ab ${from / MB} MB`).toBe(0);
    }
    // ohne Range: die ganze Datei
    const all = await mock.fetch(url);
    expect(all.status).toBe(200);
    expect(Buffer.compare(new Uint8Array(await all.arrayBuffer()), bytes)).toBe(0);
  });
});
