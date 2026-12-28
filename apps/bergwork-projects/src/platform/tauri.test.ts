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
  it("Android: angetippte Meldung abholen (notify_take)", async () => {
    mockIPC((cmd) => (cmd === "app_info" ? { deviceId: "d", hostName: "", userName: "", platform: "android", version: "0.1.0", sep: "/", mobile: true } : cmd === "notify_take" ? 1234 : null));
    const m = tauriPlatform();
    await m.init();
    expect(await m.notifications!.take()).toBe(1234);
  });
});
