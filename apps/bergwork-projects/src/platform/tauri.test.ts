// Tauri-Plattform gegen @tauri-apps/api/mocks: richtige Befehle, Argumente und Rohdaten.

import { afterEach, describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window ??= globalThis;
const { clearMocks, mockIPC } = await import("@tauri-apps/api/mocks");
const { tauriPlatform } = await import("./tauri");

afterEach(() => clearMocks());

describe("tauriPlatform", () => {
  it("fragt die Fähigkeiten beim Gerät ab (Desktop vs. mobil)", async () => {
    mockIPC((cmd) => (cmd === "app_info" ? { deviceId: "d1", hostName: "PC", userName: "a", platform: "win32", version: "0.1.0", sep: "\\", mobile: false } : null));
    const p = tauriPlatform();
    await p.init();
    expect(p.caps).toEqual({ localFiles: true, windowControls: true, reveal: true, mobile: false });
    expect(p.files).toBeDefined();
    mockIPC((cmd) => (cmd === "app_info" ? { deviceId: "d2", hostName: "", userName: "", platform: "android", version: "0.1.0", sep: "/", mobile: true } : null));
    const m = tauriPlatform();
    await m.init();
    expect(m.caps.localFiles).toBe(false);
    expect(m.files).toBeUndefined();
    expect(m.window).toBeUndefined();
  });

  it("Android: Zustand und Journal als Text (postMessage kennt keine Rohdaten), Rohdaten-Antwort als Zahlenfeld", async () => {
    const calls: { cmd: string; payload: unknown }[] = [];
    mockIPC((cmd, payload) => {
      calls.push({ cmd, payload });
      if (cmd === "app_info") return { deviceId: "d", hostName: "", userName: "", platform: "android", version: "0.1.0", sep: "/", mobile: true };
      if (cmd === "state_journal") return [97, 10, 98];
      return null;
    });
    const p = tauriPlatform();
    await p.init();
    await p.saveState('{"a":1}');
    expect(calls.find((c) => c.cmd === "state_save")!.payload).toEqual({ text: '{"a":1}' });
    await p.journal!.append(["x", "y"]);
    expect(calls.find((c) => c.cmd === "state_append")!.payload).toEqual({ text: "x\ny" });
    expect(await p.journal!.load()).toEqual(["a", "b"]);
  });

  it("speichert den Zustand als Rohdaten und schreibt Dateien mit Zielpfad im Header", async () => {
    const calls: { cmd: string; payload: unknown; headers?: unknown }[] = [];
    mockIPC((cmd, payload) => {
      calls.push({ cmd, payload });
      if (cmd === "files_write") return { size: 3, mtimeMs: 1 };
      if (cmd === "files_scan") return [{ rel: "a", kind: "folder", size: 0, mtimeMs: 1, birthtimeMs: 1 }];
      if (cmd === "files_apply") return [{ ok: true }];
      return null;
    });
    // mockIPC reicht die Optionen (Header) nicht weiter: hier mitschneiden
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown, o?: { headers?: unknown }) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const inner = internals.invoke;
    internals.invoke = (c, a, o) => {
      if (c === "files_write") calls.push({ cmd: "headers", payload: null, headers: o?.headers });
      return inner(c, a, o);
    };
    const p = tauriPlatform();
    await p.saveState('{"a":1}');
    expect(calls[0]!.cmd).toBe("state_save");
    expect(new TextDecoder().decode(calls[0]!.payload as Uint8Array)).toBe('{"a":1}');
    await expect(p.files!.write("C:\\Ablage\\ä b.txt", new Uint8Array([1, 2, 3]))).resolves.toEqual({ size: 3, mtimeMs: 1 });
    expect(calls[1]!.headers).toEqual({ "x-bergwork-path": encodeURIComponent("C:\\Ablage\\ä b.txt") });
    expect(calls[2]!.cmd).toBe("files_write");
    calls.splice(1, 1);
    await expect(p.files!.scan("/a", undefined)).resolves.toHaveLength(1);
    expect(calls[2]).toMatchObject({ cmd: "files_scan", payload: { root: "/a", rel: null } });
    await p.files!.apply([{ op: "trash", id: "f1", path: "/a/x", members: [] }]);
    expect(calls[3]).toMatchObject({ cmd: "files_apply", payload: { ops: [{ op: "trash", id: "f1", path: "/a/x", members: [] }] } });
    await p.openUrl("https://graph.microsoft.com");
    expect(calls[4]).toMatchObject({ cmd: "open_url", payload: { url: "https://graph.microsoft.com" } });
  });
  describe("große Inhalte in Stücken (#444)", () => {
    const MIB = 1024 * 1024;
    const gross = Uint8Array.from({ length: 2 * MIB + 5 }, (_, i) => i % 251);
    type Ruf = { cmd: string; payload: unknown; headers: Record<string, string> };
    function mitschneiden(antwort: (cmd: string, payload: Record<string, unknown>) => unknown): Ruf[] {
      const rufe: Ruf[] = [];
      mockIPC((cmd, payload) => antwort(cmd, payload as Record<string, unknown>));
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown, o?: { headers?: Record<string, string> }) => Promise<unknown> } }).__TAURI_INTERNALS__;
      const inner = internals.invoke;
      internals.invoke = (cmd, payload, o) => {
        rufe.push({ cmd, payload, headers: o?.headers ?? {} });
        return inner(cmd, payload, o);
      };
      return rufe;
    }

    it("Android: Download ohne lokale Ablage in kleinen Zahlenfeldern, Öffnen und Teilen", async () => {
      const path = "bw-download:123/Brief (2).pdf";
      const rufe = mitschneiden((cmd) => cmd === "app_info" ? { platform: "android", mobile: true } : cmd === "downloads_save" ? path : null);
      const p = tauriPlatform();
      await p.init();
      expect(p.files).toBeUndefined();
      const blob = new Blob([gross]);
      blob.arrayBuffer = () => Promise.reject(new Error("ganze Datei gelesen"));
      expect(await p.downloads!.save("Brief.pdf", blob)).toBe(path);
      const teile = rufe.filter((r) => r.cmd === "transfer_part");
      expect(teile.length).toBeGreaterThan(2);
      let offset = 0;
      for (const r of teile) {
        expect(r.headers["x-bergwork-offset"]).toBe(String(offset));
        expect(Array.isArray(r.payload)).toBe(true);
        const bytes = Uint8Array.from(r.payload as number[]);
        expect(bytes.length).toBeLessThanOrEqual(128 * 1024);
        expect(bytes.every((v, i) => v === gross[offset + i])).toBe(true);
        offset += bytes.length;
      }
      expect(offset).toBe(gross.length);
      expect(rufe.at(-1)).toMatchObject({ cmd: "downloads_save", headers: { "x-bergwork-name": "Brief.pdf", "x-bergwork-transfer": teile[0]!.headers["x-bergwork-transfer"], "x-bergwork-size": String(gross.length) } });
      await p.downloads!.open(path, true);
      expect(rufe.at(-1)).toMatchObject({ cmd: "downloads_open", payload: { path, reveal: true } });
    });

    it("Android: Protokoll-ZIP bietet das Teilen sofort an und zeigt den wirklichen Namen", async () => {
      const path = "bw-download:123/Protokoll (2).zip";
      const rufe = mitschneiden((cmd) => cmd === "app_log_bundle" ? path : null);
      const { saveLogBundle } = await import("./diagnostics");
      const result = await saveLogBundle();
      expect(result.path).toBe("Downloads/Protokoll (2).zip");
      expect(rufe.filter((r) => r.cmd === "downloads_open")).toMatchObject([{ payload: { path, reveal: true } }]);
      await result.open!(false);
      expect(rufe.at(-1)).toMatchObject({ cmd: "downloads_open", payload: { path, reveal: false } });
    });

    it("Android: Abbrechen während der Übergabe gibt keinen Download frei", async () => {
      let canceled = false;
      const rufe = mitschneiden((cmd) => {
        if (cmd === "app_info") return { platform: "android", mobile: true };
        if (cmd === "transfer_part") canceled = true;
      });
      const p = tauriPlatform();
      await p.init();
      await expect(p.downloads!.save("Probe.bin", new Blob([gross]), () => canceled)).rejects.toMatchObject({ name: "AbortError" });
      expect(rufe.filter((r) => r.cmd === "transfer_part")).toHaveLength(1);
      expect(rufe.at(-1)?.cmd).toBe("transfer_drop");
      expect(rufe.some((r) => r.cmd === "downloads_save")).toBe(false);
    });

    it("Android: Abbruch räumt den angefangenen Download weg", async () => {
      const rufe = mitschneiden((cmd) => {
        if (cmd === "app_info") return { platform: "android", mobile: true };
        if (cmd === "transfer_part") throw new Error("abgebrochen");
      });
      const p = tauriPlatform();
      await p.init();
      await expect(p.downloads!.save("Brief.pdf", new Blob([gross]))).rejects.toThrow("abgebrochen");
      expect(rufe.at(-1)?.cmd).toBe("transfer_drop");
      expect(rufe.some((r) => r.cmd === "downloads_save")).toBe(false);
    });

    it("schreibt erst die Stücke, dann den Befehl mit Kennung, Länge und allen Angaben", async () => {
      const rufe = mitschneiden((cmd) => (cmd === "files_write" ? { size: gross.length, mtimeMs: 1 } : null));
      await tauriPlatform().files!.write("/a/Punkte.las", gross, { createNew: true, modifiedMs: 5 });
      expect(rufe.map((r) => r.cmd)).toEqual(["transfer_part", "transfer_part", "transfer_part", "files_write"]);
      const teile = rufe.slice(0, 3);
      expect(teile.map((r) => r.headers["x-bergwork-offset"])).toEqual(["0", String(MIB), String(2 * MIB)]);
      expect(teile.map((r) => (r.payload as Uint8Array).byteLength)).toEqual([MIB, MIB, 5]);
      expect(await new Blob(teile.map((r) => r.payload as Uint8Array<ArrayBuffer>)).arrayBuffer()).toEqual(gross.buffer);
      const id = teile[0]!.headers["x-bergwork-transfer"];
      expect(id).toBeTruthy();
      expect(rufe[3]!.headers).toEqual({ "x-bergwork-path": encodeURIComponent("/a/Punkte.las"), "x-bergwork-new": "1", "x-bergwork-mtime": "5", "x-bergwork-transfer": id, "x-bergwork-size": String(gross.length) });
      expect((rufe[3]!.payload as Uint8Array).byteLength).toBe(0);
    });

    it("bricht die Übergabe ab, folgt kein Schreiben; der Rest wird verworfen und der Fehler gemeldet", async () => {
      let n = 0;
      const rufe = mitschneiden((cmd) => {
        if (cmd === "transfer_part" && (n += 1) === 2) throw "Datenträger voll";
        return null;
      });
      await expect(tauriPlatform().files!.saveDownload!("a.zip", gross)).rejects.toBe("Datenträger voll");
      expect(rufe.map((r) => r.cmd)).toEqual(["transfer_part", "transfer_part", "transfer_drop"]);
      expect(rufe[2]!.payload).toEqual({ id: rufe[0]!.headers["x-bergwork-transfer"] });
    });

    it("holt große DXF-Vorschauen in Stücken und räumt auch bei Lesefehlern auf", async () => {
      for (const fehler of [false, true]) {
        const rufe = mitschneiden((cmd, p) => {
          if (cmd === "preview_dwg") return { size: gross.length, mtimeMs: 1 };
          if (cmd !== "transfer_read_part") return null;
          if (fehler) throw "abgebrochen";
          return gross.slice(p.offset as number, Number(p.offset) + Number(p.length)).buffer;
        });
        const lesen = tauriPlatform().files!.preview!.dwgToDxf("a.dwg");
        if (fehler) await expect(lesen).rejects.toBe("abgebrochen");
        else {
          const bytes = await lesen;
          expect(bytes.length).toBe(gross.length);
          expect(bytes.every((v, i) => v === gross[i])).toBe(true);
        }
        const id = (rufe[0]!.payload as { id: string }).id;
        expect(id).toBeTruthy();
        expect(rufe[0]!.payload).toEqual({ path: "a.dwg", max: MIB, id });
        expect(rufe.slice(1, -1).map((r) => r.payload)).toEqual((fehler ? [0] : [0, MIB, 2 * MIB]).map((offset) => ({
          id, offset, length: Math.min(MIB, gross.length - offset), stamp: { size: gross.length, mtimeMs: 1 },
        })));
        expect(rufe.at(-1)?.cmd).toBe("transfer_drop");
        expect(rufe.at(-1)?.payload).toEqual({ id });
      }
    });

    it("kleine DXF-Vorschau bleibt eine einzelne Antwort", async () => {
      const rufe = mitschneiden(() => [48, 10]);
      expect(await tauriPlatform().files!.preview!.dwgToDxf("a.dwg")).toEqual(new Uint8Array([48, 10]));
      expect(rufe.map((r) => r.cmd)).toEqual(["preview_dwg"]);
    });

    it("liest große Dateien in Stücken und fängt bei einer Änderung von vorn an", async () => {
      let geaendert = true;
      const rufe = mitschneiden((cmd, p) => {
        if (cmd === "files_read") return { size: gross.length, mtimeMs: 7 };
        if (cmd !== "files_read_part") return null;
        const offset = p.offset as number;
        if (offset === MIB && geaendert) {
          geaendert = false;
          throw "changed";
        }
        return gross.slice(offset, offset + (p.length as number)).buffer;
      });
      const out = await tauriPlatform().files!.read("/a/Punkte.las", { download: true });
      expect(out.byteLength).toBe(gross.length);
      expect(out.every((b, i) => b === gross[i])).toBe(true);
      expect(rufe.map((r) => r.cmd)).toEqual(["files_read", "files_read_part", "files_read_part", "files_read", "files_read_part", "files_read_part", "files_read_part"]);
      expect(rufe[1]!.payload).toEqual({ path: "/a/Punkte.las", download: true, offset: 0, length: MIB, stamp: { size: gross.length, mtimeMs: 7 } });
    });
  });
  it("Android: angetippte Meldung abholen (notify_take)", async () => {
    mockIPC((cmd) => (cmd === "app_info" ? { deviceId: "d", hostName: "", userName: "", platform: "android", version: "0.1.0", sep: "/", mobile: true } : cmd === "notify_take" ? 1234 : null));
    const m = tauriPlatform();
    await m.init();
    expect(await m.notifications!.take()).toBe(1234);
  });
});
