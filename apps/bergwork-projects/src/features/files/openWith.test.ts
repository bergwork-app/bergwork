// „Öffnen mit“ und Programm-Symbole: gebündelte Abfrage je Endung, Zwischenspeicher, Menüeinträge, OneDrive „nur online“.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileNode } from "../../domain/types";
import type { FilesApi, FileTypeInfo, OpenWithApp } from "../../platform/types";

const hoisted = vi.hoisted(() => ({
  files: undefined as Partial<FilesApi> | undefined,
  local: new Set<string>(["r-local"]),
  toasts: [] as string[],
}));

vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
  // nur `files` ersetzen (Windows-Befehle ja/nein), der Rest der Plattform bleibt
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key) => (key === "files" ? hoisted.files : Reflect.get(target, key)) }) };
});
vi.mock("../../platform/filesync", () => ({
  trackCloudOpen: (node: FileNode) => hoisted.toasts.push(`cloud:${node.name}`),
  hasLocalFiles: (rootId: string) => hoisted.local.has(rootId),
  opensLocally: (rootId: string) => hoisted.local.has(rootId),
  localPathOf: (node: FileNode) => (hoisted.local.has(node.rootId) ? `C:\\Ablage\\${node.name}` : null),
  settled: () => Promise.resolve(),
}));
// #264: „Öffnen mit“ fragt über filesync-here.ts (der Abgleich selbst ist nachgeladen) – dort derselbe Ersatz
vi.mock("../../platform/filesync-here", async () => {
  const m = await import("../../platform/filesync");
  return { opensLocally: m.opensLocally, localPathOf: m.localPathOf, filesync: async () => m };
});
vi.mock("../../store/ui", () => ({ toast: (text: string) => hoisted.toasts.push(text) }));

const { appsFor, canOpenWith, chooseApp, extOf, forgetTypes, offlineEntries, openWithApp, openWithEntry, printEntry, resetOpenWith, typeInfoOf } = await import("./openWith");

const tick = () => new Promise((r) => setTimeout(r, 0));
const file = (name: string, extra: Partial<FileNode> = {}): FileNode => ({ id: name, kind: "file", name, rootId: "r-local", parentId: null, ...extra }) as FileNode;

const PDF: FileTypeInfo = { ext: "pdf", appName: "Adobe Acrobat", appIcon: "data:image/png;base64,QQ==", typeIcon: "data:image/png;base64,Qg==", typeName: "Adobe Acrobat Document", canPrint: true };
const APPS: OpenWithApp[] = [
  { id: "C:\\Acrobat.exe", name: "Adobe Acrobat", icon: "data:image/png;base64,QQ==", default: true },
  { id: "MSEdgePDF", name: "Microsoft Edge", default: false },
];

function windowsApi() {
  const api = {
    typeInfo: vi.fn(async (exts: string[]) => exts.flatMap((e) => (e === "pdf" ? [PDF] : [{ ext: e, canPrint: false }]))),
    openWithList: vi.fn(async () => APPS),
    openWith: vi.fn(async () => undefined),
    openWithDialog: vi.fn(async () => true),
    print: vi.fn(async () => undefined),
  };
  hoisted.files = api;
  return api;
}

beforeEach(() => {
  resetOpenWith();
  hoisted.files = undefined;
  hoisted.toasts.length = 0;
});

describe("Symbol in der Dateiliste", () => {
  it("Programm, mit dem geöffnet wird (TXT: Editor statt weißem Blatt); sonst Dateityp; ohne Programm eigenes", async () => {
    const { listIconOf } = await import("./fileTypes");
    expect(listIconOf({ appName: "Editor", appIcon: "app", typeIcon: "typ" })).toBe("app");
    expect(listIconOf({ appName: "Altprogramm", typeIcon: "typ" })).toBe("typ");
    expect(listIconOf({ typeIcon: "leeres-blatt" })).toBeUndefined();
    expect(listIconOf(undefined)).toBeUndefined();
  });
});

describe("Endungen", () => {
  it("klein, ohne Punkt, versteckte Dateien ohne Endung", () => {
    expect(extOf("Lageplan.PDF")).toBe("pdf");
    expect(extOf("25-014 Plan.v2.dwg")).toBe("dwg");
    expect(extOf(".gitignore")).toBe("");
    expect(extOf("ohne")).toBe("");
  });
});

describe("Programm-Symbole", () => {
  it("fragt sichtbare Endungen gesammelt einmal ab und merkt sie sich", async () => {
    const api = windowsApi();
    expect(typeInfoOf("a.pdf")).toBeUndefined();
    expect(typeInfoOf("b.PDF")).toBeUndefined();
    expect(typeInfoOf("c.dwg")).toBeUndefined();
    await tick();
    await tick();
    expect(api.typeInfo).toHaveBeenCalledTimes(1);
    expect(api.typeInfo).toHaveBeenCalledWith(["pdf", "dwg"]);
    expect(typeInfoOf("d.pdf")).toEqual(PDF);
    expect(typeInfoOf("e.dwg")?.typeIcon).toBeUndefined();
    await tick();
    expect(api.typeInfo).toHaveBeenCalledTimes(1);
  });

  it("ohne Windows-Befehle (Linux, Web, Handy) bleibt alles beim eigenen Symbol", async () => {
    hoisted.files = {};
    expect(typeInfoOf("a.pdf")).toBeUndefined();
    await tick();
    expect(canOpenWith(file("a.pdf"))).toBe(false);
    expect(openWithEntry(file("a.pdf"))).toBeNull();
  });

  it("nach „Immer diese App verwenden“ wird neu gefragt", async () => {
    const api = windowsApi();
    typeInfoOf("a.pdf");
    await tick();
    await tick();
    forgetTypes();
    typeInfoOf("a.pdf");
    await tick();
    expect(api.typeInfo).toHaveBeenCalledTimes(2);
  });
});

describe("Öffnen mit", () => {
  it("nur für echte Dateien in einer Ablage mit lokalem Ordner", () => {
    windowsApi();
    expect(canOpenWith(file("a.pdf"))).toBe(true);
    expect(canOpenWith(file("a.pdf", { rootId: "r-cloud" }))).toBe(false);
    expect(canOpenWith({ ...file("Ordner"), kind: "folder" })).toBe(false);
    expect(canOpenWith(file("a.pdf", { trashedAt: "2026-11-20T10:00:00Z" }))).toBe(false);
  });

  it("Untermenü: erst „wird gesucht“, dann Programme (Standard zuerst) und der Windows-Dialog", async () => {
    const api = windowsApi();
    const first = openWithEntry(file("Plan.pdf"));
    if (!first || first === "divider" || !first.items) throw new Error("kein Untermenü");
    expect(first.items.map((e) => (e && e !== "divider" ? e.label : e))).toEqual(["Programme werden gesucht …", "divider", "Andere App auswählen …"]);
    await tick();
    const entry = openWithEntry(file("Plan2.pdf"));
    if (!entry || entry === "divider" || !entry.items) throw new Error("kein Untermenü");
    const labels = entry.items.map((e) => (e && e !== "divider" ? `${e.label}${e.hint ? ` (${e.hint})` : ""}` : e));
    expect(labels).toEqual(["Adobe Acrobat (Standard)", "Microsoft Edge", "divider", "Andere App auswählen …"]);
    // eine Abfrage je Endung, nicht je Datei
    expect(api.openWithList).toHaveBeenCalledTimes(1);
    expect(appsFor(file("x.pdf"))).toEqual(APPS);
  });

  it("startet das gewählte Programm mit dem lokalen Pfad", async () => {
    const api = windowsApi();
    await openWithApp(file("Plan.pdf"), APPS[1]!);
    expect(api.openWith).toHaveBeenCalledWith("C:\\Ablage\\Plan.pdf", "MSEdgePDF");
    expect(hoisted.toasts).toEqual([]);
  });

  it("Datei nur online: OneDrive-Ladefortschritt wird verfolgt (Übertragungsliste)", async () => {
    windowsApi();
    await openWithApp(file("Plan.pdf", { cloud: "online" }), APPS[0]!);
    expect(hoisted.toasts).toEqual(["cloud:Plan.pdf"]);
  });

  it("Windows-Dialog: nach Wahl Zwischenspeicher leeren, Abbruch lässt alles", async () => {
    const api = windowsApi();
    typeInfoOf("a.pdf");
    await tick();
    await tick();
    api.openWithDialog.mockResolvedValueOnce(false);
    await chooseApp(file("a.pdf"));
    typeInfoOf("a.pdf");
    await tick();
    expect(api.typeInfo).toHaveBeenCalledTimes(1);
    await chooseApp(file("a.pdf"));
    typeInfoOf("a.pdf");
    await tick();
    expect(api.typeInfo).toHaveBeenCalledTimes(2);
  });

  it("Fehler aus Windows erscheinen als Meldung statt still", async () => {
    const api = windowsApi();
    api.openWith.mockRejectedValueOnce("Programm nicht mehr zugeordnet.");
    await openWithApp(file("Plan.pdf"), APPS[0]!);
    expect(hoisted.toasts).toEqual(["Programm nicht mehr zugeordnet."]);
  });

  it("„Drucken“ nur, wenn das Programm der Endung es anbietet", async () => {
    windowsApi();
    typeInfoOf("a.pdf");
    typeInfoOf("a.dwg");
    await tick();
    await tick();
    expect(printEntry(file("a.pdf"))).toMatchObject({ label: "Drucken" });
    expect(printEntry(file("a.dwg"))).toBeNull();
  });
});

describe("OneDrive: behalten / Speicherplatz freigeben", () => {
  function oneDriveApi(root: string) {
    const api = { ...windowsApi(), syncRoots: vi.fn(async () => [{ kind: "onedrive", label: "OneDrive", path: root }]), setOffline: vi.fn(async () => 1) };
    hoisted.files = api as unknown as Partial<FilesApi>;
    return api;
  }

  it("nur im OneDrive-Ordner, Sync-Ordner einmal gelesen", async () => {
    const api = oneDriveApi("c:\\ablage\\");
    expect(offlineEntries(file("Plan.pdf"))).toEqual([]);
    await tick();
    expect(offlineEntries(file("Plan.pdf")).map((e) => e && e !== "divider" && e.label)).toEqual(["Immer auf diesem Gerät behalten", "Speicherplatz freigeben"]);
    oneDriveApi("D:\\Anderes");
    resetOpenWith();
    offlineEntries(file("Plan.pdf"));
    await tick();
    expect(offlineEntries(file("Plan.pdf"))).toEqual([]);
    expect(api.syncRoots).toHaveBeenCalledTimes(1);
  });

  it("Haken bei „immer behalten“, Freigeben gesperrt bei Dateien nur online", async () => {
    const api = oneDriveApi("C:\\Ablage");
    offlineEntries(file("a.pdf"));
    await tick();
    const [keep] = offlineEntries(file("a.pdf", { cloud: "pinned" }));
    if (!keep || keep === "divider") throw new Error("fehlt");
    expect(keep.checked).toBe(true);
    keep.onSelect?.();
    await tick();
    expect(api.setOffline).toHaveBeenCalledWith("C:\\Ablage\\a.pdf", false);
    const [, free] = offlineEntries(file("b.pdf", { cloud: "online" }));
    expect(free && free !== "divider" && free.disabled).toBe(true);
  });
});
