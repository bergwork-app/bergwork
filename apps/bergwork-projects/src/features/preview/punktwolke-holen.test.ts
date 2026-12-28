// #366: Punktwolke nur online für die Draufsicht holen – Stufenwahl (vorher nie „eigene Darstellung“), Download über
// die Download-Adresse (seit #366b in Rust: Range, Drosselung, Fortsetzen prüft src-tauri/src/preview/fetch.rs; hier
// der Teil der Seite: Adresse holen, abgelaufene einmal erneuern, Abbrechen), Platzhalter hydrieren, ein Download
// zugleich. Synthetische Bytes, keine Bürodaten.

import { afterEach, describe, expect, it } from "vitest";
import { platform } from "../../platform";
import type { PreviewApi } from "../../platform/types";
import { stagesFor } from "./FilePreview";
import { bytesSource, type PreviewSource } from "./source";
import { FetchCanceled, autoFetch, fetchPointCloud, fetchWay, tuning, type FetchDeps } from "./punktwolke-holen";

const MB = 1024 * 1024;
const WEB = "https://contoso.sharepoint.com/sites/Projekte/P1/Scan.laz";
const online = (size: number, extra: Partial<PreviewSource> = {}): PreviewSource => ({ ...bytesSource("Scan.laz", new Uint8Array(0)), key: `f1@etag-${size}`, size, onlineOnly: true, webUrl: WEB, ...extra });
const env = (o: Partial<{ graph: boolean; windows: boolean; native: boolean }> = {}) => ({ graph: false, windows: false, native: false, ...o });

describe("Rückfallkette: Punktwolke nur online (#366)", () => {
  it("mit Rust und Microsoft 365 bzw. als Platzhalter: eigene Darstellung (Karte „Draufsicht laden“) vor dem Microsoft-Bild", () => {
    // bis 0.1.88: ["m365", "none"] – die Ersatzkarte ohne Weg zur Draufsicht
    expect(stagesFor(online(50 * MB), "pointcloud", env({ graph: true, native: true, windows: true }))).toEqual(["own", "m365", "none"]);
    expect(stagesFor(online(50 * MB, { webUrl: null, cloudPath: "C:\\OneDrive\\P1\\Scan.laz" }), "pointcloud", env({ native: true }))).toEqual(["own", "none"]);
    expect(stagesFor(online(2 * 1024 * MB), "pointcloud", env({ graph: true, native: true }))).toEqual(["own", "m365", "none"]);
  });

  it("ohne Rust (Browser, Handy) bzw. ohne Weg zur Datei bleibt es beim Microsoft-Bild", () => {
    expect(stagesFor(online(50 * MB), "pointcloud", env({ graph: true }))).toEqual(["m365", "none"]);
    expect(stagesFor(online(50 * MB), "pointcloud", env({ native: true }))).toEqual(["none"]);
    // DWG unverändert
    expect(stagesFor(online(50 * MB, { name: "Plan.dwg" }), "dwg", env({ graph: true, native: true }))).toEqual(["m365", "none"]);
  });
});

/** Rust-Seite als Attrappe: Zwischenspeicher, Download je Aufruf nach Drehbuch, Platzhalter mit gelesenen Stücken */
function fakeRust(size: number, script: (call: number, url: string) => { path?: string; expired?: number; canceled?: boolean } | "wait" = () => ({})) {
  const done = new Set<string>();
  const calls: { url: string; size: number }[] = [];
  const reads: [number, number][] = [];
  let cancels = 0;
  const api: PreviewApi = {
    dwgToDxf: async () => new Uint8Array(),
    pointCloud: async () => {
      throw new Error("nicht hier");
    },
    shellImage: async () => null,
    tempFile: async (name) => `/tmp/${name}`,
    hydrate: async (_path, offset, length) => {
      reads.push([offset, length]);
      return Math.max(0, Math.min(length, size - offset));
    },
    cache: {
      status: async (key) => ({ path: done.has(key) ? `/cache/${key}.laz` : null, part: 0 }),
      fetch: async (key, _name, url, total, progress, signal) => {
        calls.push({ url, size: total });
        const step = script(calls.length, url);
        if (step === "wait") {
          // läuft, bis die Seite abbricht (Rust: preview_cache_cancel)
          progress(total / 2, total);
          if (!signal.aborted) await new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
          cancels += 1;
          return { canceled: true };
        }
        if (step.expired || step.canceled) return step;
        progress(total, total);
        done.add(key);
        return { path: `/cache/${key}.laz` };
      },
      discard: async () => undefined,
    },
  };
  return { api, calls, reads, cancels: () => cancels };
}

/** Download-Adressen wie Graph: je Abruf eine neue */
function links(size: number) {
  let n = 0;
  const deps: FetchDeps = { downloadUrl: async () => ({ url: `https://contoso.sharepoint.com/_layouts/15/download.aspx?tempauth=${(n += 1)}`, size }) };
  return { deps, count: () => n };
}

describe("Holen (#366)", () => {
  const SIZE = 160 * 1024;
  const saved = { files: platform.files, step: tuning.step, autoMax: tuning.autoMax };
  const use = (rust: ReturnType<typeof fakeRust>) => (platform.files = { ...(platform.files ?? {}), preview: rust.api } as typeof platform.files);
  afterEach(() => {
    platform.files = saved.files;
    tuning.step = saved.step;
    tuning.autoMax = saved.autoMax;
  });

  it("Weg je Fall: Platzhalter hydrieren, sonst Download (nur angemeldet), Schwelle 100 MB für das Laden von selbst", () => {
    use(fakeRust(SIZE));
    expect(fetchWay(online(50 * MB, { cloudPath: "C:\\OneDrive\\Scan.laz" }), { graph: false })).toBe("hydrate");
    expect(fetchWay(online(50 * MB), { graph: true })).toBe("download");
    expect(fetchWay(online(50 * MB), { graph: false })).toBeNull();
    expect(autoFetch(online(100 * MB))).toBe(true);
    expect(autoFetch(online(100 * MB + 1))).toBe(false);
    expect(autoFetch(online(NaN, { size: undefined }))).toBe(false);
  });

  it("Download: Adresse über Graph, Laden in Rust mit Größe laut Graph, Fortschritt; zweites Mal aus dem Zwischenspeicher", async () => {
    const rust = fakeRust(SIZE);
    use(rust);
    const l = links(SIZE);
    const seen: number[] = [];
    const got = await fetchPointCloud(online(SIZE), (d) => seen.push(d), new AbortController().signal, l.deps);
    expect(got).toEqual({ path: `/cache/f1@etag-${SIZE}.laz`, hydrate: false });
    expect(rust.calls).toEqual([{ url: "https://contoso.sharepoint.com/_layouts/15/download.aspx?tempauth=1", size: SIZE }]);
    expect(seen).toEqual([0, SIZE]);
    expect((await fetchPointCloud(online(SIZE), () => undefined, new AbortController().signal, l.deps)).path).toBe(got.path);
    expect(rust.calls.length).toBe(1);
    expect(l.count()).toBe(1);
  });

  it("abgelaufene Adresse: einmal eine neue holen, Rust setzt fort; zweimal hintereinander: Fehler (Karte „Erneut versuchen“)", async () => {
    const renew = fakeRust(SIZE, (n) => (n === 1 ? { expired: 403 } : {}));
    use(renew);
    const l = links(SIZE);
    await fetchPointCloud(online(SIZE), () => undefined, new AbortController().signal, l.deps);
    expect(renew.calls.map((c) => c.url.slice(-1))).toEqual(["1", "2"]);
    const gone = fakeRust(SIZE, () => ({ expired: 410 }));
    use(gone);
    await expect(fetchPointCloud(online(SIZE, { key: "f2@x" }), () => undefined, new AbortController().signal, links(SIZE).deps)).rejects.toThrow("HTTP 410");
    expect(gone.calls.length).toBe(2);
  });

  it("Abbrechen: Rust bekommt den Abbruch, FetchCanceled", async () => {
    const rust = fakeRust(SIZE, () => "wait");
    use(rust);
    const ctrl = new AbortController();
    const run = fetchPointCloud(online(SIZE), (d) => d > 0 && ctrl.abort(), ctrl.signal, links(SIZE).deps);
    await expect(run).rejects.toBeInstanceOf(FetchCanceled);
    expect(rust.cancels()).toBe(1);
  });

  it("Platzhalter: liest Stück für Stück bis zum Ende (OneDrive holt die Datei), Draufsicht dann auch als Platzhalter erlaubt", async () => {
    const rust = fakeRust(SIZE);
    use(rust);
    tuning.step = 64 * 1024;
    const seen: number[] = [];
    const got = await fetchPointCloud(online(SIZE, { cloudPath: "C:\\OneDrive\\P1\\Scan.laz" }), (d) => seen.push(d), new AbortController().signal, links(SIZE).deps);
    expect(got).toEqual({ path: "C:\\OneDrive\\P1\\Scan.laz", hydrate: true });
    expect(rust.reads.map(([o]) => o)).toEqual([0, 64 * 1024, 128 * 1024, SIZE]);
    expect(seen.at(-1)).toBe(SIZE);
  });

  it("ein Download zugleich: der zweite beginnt erst nach dem ersten", async () => {
    use(fakeRust(SIZE));
    const order: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const l = links(SIZE);
    const first = fetchPointCloud(online(SIZE), () => undefined, new AbortController().signal, { downloadUrl: async (u) => (order.push("a"), await gate, l.deps.downloadUrl(u)) });
    const second = fetchPointCloud(online(SIZE, { key: "f2@x" }), () => undefined, new AbortController().signal, { downloadUrl: async (u) => (order.push("b"), l.deps.downloadUrl(u)) });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["a"]);
    open();
    await Promise.all([first, second]);
    expect(order).toEqual(["a", "b"]);
  });
});
