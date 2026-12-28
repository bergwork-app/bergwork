// #347 (Abnahme 0.1.80): Die Reparatur der Datennamen lief nur auf dem Schnappschuss; das Journal wurde danach
// nachgespielt und brachte „common.projects“ (Site, Adresse, Ortsanzeige der Ablagen) und „setup.incomingFolder“ zurück.
// Hier: sauberer Schnappschuss, Journal mit Schlüsseln, `loadEnvelope` → auf dem Endstand kein Schlüssel als Name.

import { describe, expect, it, vi } from "vitest";
import type { Platform } from "./types";
import type { State, StorageLocation } from "../domain/types";

let bootRaw: string | null = null;
let bootLines: string[] | null = null;

const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: false, windowControls: false, reveal: false, mobile: false },
  info: { deviceId: "t", hostName: "", userName: "", platform: "linux", version: "", sep: "/", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  journal: { loadSnapshot: async () => null, load: async () => [], append: async () => {}, snapshot: async () => {}, clear: async () => {} },
};

vi.mock("./index", () => ({
  platform: fake,
  isNative: true,
  initPlatform: async () => {},
  takeBootState: () => bootRaw,
  takeBootJournal: () => bootLines,
}));

const { seed } = await import("../domain/seed");
const { produce, diff } = await import("../store/patches");
const { sharePointLibrary, childStorage, storageLabel } = await import("../domain/workspace");

const KEY = /\b(?:common\.projects|common\.company|common\.archive|common\.project|setup\.incomingFolder|setup\.outgoingFolder|files\.documents)\b/;

/** Alle Stellen im Zustand, an denen noch ein Schlüssel steht (Pfad → Wert) */
function keysIn(value: unknown, path = "", out: string[] = []): string[] {
  if (typeof value === "string") {
    if (KEY.test(value) || /\/sites\/common[a-z]+\//.test(value)) out.push(`${path} = ${value}`);
  } else if (Array.isArray(value)) value.forEach((v, i) => keysIn(v, `${path}.${i}`, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) keysIn(v, `${path}.${k}`, out);
  return out;
}

describe("Datennamen nach dem Journal (#347)", () => {
  it("sauberer Schnappschuss + Journal mit Schlüsseln → Endstand ohne Schlüssel; Pfade und Ordner in Microsoft 365 bleiben", async () => {
    const clean: State = seed();
    const guess = sharePointLibrary(clean, "common.projects");
    const { next: dirty } = produce(clean, (d) => {
      d.setup!.projectsStorage = { ...guess };
      d.setup!.inboxPattern = "*setup.incomingFolder*";
      d.setup!.folders = [{ name: "setup.incomingFolder", children: [] }, { name: "setup.outgoingFolder", children: [] }];
      // Projektordner-Ablagen wie aus der alten Einrichtung: Site, Adresse und Ortsanzeige mit dem Schlüssel
      for (const r of d.fileRoots.filter((x) => x.kind === "project" && x.projectId).slice(0, 4)) {
        const p = d.projects.find((x) => x.id === r.projectId)!;
        const storage: StorageLocation = childStorage(guess, p.name);
        r.storage = storage;
        r.location = storageLabel(storage);
        r.storageFallback = { ...guess };
      }
      const box = d.mailboxes[0]!.id;
      d.mailFolders.push({ id: "x:local", mailboxId: box, parentId: null, name: "common.projects", kind: "projects" });
      d.mailFolders.push({ id: "x:remote", mailboxId: box, parentId: null, name: "common.projects", kind: "custom", graph: { id: "AAMk-x" } });
      d.sections.push({ id: "sec:x", notebookId: d.notebooks[0]!.id, name: "common.project", order: 99 });
      // Automation „Anhänge ablegen“ (gilt statt attachmentRule, sobald es sie gibt): Werte mit dem Schlüssel –
      // Unternehmen, persönlich und als Abweichung eines Projekts (Abnahme 0.1.80: `.setup.automations.0.values.path`)
      const auto = (id: string) => ({ id, code: "", enabled: true, manifest: { id: "attachments", name: "x", version: 1 }, values: { path: "*setup.incomingFolder*/{Datum} - {Absender}", skipInlineImages: true } });
      (d.setup as unknown as { automations: unknown[] }).automations = [auto("auto:firma")];
      const me = d.me;
      d.personalSetup = { ...(d.personalSetup ?? {}), [me]: { ...(d.personalSetup?.[me] ?? {}), automations: [auto("auto:ich")] } } as typeof d.personalSetup;
      (d.projects[0] as unknown as { automationOverrides: unknown }).automationOverrides = { "auto:firma": { values: { path: "setup.outgoingFolder/{Absender}" } } };
    });
    const patches = diff(clean, dirty);
    expect(patches.length).toBeGreaterThan(0);
    expect(keysIn(dirty).length).toBeGreaterThan(10);
    const pathsBefore = dirty.fileRoots.map((r) => r.storage?.path);

    bootRaw = JSON.stringify({ format: 1, mode: "real", state: clean, known: [], seq: 0 });
    bootLines = [JSON.stringify({ seq: 1, patches })];
    vi.resetModules();
    const { loadEnvelope } = await import("./persist");
    const env = loadEnvelope()!;
    const s = env.state;

    // nur der Ordner in Microsoft 365 behält seinen (falschen) Namen – er wird nicht umbenannt
    expect(keysIn(s)).toEqual([`.mailFolders.${s.mailFolders.findIndex((f) => f.id === "x:remote")}.name = common.projects`]);
    expect(s.setup!.projectsStorage.url).toBe(sharePointLibrary(s, "Projekte").url);
    const roots = s.fileRoots.filter((r) => dirty.fileRoots.some((x) => x.id === r.id && x.storage?.site === "common.projects"));
    expect(roots.length).toBe(4);
    for (const r of roots) {
      expect(r.storage!.url).toBe(sharePointLibrary(s, "Projekte").url);
      expect(r.location).toBe(storageLabel(r.storage!));
    }
    expect(s.fileRoots.map((r) => r.storage?.path)).toEqual(pathsBefore);
    expect(s.mailFolders.find((f) => f.id === "x:local")!.name).toBe("Projekte");
    expect(s.sections.find((x) => x.id === "sec:x")!.name).toBe("Projekt");
    const firma = (s.setup as unknown as { automations: { values: Record<string, unknown> }[] }).automations[0]!;
    expect(firma.values).toEqual({ path: "*Eingang*/{Datum} - {Absender}", skipInlineImages: true });
    const ich = (s.personalSetup![s.me] as unknown as { automations: { values: Record<string, unknown> }[] }).automations[0]!;
    expect(ich.values.path).toBe("*Eingang*/{Datum} - {Absender}");
    expect((s.projects[0] as unknown as { automationOverrides: Record<string, { values: { path: string } }> }).automationOverrides["auto:firma"]!.values.path).toBe("Ausgang/{Absender}");
  });

  it("einrichtung.json mit Schlüsseln (Abgleich, anderes Gerät) → lokal repariert, Pfad bleibt", async () => {
    const { applySetupDoc, setupToDoc } = await import("../graph/docs");
    const s: State = seed();
    const doc = setupToDoc(s)!;
    doc.setup.projectsStorage = { ...sharePointLibrary(s, "common.projects"), path: "Extern/common.projects" };
    doc.setup.inboxPattern = "*setup.incomingFolder*";
    applySetupDoc(s, doc);
    expect(s.setup!.projectsStorage.site).toBe("Projekte");
    expect(s.setup!.projectsStorage.url).toBe(sharePointLibrary(s, "Projekte").url);
    expect(s.setup!.projectsStorage.path).toBe("Extern/common.projects");
    expect(s.setup!.inboxPattern).toBe("*Eingang*");
  });
});
