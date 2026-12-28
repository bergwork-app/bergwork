import { afterEach, describe, expect, it, vi } from "vitest";

import type { FileNode } from "../../domain/types";

const drag = vi.fn(async (_paths: string[]) => "copy" as const);
const fake = { kind: "web" as string, info: { platform: "linux" }, files: { dragOut: drag } as Record<string, unknown> };
vi.mock("../../platform", () => ({ platform: fake }));
const localPaths = new Map<string, string>();
vi.mock("../../platform/filesync", () => ({ localPathOf: (n: { id: string }) => localPaths.get(n.id) ?? null }));
const logs: string[] = [];
vi.mock("../../platform/applog", () => ({ appLog: (_l: string, area: string, msg: string) => void logs.push(`[${area}] ${msg}`) }));
vi.mock("../../store/store", () => ({ getState: () => ({ files: [], fileRoots: [] }) }));
vi.mock("../../domain/files", () => ({ rootById: () => undefined }));
vi.mock("../../domain/m365", () => ({ fileWebUrl: () => "" }));
const graphContent = vi.fn(async (_url: string): Promise<Uint8Array | null> => new TextEncoder().encode("aus M365"));
vi.mock("../preview/graph", () => ({ graphContent }));
const meldeHinausziehen = vi.fn();
vi.mock("../../platform/hinweis-melden", () => ({ meldeHinausziehen }));

const { copyFilesOut, dragPathsOut, startDragOut } = await import("./dragOut");

function dragEvent() {
  const data = new Map<string, string>();
  const dataTransfer = { setData: (k: string, v: string) => void data.set(k, v), effectAllowed: "all" } as unknown as DataTransfer;
  return { e: { preventDefault: vi.fn(), dataTransfer }, data };
}

afterEach(() => {
  drag.mockClear();
  graphContent.mockClear();
  meldeHinausziehen.mockClear();
  localPaths.clear();
  logs.length = 0;
  fake.kind = "web";
  fake.info.platform = "linux";
  fake.files = { dragOut: drag };
});

describe("#188 fertige Downloads hinausziehen", () => {
  it("Windows-App: das Betriebssystem zieht die Datei (Explorer, Outlook, Projekt)", () => {
    fake.kind = "tauri";
    fake.info.platform = "win32";
    const { e, data } = dragEvent();
    dragPathsOut(e, ["C:\\Users\\a\\Downloads\\Plan.pdf"], ["Plan.pdf"]);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(drag).toHaveBeenCalledWith(["C:\\Users\\a\\Downloads\\Plan.pdf"]);
    expect(data.size).toBe(0);
  });

  it("sonst: Pfad als text/uri-list wie im Dateimanager", () => {
    const { e, data } = dragEvent();
    dragPathsOut(e, ["/home/a/Downloads/Bild 1.png"], ["Bild 1.png"]);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(drag).not.toHaveBeenCalled();
    expect(data.get("text/uri-list")).toBe("file:///home/a/Downloads/Bild%201.png");
    expect(data.get("text/plain")).toBe("Bild 1.png");
    expect(e.dataTransfer.effectAllowed).toBe("copy");
  });
});

// Rückmeldung 21.12.2026 (0.1.93): Ordner online zuerst angelegt, Dateien über Microsoft 365 hochgeladen – lokal errechneter Pfad,
// aber OneDrive hatte sie noch nicht geholt. Windows bekam nur Pfade ins Leere: „Hinausziehen no files“,
// „Hinausziehen hat nicht geklappt – unerwarteter Fehler“.
describe("#379 Hinausziehen: Datei fehlt am lokalen Ort", () => {
  const onDisk = new Set<string>();
  const placeholders = new Set<string>();
  const presence = vi.fn(async (path: string) => {
    if (placeholders.has(path)) return { size: 10, onDisk: 0, remote: true };
    if (onDisk.has(path)) return { size: 10, onDisk: 10, remote: false };
    throw "Das System kann die angegebene Datei nicht finden. (os error 2)";
  });
  const tempFile = vi.fn(async (name: string, _data: Uint8Array) => `C:\\Temp\\bw\\${name}`);
  const copyToClipboard = vi.fn(async (_paths: string[]) => undefined);

  const file = (id: string, name: string): FileNode =>
    ({ id, kind: "file", name, rootId: "r1", parentId: null, size: 10, content: { type: "blob", key: `local:${id}` }, graph: { id: `g-${id}`, webUrl: `https://m365.example/${name}` } }) as unknown as FileNode;

  function windows() {
    fake.kind = "tauri";
    fake.info.platform = "win32";
    fake.files = { dragOut: drag, presence, copyToClipboard, clipboardSequence: async () => 7, preview: { tempFile } };
  }

  afterEach(() => {
    onDisk.clear();
    placeholders.clear();
    presence.mockClear();
    tempFile.mockClear();
    copyToClipboard.mockClear();
  });

  const dragOut = (nodes: FileNode[]) => new Promise<void>((resolve) => void startDragOut(nodes, resolve));

  it("fehlt sie dort: Inhalt aus Microsoft 365 als Zwischendatei statt Pfad ins Leere", async () => {
    windows();
    localPaths.set("a", "C:\\OneDrive\\Projekt\\Plan.pdf");
    await dragOut([file("a", "Plan.pdf")]);
    expect(graphContent).toHaveBeenCalledWith("https://m365.example/Plan.pdf");
    expect(tempFile).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(tempFile.mock.calls[0]![1])).toBe("aus M365");
    expect(drag).toHaveBeenCalledWith(["C:\\Temp\\bw\\Plan.pdf"]);
    expect(meldeHinausziehen).not.toHaveBeenCalled();
    expect(logs).toEqual(["[hinausziehen] drag: 1 Einträge, 1 lokal nicht da, 1 aus der App bzw. Microsoft 365 geladen, 0 nicht geladen"]);
  });

  it("liegt sie dort: Pfad unverändert, nichts geladen; OneDrive-Platzhalter ebenso (holt der Explorer)", async () => {
    windows();
    localPaths.set("a", "C:\\OneDrive\\Projekt\\Plan.pdf");
    localPaths.set("b", "C:\\OneDrive\\Projekt\\Nur online.dwg");
    onDisk.add("C:\\OneDrive\\Projekt\\Plan.pdf");
    placeholders.add("C:\\OneDrive\\Projekt\\Nur online.dwg");
    await dragOut([file("a", "Plan.pdf"), file("b", "Nur online.dwg")]);
    expect(drag).toHaveBeenCalledWith(["C:\\OneDrive\\Projekt\\Plan.pdf", "C:\\OneDrive\\Projekt\\Nur online.dwg"]);
    expect(graphContent).not.toHaveBeenCalled();
    expect(tempFile).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("gemischte Auswahl: nur die fehlende wird geladen", async () => {
    windows();
    localPaths.set("a", "C:\\OneDrive\\Projekt\\Plan.pdf");
    localPaths.set("b", "C:\\OneDrive\\Projekt\\Neu.pdf");
    onDisk.add("C:\\OneDrive\\Projekt\\Plan.pdf");
    await dragOut([file("a", "Plan.pdf"), file("b", "Neu.pdf")]);
    expect(graphContent).toHaveBeenCalledTimes(1);
    expect(graphContent).toHaveBeenCalledWith("https://m365.example/Neu.pdf");
    expect(drag).toHaveBeenCalledWith(["C:\\OneDrive\\Projekt\\Plan.pdf", "C:\\Temp\\bw\\Neu.pdf"]);
  });

  it("nicht ladbar (offline): kein Ziehen ins Leere, Meldung mit eigenem Grund statt „unerwarteter Fehler“", async () => {
    windows();
    graphContent.mockResolvedValueOnce(null);
    localPaths.set("a", "C:\\OneDrive\\Projekt\\Plan.pdf");
    await dragOut([file("a", "Plan.pdf")]);
    expect(drag).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(meldeHinausziehen).toHaveBeenCalledTimes(1));
    expect(String(meldeHinausziehen.mock.calls[0]![0])).toContain("not-loaded");
    expect(logs).toEqual(["[hinausziehen] drag: 1 Einträge, 1 lokal nicht da, 0 aus der App bzw. Microsoft 365 geladen, 1 nicht geladen"]);
  });

  it("Strg C: dieselbe Lücke in der Zwischenablage – fehlende Datei als Zwischendatei, vorhandene als Pfad", async () => {
    windows();
    localPaths.set("a", "C:\\OneDrive\\Projekt\\Plan.pdf");
    localPaths.set("b", "C:\\OneDrive\\Projekt\\Neu.pdf");
    onDisk.add("C:\\OneDrive\\Projekt\\Plan.pdf");
    expect(await copyFilesOut([file("a", "Plan.pdf"), file("b", "Neu.pdf")], Promise.resolve())).toBe(true);
    expect(copyToClipboard).toHaveBeenCalledWith(["C:\\OneDrive\\Projekt\\Plan.pdf", "C:\\Temp\\bw\\Neu.pdf"]);
    expect(graphContent).toHaveBeenCalledTimes(1);
  });
});
