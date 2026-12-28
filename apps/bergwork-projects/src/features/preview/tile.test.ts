// Kachelbilder aus der Vorschau: Vorschaubild über wenige Ausschnitte statt der ganzen Datei, Größengrenzen,
// „nur online“ liest nie, Warteschlange mit Verzögerung und Abbruch beim Wegscrollen.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import type { FileNode } from "../../domain/types";
import type { PreviewSource } from "./source";

/** Quellen je Datei-ID (statt Zustand und Platte); `reads` zählt gelesene Bytes */
const sources = new Map<string, PreviewSource>();
vi.mock("./source", () => ({ nodeSource: (node: FileNode) => sources.get(node.id)! }));

const { dwgThumbByRange, zipThumbByRange, embeddedTile, requestTile, tileImage, tileQueueState, TILE_DELAY_MS, TILE_PARALLEL, TILE_READ_MAX } = await import("./tile");
const { dwgThumbnail, zipThumbnail } = await import("./embedded");

let fs: { readFileSync(path: URL): Uint8Array };
beforeAll(async () => {
  fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as typeof fs;
});
const fixture = (name: string) => new Uint8Array(fs.readFileSync(new URL(`../../../tests/fixtures/preview/${name}`, import.meta.url)));

function counted(bytes: Uint8Array) {
  const log = { bytes: 0, calls: 0 };
  const read = async (offset: number, length: number) => {
    log.calls += 1;
    const part = bytes.subarray(offset, offset + length);
    log.bytes += part.length;
    return part;
  };
  return { read, log };
}

/** zufällige, nicht komprimierbare Füllung (große Folien, Bilder im Dokument) */
function noise(n: number) {
  const out = new Uint8Array(n);
  let x = 2463534242;
  for (let i = 0; i < n; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 255;
  }
  return out;
}

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 192, 1, 0, 1, 1, 0x11, 0, ...Array.from({ length: 300 }, (_, i) => i % 7), 0xff, 0xd9]);

describe("Vorschaubild über Ausschnitte", () => {
  it("DWG: gleiches Bild wie aus der ganzen Datei, gelesen nur Kopf, Bildbereich und Bild", async () => {
    const dwg = fixture("sample.dwg");
    const { read, log } = counted(dwg);
    const got = await dwgThumbByRange(read);
    const whole = dwgThumbnail(dwg);
    expect(whole).not.toBeNull();
    expect(got?.mime).toBe(whole!.mime);
    expect(got?.data).toEqual(whole!.data);
    expect(log.calls).toBe(4);
    expect(log.bytes).toBeLessThan(dwg.length / 50);
  });

  it("ZIP: Vorschaubild gespeichert oder komprimiert, nur Verzeichnis und der eine Eintrag gelesen", async () => {
    for (const level of [0, 6] as const) {
      const pptx = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "ppt/media/image1.png": [noise(3_000_000), { level: 0 }], "docProps/thumbnail.jpeg": [JPEG, { level }] }, { comment: "Kommentar am Ende" });
      const { read, log } = counted(pptx);
      const got = await zipThumbByRange(read, pptx.length);
      expect(got).toMatchObject({ mime: "image/jpeg", from: "office" });
      expect(got!.data).toEqual(zipThumbnail(pptx)!.data);
      expect(log.bytes).toBeLessThan(70_000);
    }
    const odt = zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text"), "Thumbnails/thumbnail.png": strToU8("PNG-Daten") });
    expect((await zipThumbByRange(counted(odt).read, odt.length))?.from).toBe("odf");
  });

  it("ohne Vorschaubild, kein ZIP oder zu groß: nichts", async () => {
    const docx = zipSync({ "word/document.xml": strToU8("<w/>") });
    expect(await zipThumbByRange(counted(docx).read, docx.length)).toBeNull();
    const junk = noise(5000);
    expect(await zipThumbByRange(counted(junk).read, junk.length)).toBeNull();
    expect(await dwgThumbByRange(counted(junk).read)).toBeNull();
    const huge = zipSync({ "docProps/thumbnail.jpeg": [noise(4_100_000), { level: 0 }] });
    expect(await zipThumbByRange(counted(huge).read, huge.length)).toBeNull();
  });
});

function source(name: string, bytes: Uint8Array | null, extra: Partial<PreviewSource> = {}) {
  const calls = { bytes: 0 };
  const src: PreviewSource = {
    key: `${name}@1`,
    name,
    size: bytes?.length,
    origin: "file",
    bytes: async () => {
      calls.bytes += 1;
      return bytes;
    },
    ...extra,
  };
  return { src, calls };
}

describe("Stufe „in der Datei“", () => {
  const pptx = zipSync({ "docProps/thumbnail.jpeg": JPEG });
  it("Web (ohne Ausschnitte): ganze Datei nur bis zur Grenze", async () => {
    const small = source("Folien.pptx", pptx);
    expect((await embeddedTile(small.src))?.mime).toBe("image/jpeg");
    const big = source("Groß.pptx", pptx, { size: TILE_READ_MAX + 1 });
    expect(await embeddedTile(big.src)).toBeNull();
    expect(big.calls.bytes).toBe(0);
  });
  it("„nur online“ und Arten ohne Vorschaubild lesen nie", async () => {
    const online = source("Folien.pptx", pptx, { onlineOnly: true, range: async () => pptx });
    expect(await embeddedTile(online.src)).toBeNull();
    expect(online.calls.bytes).toBe(0);
    const pdf = source("Plan.pdf", pptx);
    expect(await embeddedTile(pdf.src)).toBeNull();
    expect(pdf.calls.bytes).toBe(0);
  });
});

describe("Warteschlange", () => {
  const node = (id: string, name: string) => ({ id, rootId: "r", parentId: null, name, kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "u" }) as FileNode;

  it("Kachelbild als Blob aus dem Vorschaubild; ohne Quelle nichts", async () => {
    sources.set("a", source("Folien.pptx", zipSync({ "docProps/thumbnail.jpeg": JPEG })).src);
    const got = await tileImage(node("a", "Folien.pptx"));
    expect(got && "blob" in got && got.blob.type).toBe("image/jpeg");
    sources.set("b", source("Bericht.pdf", null).src);
    expect(await tileImage(node("b", "Bericht.pdf"))).toBeNull();
  });

  it("weggescrollt vor der Verzögerung: startet nicht; sonst höchstens TILE_PARALLEL zugleich", async () => {
    vi.useFakeTimers();
    try {
      const reads: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      for (const id of ["1", "2", "3", "4"]) {
        const s = source(`F${id}.pptx`, zipSync({ "docProps/thumbnail.jpeg": JPEG })).src;
        sources.set(id, { ...s, key: `q${id}`, bytes: async () => (reads.push(id), await gate, s.bytes()) });
      }
      const gone = new AbortController();
      const skipped = requestTile(node("1", "F1.pptx"), gone.signal);
      gone.abort();
      expect(await skipped).toBeNull();
      const live = ["2", "3", "4"].map((id) => requestTile(node(id, `F${id}.pptx`), new AbortController().signal));
      await vi.advanceTimersByTimeAsync(TILE_DELAY_MS + 1);
      expect(tileQueueState().running).toBe(TILE_PARALLEL);
      expect(reads).not.toContain("1");
      release();
      const done = await Promise.all(live);
      expect(done.every((r) => r && "blob" in r)).toBe(true);
      expect(tileQueueState()).toEqual({ running: 0, waiting: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
