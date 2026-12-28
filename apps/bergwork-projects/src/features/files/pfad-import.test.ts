// #305: Hineinziehen aus dem Explorer über echte Pfade. Die Rust-Seite (dropweg.rs) ist hier gestellt; geprüft wird
// der Ablauf der Seite: Rückfall ohne Pfade, Kopie mit Auswahl, Unlesbares mit genau einer Meldung, Rückfrage.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { sources: string[]; dest: string; resolution: string }[] = [];
let paths: (string | null)[] | null = null;
let listing: { rel: string; size: number; mtimeMs: number; error?: string }[] = [];
let result = { tops: [] as string[], files: 0, skipped: 0, failed: [] as [string, string][], canceled: false };
/** Ablage vom OneDrive-Client geführt: neue Ordner online zuerst (#346) */
let onlineZuerst = false;

vi.mock("../../platform", () => ({
  isNative: true,
  initPlatform: async () => {},
  takeBootState: () => null,
  takeBootJournal: () => null,
  platform: {
    caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
    init: async () => {},
    loadState: async () => null,
    saveState: async () => {},
    openUrl: async () => {},
    kind: "tauri",
    info: { deviceId: "dev", sep: "\\", platform: "windows" },
    files: {
      dropPaths: async () => paths,
      dropList: async () => listing,
      importPaths: async (sources: string[], dest: string, resolution: string) => (calls.push({ sources, dest, resolution }), result),
      copyProgress: async () => 0,
      copyCancel: async () => undefined,
    },
  },
}));
vi.mock("../../platform/filesync", () => ({
  targetDirPath: () => "C:\\Projekt",
  ordnerOnlineZuerst: () => onlineZuerst,
  listForUpload: async () => undefined,
  rescanFolder: async () => true,
}));

const { importDropped } = await import("./pfad-import");
const { getTransfers, resetTransfers } = await import("../../platform/transfers");
const { getHinweise, resetHinweise } = await import("../../platform/hinweise");
const { startDemo, getState } = await import("../../store/store");
const { projectDropTarget } = await import("../../domain/files-drop");

const target = () => projectDropTarget(getState(), getState().projects.find((p) => projectDropTarget(getState(), p.id))!.id)!;
const ui = (answer: "keep-both" | "replace" | "skip" | null = "keep-both") => ({ asked: [] as string[][], selected: [] as string[][], seite: [] as string[][], ask(n: string[]) { this.asked.push(n); return Promise.resolve(answer); }, select(n: string[]) { this.selected.push(n); }, bySeite(n: string[]) { this.seite.push(n); } });

describe("Hineinziehen über echte Pfade (#305)", () => {
  beforeEach(() => {
    startDemo();
    resetTransfers();
    resetHinweise();
    calls.length = 0;
    onlineZuerst = false;
    paths = ["C:\\quelle\\Tief"];
    listing = [{ rel: "Tief/", size: 0, mtimeMs: 0 }, { rel: "Tief/kurz.dxf", size: 4, mtimeMs: 0 }];
    result = { tops: ["Tief"], files: 1, skipped: 0, failed: [], canceled: false };
  });

  it("ohne Pfade (kein WebView2-Eintrag): false, die Seite liest selbst ein", async () => {
    paths = null;
    expect(await importDropped("x", ["Tief"], target(), ui())).toBe(false);
    expect(calls).toEqual([]);
  });

  it("Ordner in eine Ablage, die der OneDrive-Client führt (#346): nicht über Rust auf die Platte, die Seite liest alles ein (Ordner online zuerst)", async () => {
    onlineZuerst = true;
    paths = ["C:\\quelle\\Tief", "C:\\quelle\\plan.pdf"];
    listing = [{ rel: "Tief/", size: 0, mtimeMs: 0 }, { rel: "Tief/kurz.dxf", size: 4, mtimeMs: 0 }, { rel: "plan.pdf", size: 9, mtimeMs: 0 }];
    const u = ui();
    expect(await importDropped("x", ["Tief", "plan.pdf"], target(), u)).toBe(true);
    expect(calls).toEqual([]);
    expect(u.seite).toEqual([["Tief", "plan.pdf"]]);
    expect(u.asked).toEqual([]);
    expect(getTransfers().filter((x) => x.state !== "done")).toEqual([]);
  });

  it("nur Dateien in eine solche Ablage: weiter über Rust (Dateien lokal zuerst)", async () => {
    onlineZuerst = true;
    paths = ["C:\\quelle\\plan.pdf"];
    listing = [{ rel: "plan.pdf", size: 9, mtimeMs: 0 }];
    result = { tops: ["plan.pdf"], files: 1, skipped: 0, failed: [], canceled: false };
    expect(await importDropped("x", ["plan.pdf"], target(), ui())).toBe(true);
    expect(calls).toEqual([{ sources: ["C:\\quelle\\plan.pdf"], dest: "C:\\Projekt", resolution: "keep-both" }]);
  });

  it("kopiert über Rust in den Ordner, Eintrag in den Aktivitäten, Angekommenes ausgewählt", async () => {
    const u = ui();
    expect(await importDropped("x", ["Tief"], target(), u)).toBe(true);
    expect(calls).toEqual([{ sources: ["C:\\quelle\\Tief"], dest: "C:\\Projekt", resolution: "keep-both" }]);
    expect(getTransfers()[0]).toMatchObject({ kind: "copy", state: "done", total: 4 });
    expect(u.selected).toEqual([["Tief"]]);
    expect(getHinweise()).toEqual([]);
  });

  it("Unlesbares (Pfad über 260 Zeichen): der Rest kommt an, genau eine Meldung mit dem Namen", async () => {
    listing.push({ rel: "Tief/sehr lang/x.dxf", size: 0, mtimeMs: 0, error: "Zugriff verweigert" });
    result.failed = [["Tief/kaputt.dxf", "Das System kann die Datei nicht finden"]];
    await importDropped("x", ["Tief"], target(), ui());
    expect(getTransfers()[0]!.state).toBe("done");
    const h = getHinweise();
    expect(h.length).toBe(1);
    expect(JSON.stringify(h[0])).toContain("x.dxf");
  });

  it("nichts angekommen: nur der Fehler in den Aktivitäten mit dem Namen, kein Hinweis", async () => {
    result = { tops: [], files: 0, skipped: 0, failed: [["Tief", "Zugriff verweigert"]], canceled: false };
    await importDropped("x", ["Tief"], target(), ui());
    expect(getTransfers()[0]).toMatchObject({ state: "error" });
    expect(getTransfers()[0]!.error).toContain("Tief");
    expect(getHinweise()).toEqual([]);
  });

  it("Rückfrage bei gleichen Namen geschlossen: nichts kopiert", async () => {
    const s = getState();
    const t = target();
    const { mutate } = await import("../../store/store");
    const { createFolder } = await import("../../domain/files");
    mutate("vorhanden", (d) => void createFolder(d, t.rootId, t.parentId, "Tief"));
    const { createFile } = await import("../../domain/files");
    mutate("vorhanden", (d) => {
      const f = d.files.find((x) => x.rootId === t.rootId && x.parentId === t.parentId && x.name === "Tief")!;
      createFile(d, { rootId: t.rootId, parentId: f.id, name: "kurz.dxf", content: { type: "text", text: "alt" } });
    });
    void s;
    const u = ui(null);
    expect(await importDropped("x", ["Tief"], t, u)).toBe(true);
    expect(u.asked).toEqual([["kurz.dxf"]]);
    expect(calls).toEqual([]);
  });

  it("gemischt (Leitstand 04:47): Einträge ohne echten Pfad liest die Seite, die mit Pfad kopiert Rust", async () => {
    paths = [null, "C:\\quelle\\Tief", null];
    const u = ui();
    expect(await importDropped("x", ["Anhang.pdf", "Tief", "aus-zip.dxf"], target(), u)).toBe(true);
    expect(u.seite).toEqual([["Anhang.pdf", "aus-zip.dxf"]]);
    expect(calls.map((c) => c.sources)).toEqual([["C:\\quelle\\Tief"]]);
  });

  it("nur Einträge ohne Pfad: alles liest die Seite, Rust kopiert nichts", async () => {
    paths = [null];
    const u = ui();
    expect(await importDropped("x", ["Anhang.pdf"], target(), u)).toBe(true);
    expect(u.seite).toEqual([["Anhang.pdf"]]);
    expect(calls).toEqual([]);
  });

  it("Ziel liegt im Quellordner (A auf A/Unter): abgelehnt mit Meldung, nichts kopiert", async () => {
    paths = ["C:\\Projekt"];
    await importDropped("x", ["Projekt"], target(), ui());
    expect(calls).toEqual([]);
    // sichtbar als Grund, nicht als „unerwarteter Fehler“ (Windows-Abnahme 07:10, f8)
    const { getUI } = await import("../../store/ui");
    expect(getUI().toasts.map((x) => x.text)).toEqual([expect.stringContaining("Der Zielordner ist ein Unterordner des Quellordners.")]);
    expect(JSON.stringify([getHinweise(), getUI().toasts])).not.toContain("unerwarteter Fehler");
    expect(getHinweise()).toEqual([]);
  });

  it("auf den eigenen Elternordner: keine Rückfrage zu gleichen Namen (Rust legt „A (2)“ an)", async () => {
    const t = target();
    const { mutate } = await import("../../store/store");
    const { createFolder, createFile } = await import("../../domain/files");
    mutate("vorhanden", (d) => {
      const f = createFolder(d, t.rootId, t.parentId, "Tief");
      createFile(d, { rootId: t.rootId, parentId: f.id, name: "kurz.dxf", content: { type: "text", text: "alt" } });
    });
    paths = ["C:\\Projekt\\Tief"];
    result = { tops: ["Tief (2)"], files: 1, skipped: 0, failed: [], canceled: false };
    const u = ui();
    await importDropped("x", ["Tief"], t, u);
    expect(u.asked).toEqual([]);
    expect(calls.length).toBe(1);
    expect(u.selected).toEqual([["Tief (2)"]]);
  });

  it("Name des Pfads weicht vom Namen im Ablegen ab (Zwischendatei aus ZIP/Outlook): die Seite liest ihn", async () => {
    paths = ["C:\\Users\\x\\AppData\\Local\\Temp\\abc123.tmp", "C:\\quelle\\Tief"];
    const u = ui();
    await importDropped("x", ["Messprotokoll.txt", "Tief"], target(), u);
    expect(u.seite).toEqual([["Messprotokoll.txt"]]);
    expect(calls.map((c) => c.sources)).toEqual([["C:\\quelle\\Tief"]]);
  });

  it("gemischt mit gleichen Namen auf beiden Wegen: die Seite fragt erst nach der Rückfrage des Pfadwegs", async () => {
    const t = target();
    const { mutate } = await import("../../store/store");
    const { createFolder, createFile } = await import("../../domain/files");
    mutate("vorhanden", (d) => {
      const f = createFolder(d, t.rootId, t.parentId, "Tief");
      createFile(d, { rootId: t.rootId, parentId: f.id, name: "kurz.dxf", content: { type: "text", text: "alt" } });
    });
    paths = ["C:\\quelle\\Tief", null];
    const order: string[] = [];
    let answer!: (r: "keep-both") => void;
    const u = { ask: () => (order.push("ask"), new Promise<"keep-both">((r) => (answer = r))), select() {}, bySeite: () => void order.push("seite") };
    const done = importDropped("x", ["Tief", "Anhang.pdf"], t, u);
    for (let i = 0; i < 50 && !order.length; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(["ask"]);
    answer("keep-both");
    await done;
    expect(order).toEqual(["ask", "seite"]);
  });

  it("Rückfall (Leitstand 05:42): wirft das Auflisten, gehen die Einträge ohne Pfad trotzdem über die Seite", async () => {
    paths = ["C:\\quelle\\Tief", null];
    const { platform } = await import("../../platform");
    const before = platform.files!.dropList;
    platform.files!.dropList = async () => { throw new Error("kaputt"); };
    const u = ui();
    try {
      await expect(importDropped("x", ["Tief", "Anhang.pdf"], target(), u)).rejects.toThrow("kaputt");
    } finally {
      platform.files!.dropList = before;
    }
    expect(u.seite).toEqual([["Anhang.pdf"]]);
    expect(calls).toEqual([]);
  });

  it("Rückfall (Leitstand 05:42): lehnt die Rückfrage ab, gehen die Einträge ohne Pfad trotzdem über die Seite", async () => {
    const t = target();
    const { mutate } = await import("../../store/store");
    const { createFolder, createFile } = await import("../../domain/files");
    mutate("vorhanden", (d) => {
      const f = createFolder(d, t.rootId, t.parentId, "Tief");
      createFile(d, { rootId: t.rootId, parentId: f.id, name: "kurz.dxf", content: { type: "text", text: "alt" } });
    });
    paths = ["C:\\quelle\\Tief", null];
    const seite: string[][] = [];
    const u = { ask: () => Promise.reject(new Error("Dialog")), select() {}, bySeite: (n: string[]) => void seite.push(n) };
    await expect(importDropped("x", ["Tief", "Anhang.pdf"], t, u)).rejects.toThrow("Dialog");
    expect(seite).toEqual([["Anhang.pdf"]]);
    expect(calls).toEqual([]);
  });

  it("Rückfrage geschlossen bei gemischtem Ablegen (Leitstand 05:42): der ganze Vorgang endet wie im Explorer, auch die Seite liest nichts", async () => {
    const t = target();
    const { mutate } = await import("../../store/store");
    const { createFolder, createFile } = await import("../../domain/files");
    mutate("vorhanden", (d) => {
      const f = createFolder(d, t.rootId, t.parentId, "Tief");
      createFile(d, { rootId: t.rootId, parentId: f.id, name: "kurz.dxf", content: { type: "text", text: "alt" } });
    });
    paths = ["C:\\quelle\\Tief", null];
    const u = ui(null);
    expect(await importDropped("x", ["Tief", "Anhang.pdf"], t, u)).toBe(true);
    expect(u.asked).toEqual([["kurz.dxf"]]);
    expect(u.seite).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("keine stille Wartezeit (Leitstand 06:42): Eintrag sofort, liefert der Handler nicht, liest die Seite nach höchstens 3 s", async () => {
    vi.useFakeTimers();
    const { platform } = await import("../../platform");
    const before = platform.files!.dropPaths;
    platform.files!.dropPaths = () => new Promise(() => undefined);
    try {
      const done = importDropped("x", ["Tief"], target(), ui());
      await vi.advanceTimersByTimeAsync(0);
      expect(getTransfers()).toMatchObject([{ state: "running", kind: "copy" }]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await done).toBe(false);
      expect(getTransfers()).toEqual([]);
    } finally {
      platform.files!.dropPaths = before;
      vi.useRealTimers();
    }
  });

  it("Weg je Eintrag im Protokoll: eine Zeile `[drop] … weg=rust|seite grund=…` je Eintrag, ohne Namen", async () => {
    const { onAppLog } = await import("../../platform/applog");
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void lines.push(text));
    paths = ["C:\\quelle\\Tief", null, "C:\\Temp\\abc.tmp"];
    try {
      await importDropped("x", ["Tief", "Anhang.pdf", "Messprotokoll.txt"], target(), ui());
    } finally {
      off();
    }
    const weg = lines.filter((l) => l.startsWith("[drop]") && l.includes("weg="));
    expect(weg).toEqual(["[drop] eintrag 1/3 weg=rust grund=pfad", "[drop] eintrag 2/3 weg=seite grund=kein-pfad", "[drop] eintrag 3/3 weg=seite grund=name-weicht-ab"]);
    expect(lines.join("\n")).not.toContain("Anhang");
  });
});
