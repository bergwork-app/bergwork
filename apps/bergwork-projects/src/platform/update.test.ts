// Rückmeldung 23.11.2026: bei der Update-Suche steht auf einem Gerät, die App installiere sich nicht von selbst. „Nach Updates suchen“ darf nie „nicht möglich“ melden, nur weil der Stand noch nicht gelesen ist
// (Start läuft noch, Projektfenster); ist es wirklich nicht möglich, steht der Grund da und ein Weg zur Download-Seite.

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as string[],
  status: {} as Record<string, unknown> | Error,
  opened: [] as string[],
  /** Antwort auf update_check (#405) und ein Riegel, der sie zurückhält */
  check: null as unknown,
  riegel: null as Promise<void> | null,
}));
const calls = h.calls;
const opened = h.opened;

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (cmd: string) => {
    h.calls.push(cmd);
    if (cmd === "update_status") {
      if (h.status instanceof Error) throw h.status;
      return h.status;
    }
    if (cmd === "update_check") {
      if (h.riegel) await h.riegel;
      return h.check;
    }
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
vi.mock("./filesync", () => ({ settled: async () => undefined }));
vi.mock("./index", async (original) => {
  const real = await original<typeof import("./index")>();
  return { ...real, isNative: true, platform: { ...real.platform, openUrl: async (url: string) => void h.opened.push(url) } };
});

const base = { channel: "test", currentVersion: "0.1.19" };

async function fresh() {
  vi.resetModules();
  calls.length = 0;
  opened.length = 0;
  // frische Module: Kataloge wie in i18n/test-setup.ts neu laden
  await (await import("../i18n")).initLocale(["de-DE"]);
  const ui = await import("../store/ui");
  const update = await import("./update");
  const state = await import("./update-state");
  const log = await import("./applog");
  return { ui, update, state, log };
}

describe("Nach Updates suchen", () => {
  beforeEach(() => {
    h.status = { ...base, supported: true };
  });

  it("vor dem Ende des Starts (Stand noch nicht gelesen): liest den Stand und sucht – keine Meldung „nicht möglich“", async () => {
    const { ui, update, state } = await fresh();
    expect(state.getUpdateState().loaded).toBeFalsy();
    await update.checkForUpdates();
    expect(calls).toEqual(["update_status", "update_check"]);
    const texts = ui.getUI().toasts.map((x) => x.text);
    expect(texts.some((x) => /nicht selbst|doesn't update itself/.test(x))).toBe(false);
    expect(texts.some((x) => x.includes("0.1.19"))).toBe(true);
  });

  it("Projektfenster ohne Start: derselbe Weg, der Stand wird einmal gelesen", async () => {
    const { update } = await fresh();
    await update.checkForUpdates();
    await update.checkForUpdates();
    expect(calls.filter((c) => c === "update_status")).toHaveLength(1);
  });

  for (const [reason, text] of [
    ["config", "ohne Update-Adresse gebaut"],
    ["dev", "Entwicklungsversion"],
    ["package", "über die Paketverwaltung installiert"],
  ] as const)
    it(`wirklich nicht möglich (${reason}): Grund in der Meldung, Knopf öffnet die Download-Seite, Zeile im Protokoll`, async () => {
      h.status = { ...base, supported: false, reason };
      const { ui, update, log } = await fresh();
      await update.checkForUpdates();
      const toast = ui.getUI().toasts.at(-1)!;
      expect(toast.text).toBe(`Diese Installation aktualisiert sich nicht selbst: ${text}`);
      expect(toast.action?.label).toBe("Download-Seite öffnen");
      toast.action!.run();
      await new Promise((r) => setTimeout(r, 0));
      expect(opened).toEqual(["https://bergwork.app/de/download/#projects"]);
      expect(calls).not.toContain("update_check");
      expect(log.recentLog().some((l) => l.includes("[update] Version 0.1.19, Kanal test, aktualisiert sich nicht selbst (" + reason + ")"))).toBe(true);
    });

  it("Stand nicht lesbar: Fehler statt „nicht möglich“, beim nächsten Mal neu versucht", async () => {
    h.status = new Error("kaputt");
    const { ui, update } = await fresh();
    await update.checkForUpdates();
    const last = ui.getUI().toasts.at(-1)!.text;
    expect(last).toContain("kaputt");
    expect(last).not.toMatch(/nicht selbst/);
    h.status = { ...base, supported: true };
    await update.checkForUpdates();
    expect(calls.filter((c) => c === "update_status")).toHaveLength(2);
    expect(calls).toContain("update_check");
  });

  it("Protokoll nennt Version und Kanal auch bei einer Installation, die sich selbst aktualisiert", async () => {
    const { update, log } = await fresh();
    await update.loadUpdateStatus();
    expect(log.recentLog().some((l) => l.includes("[update] Version 0.1.19, Kanal test, aktualisiert sich selbst"))).toBe(true);
  });
});

describe("Angebot neben der stillen Prüfung (#405)", () => {
  const angebot = { version: "0.1.103", currentVersion: "0.1.102", notes: { de: "", en: "" } };

  it("Phase während der Prüfung: still neben einem Angebot bleibt „ready“, sonst „checking“", async () => {
    const { update } = await fresh();
    // Rotprobe: bisher immer „checking“ – der offene Dialog zeigte „Nach Updates suchen …“, „Jetzt neu starten“ gesperrt
    expect(update.phaseWaehrendPruefung(true, { phase: "ready", info: angebot as never })).toBe("ready");
    expect(update.phaseWaehrendPruefung(false, { phase: "ready", info: angebot as never })).toBe("checking");
    expect(update.phaseWaehrendPruefung(true, { phase: "idle", info: undefined })).toBe("checking");
    expect(update.phaseWaehrendPruefung(true, { phase: "ready", info: undefined })).toBe("checking");
  });

  it("stille Prüfung bei offenem Angebot: kein Flackern, das Angebot bleibt; eine Suche von Hand hängt sich an", async () => {
    h.status = { ...base, supported: true, ready: angebot };
    const { update, state } = await fresh();
    await update.loadUpdateStatus();
    expect(state.getUpdateState().phase).toBe("ready");
    let frei!: () => void;
    h.riegel = new Promise<void>((r) => (frei = r));
    h.check = angebot;
    const still = update.checkForUpdates({ quiet: true });
    await Promise.resolve();
    expect(state.getUpdateState().phase).toBe("ready");
    expect(state.getUpdateState().info?.version).toBe("0.1.103");
    // von Hand währenddessen: kein zweiter Aufruf, sondern an die stille Prüfung angehängt
    const vonHand = update.checkForUpdates();
    frei();
    h.riegel = null;
    await still;
    await vonHand;
    expect(calls.filter((c) => c === "update_check")).toHaveLength(1);
    expect(state.getUpdateState().phase).toBe("ready");
  });

  it("zurückgezogen (Rust bietet nichts mehr an): das Angebot verschwindet", async () => {
    h.status = { ...base, supported: true, ready: angebot };
    const { update, state } = await fresh();
    await update.loadUpdateStatus();
    h.check = null;
    await update.checkForUpdates({ quiet: true });
    expect(state.getUpdateState().info).toBeUndefined();
    expect(state.getUpdateState().phase).not.toBe("ready");
  });
});
