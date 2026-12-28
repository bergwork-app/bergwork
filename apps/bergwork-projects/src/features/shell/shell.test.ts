// #248: Aufrufe von Windows (Standard-App, Explorer-Rechtsklick) → passende Aktion in berg:work
import { beforeEach, describe, expect, it, vi } from "vitest";

const composed: unknown[] = [];
const navigated: unknown[] = [];
const dialogs: unknown[] = [];
const toasts: string[] = [];
let rootMap = new Map<string, string>();
let files: { id: string; rootId: string; parentId: string | null; name: string }[] = [];

vi.mock("../mail/outbox", () => ({ requestCompose: (r: unknown) => composed.push(r) }));
vi.mock("../../store/nav", () => ({ navigate: (n: unknown) => navigated.push(n) }));
vi.mock("../../store/ui", () => ({ openDialog: (d: unknown) => dialogs.push(d), toast: (t: string) => toasts.push(t) }));
vi.mock("../../platform/filesync", () => ({ localRootMap: () => rootMap, scanLevel: async () => undefined }));
vi.mock("../../store/store", () => ({
  getState: () => ({ files, fileRoots: [{ id: "root:personal", kind: "personal" }, { id: "root:drive:C", kind: "personal", drive: { volume: "C" } }, { id: "root:p1", kind: "project", projectId: "p1" }] }),
}));
vi.mock("../../platform", () => ({ isNative: true, isOwnWindow: false, platform: { info: { mobile: false, platform: "win32" } } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (cmd: string) => (cmd === "shell_open_read" ? "BEGIN:VCALENDAR\r\nEND:VCALENDAR" : undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
vi.mock("../registry", () => ({ DIALOGS: {} }));

const { handleShellOpen, revealPath, rootsOfPath } = await import("./shell");

/** Ordnerbaum als Knoten (wie nach dem Einlesen von der Platte) */
function tree(rootId: string, rel: string) {
  let parent: string | null = null;
  let cur = "";
  for (const name of rel.split("/").filter(Boolean)) {
    cur = cur ? `${cur}/${name}` : name;
    const id = `f:${cur}`;
    if (!files.some((f) => f.id === id && f.rootId === rootId)) files.push({ id, rootId, parentId: parent, name });
    parent = id;
  }
}

beforeEach(() => {
  composed.length = navigated.length = dialogs.length = toasts.length = 0;
  rootMap = new Map();
  files = [];
});

describe("Aufrufe von Windows", () => {
  it("mailto → neue Mail mit Empfängern, Kopie, Betreff, Text (Signatur darunter)", async () => {
    await handleShellOpen({ kind: "url", url: "mailto:max@example.com?cc=a@b.de&subject=Plan&body=Hallo" });
    expect(composed).toEqual([{ to: [{ name: "", email: "max@example.com" }], cc: [{ name: "", email: "a@b.de" }], bcc: [], subject: "Plan", body: "Hallo", signature: true }]);
    expect(navigated).toEqual([{ scope: "personal", projectId: null, tab: "mail", item: null }]);
  });

  it(".ics → Termin-Karte im Dialog", async () => {
    await handleShellOpen({ kind: "file", path: "C:\\Users\\x\\Downloads\\Einladung.ics" });
    expect(dialogs).toEqual([{ type: "shell-file", kind: "ics", name: "Einladung.ics", text: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" }]);
  });

  it("Wurzeln zum Pfad: längste zuerst, Groß-/Kleinschreibung egal, nur ganze Ordnernamen", () => {
    rootMap = new Map([["root:drive:C", "C:\\"], ["root:p1", "C:\\Projekte\\26-014"], ["root:x", "C:\\Projekte\\26-0145"]]);
    expect(rootsOfPath("c:\\projekte\\26-014\\Pläne")).toEqual([{ rootId: "root:p1", rel: "Pläne" }, { rootId: "root:drive:C", rel: "projekte/26-014/Pläne" }]);
  });

  it("In berg:work öffnen: Ablage bzw. Laufwerk, nicht das Projekt; Datei markiert", async () => {
    rootMap = new Map([["root:p1", "C:\\Projekte\\26-014"], ["root:drive:C", "C:\\"]]);
    tree("root:drive:C", "Projekte/26-014/Pläne/a.pdf");
    expect(await revealPath("C:\\Projekte\\26-014\\Pläne\\a.pdf", "open")).toBe(true);
    expect(navigated).toEqual([{ scope: "personal", projectId: null, tab: "files", item: "f:Projekte/26-014/Pläne/a.pdf" }]);
  });

  it("Im Projekt öffnen: nur eine Projektablage; außerhalb ehrliche Meldung", async () => {
    rootMap = new Map([["root:p1", "C:\\Projekte\\26-014"], ["root:drive:C", "C:\\"]]);
    tree("root:p1", "Pläne");
    expect(await revealPath("C:\\Projekte\\26-014\\Pläne", "project")).toBe(true);
    expect(navigated).toEqual([{ projectId: "p1", tab: "files", item: "f:Pläne" }]);
    navigated.length = 0;
    rootMap = new Map();
    expect(await revealPath("C:\\Users\\x", "open")).toBe(false);
    expect(toasts.at(-1)).toMatch(/gibt es in berg:work nicht/);
  });
});
