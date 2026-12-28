// Echter Store und echte Speicherkette. Platte, Dateiabgleich, Fenster und native Befehle sind nachgebildet.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope, StateJournal } from "./types";

const ready = { version: "2", currentVersion: "1", notes: { de: "", en: "" } };
const commands: string[] = [];
const diskFull = new Error("ENOSPC");
const append = vi.fn<StateJournal["append"]>();
const snapshot = vi.fn<StateJournal["snapshot"]>();
const settled = vi.fn<() => Promise<void>>();
const leader = vi.fn<(name: string) => Promise<boolean>>();
let projectWindow = false;

vi.mock("@tauri-apps/api/core", async (orig) => ({
  ...(await orig<typeof import("@tauri-apps/api/core")>()),
  invoke: async (cmd: string) => {
    commands.push(cmd);
    if (cmd === "update_status") return { supported: true, ready };
  },
}));
vi.mock("./filesync", () => ({ settled }));
vi.mock("./index", async (orig) => ({
  ...(await orig<typeof import("./index")>()),
  get followsMainWindow() { return projectWindow; },
}));
vi.mock("../store/fenster-start", () => ({ callLeader: leader }));

let store: typeof import("../store/store");
let update: typeof import("./update");
let state: typeof import("./update-state");
let disk: Envelope;
const change = (name = "Entwurf") => store.mutate("Test", (s) => {
  s.company.name = name;
  s.automationQueue = [{ key: name, automationId: "a", trigger: "project.created", target: { kind: "project", id: "p" }, depth: 0, at: "2026-01-01T00:00:00Z" }];
});

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  projectWindow = false;
  settled.mockReset().mockResolvedValue(undefined);
  append.mockReset().mockResolvedValue(undefined);
  const { decodeLines } = await import("./sections");
  snapshot.mockReset().mockImplementation(async (parts) => { disk = decodeLines<Envelope>(parts.join("").split("\n")); });
  await (await import("../i18n")).initLocale(["de-DE"]);
  await (await import("../store/variant")).loadStandardSeed();
  const { platform } = await import("./index");
  (await import("./tauri")).tauriPlatform(platform);
  platform.journal = { ...platform.journal!, append, snapshot };
  store = await import("../store/store");
  update = await import("./update");
  state = await import("./update-state");
  state.setUpdateState({ supported: true, phase: "ready", info: ready });
  change("alt");
  await store.flush();
  expect(disk.state.company.name).toBe("alt");
  commands.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Letzten Stand vor dem Neustart speichern", () => {
  it("installiert beim Schreibfehler nicht und beim zweiten Versuch genau einmal", async () => {
    const { getHinweise, onLaut } = await import("./hinweise");
    const alerts: string[] = [];
    const off = onLaut((h) => alerts.push(h.key));
    append.mockRejectedValueOnce(diskFull);
    change();
    await update.installUpdate();
    expect(commands).not.toContain("update_install");
    expect(state.getUpdateState()).toMatchObject({ phase: "ready", info: ready });
    expect(disk.state.company.name).toBe("alt");
    await vi.dynamicImportSettled();
    off();
    expect(alerts).toContain("speichern");
    const hint = getHinweise().find((h) => h.key === "speichern");
    expect(hint?.was).toContain("nicht gespeichert");
    expect(hint?.erneut).toBeTypeOf("function");
    await update.installUpdate();
    expect(disk.state.company.name).toBe("Entwurf");
    expect(disk.state.automationQueue?.[0]?.key).toBe("Entwurf");
    expect(commands.filter((cmd) => cmd === "update_install")).toHaveLength(1);
  });

  it("startet den Rückweg erst nach dem erfolgreichen zweiten Versuch", async () => {
    append.mockRejectedValueOnce(diskFull);
    change();
    await update.rollback();
    expect(commands).not.toContain("update_rollback");
    const { getHinweise } = await import("./hinweise");
    await vi.dynamicImportSettled();
    const hint = getHinweise().find((h) => h.key === "speichern")!;
    await hint.erneut!();
    expect(disk.state.company.name).toBe("Entwurf");
    expect(commands).not.toContain("update_rollback");
    await update.rollback();
    expect(disk.state.company.name).toBe("Entwurf");
    expect(commands.filter((cmd) => cmd === "update_rollback")).toHaveLength(1);
  });

  it("sperrt bei dauerhaftem Fehler auch nach dem Dateiabgleich beide Installationswege", async () => {
    append.mockRejectedValue(diskFull);
    snapshot.mockRejectedValue(diskFull);
    settled.mockImplementationOnce(async () => change());
    await update.installUpdate();
    await update.installUpdate();
    await update.rollback();
    expect(commands).not.toContain("update_install");
    expect(commands).not.toContain("update_rollback");
    expect(snapshot).toHaveBeenCalled();
    expect(disk.state.company.name).toBe("alt");
  });

  it("holt den Fehler aus dem Hintergrund nach, obwohl kein Speicher-Timer mehr läuft", async () => {
    append.mockRejectedValueOnce(diskFull);
    change();
    await store.flush();
    await update.installUpdate();
    expect(disk.state.automationQueue?.[0]?.key).toBe("Entwurf");
    expect(commands).toContain("update_install");
  });

  it("holt das Speichern von selbst nach, startet das Update aber erst auf Wunsch", async () => {
    append.mockRejectedValueOnce(diskFull);
    change();
    await update.installUpdate();
    await vi.advanceTimersByTimeAsync(1000);
    await (await import("./persist")).settledSaves();
    expect(disk.state.company.name).toBe("Entwurf");
    expect(commands).not.toContain("update_install");
    await update.installUpdate();
    expect(commands.filter((cmd) => cmd === "update_install")).toHaveLength(1);
  });

  it("gilt auch für einen Speicher ohne Journal", async () => {
    const { platform } = await import("./index");
    platform.journal = undefined;
    const saveState = vi.fn().mockRejectedValueOnce(diskFull).mockResolvedValue(undefined);
    platform.saveState = saveState;
    change();
    await update.installUpdate();
    expect(commands).not.toContain("update_install");
    await update.installUpdate();
    expect(JSON.parse(saveState.mock.calls.at(-1)![0]).state.company.name).toBe("Entwurf");
    expect(commands.filter((cmd) => cmd === "update_install")).toHaveLength(1);
  });

  it("wartet im Projektfenster auf die Bestätigung des Hauptfensters", async () => {
    projectWindow = true;
    leader.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await update.installUpdate();
    expect(leader).toHaveBeenCalledWith("update.save");
    expect(commands).not.toContain("update_install");
    await update.installUpdate();
    expect(commands.filter((cmd) => cmd === "update_install")).toHaveLength(1);
  });

  it("wartet auch auf eine Änderung während des letzten Schreibens", async () => {
    settled.mockImplementationOnce(async () => change());
    append.mockImplementationOnce(async () => change("noch später"));
    await update.installUpdate();
    expect(append).toHaveBeenCalledTimes(2);
    expect(append.mock.calls[1]![0][0]).toContain("noch später");
    expect(commands).toContain("update_install");
  });

  it("wartet auf den Dateiabgleich eigens bis zu 2 Minuten, meldet ihn, installiert nicht von selbst und beim nächsten Versuch", async () => {
    let release!: () => void;
    const pending = new Promise<void>((done) => { release = done; });
    settled.mockReturnValue(pending);
    let done = false;
    const attempt = update.installUpdate().then(() => { done = true; });
    await vi.dynamicImportSettled();
    expect(settled).toHaveBeenCalledOnce();
    // kopiert der Abgleich länger als die Speicherfrist, ist das kein Speicherfehler (#419)
    await vi.advanceTimersByTimeAsync(20_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(update.SETTLE_TIMEOUT_MS - 20_000 + 100);
    expect(done).toBe(true);
    await attempt;
    const ui = await import("../store/ui");
    expect(ui.getUI().toasts.map((x) => x.text)).toContain("Dateiabgleich läuft noch");
    release();
    await vi.dynamicImportSettled();
    expect(commands).not.toContain("update_install");
    expect(state.getUpdateState()).toMatchObject({ phase: "ready", error: undefined });
    // nächster Versuch, der Abgleich ist durch: jetzt startet das Update
    settled.mockResolvedValue(undefined);
    await update.installUpdate();
    expect(commands).toContain("update_install");
  });
});
