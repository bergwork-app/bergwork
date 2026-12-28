// Ziehen (Rückmeldung 23.11.: Dateien beim Ziehen von Fenster zu Fenster immer kopieren): zwischen Fenstern immer
// kopieren; im selben Fenster wie der Explorer – andere Ablage bzw. anderes Laufwerk = kopieren, dieselbe Ablage =
// verschieben. Umschalt/Strg schalten um.

import { describe, expect, it } from "vitest";
import type { FileNode, FileRoot, State } from "./types";
import { dropMode, sameStorage, storageOf, volumeOf } from "./drop-mode";

const lib = (path: string, url = "https://firma.sharepoint.com/sites/VBP/Freigegebene Dokumente") => ({ kind: "sharepoint" as const, site: "VBP", library: "Dokumente", path, url });
const root = (id: string, init: Partial<FileRoot>): FileRoot => ({ id, kind: "project", label: id, ...init });
const file = (id: string, rootId: string): FileNode => ({ id, rootId, parentId: null, name: `${id}.pdf`, kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "u" });

function state(): State {
  const fileRoots: FileRoot[] = [
    root("proj-a", { storage: lib("Projekte/A") }),
    root("proj-b", { storage: lib("Projekte/B", "https://firma.sharepoint.com/sites/VBP/Freigegebene Dokumente/") }),
    root("me", { kind: "personal", ownerId: "u", storage: { kind: "onedrive", site: "u", library: "OneDrive", path: "", url: "https://firma-my.sharepoint.com/personal/u/Documents" } }),
    root("downloads", { kind: "personal", ownerId: "u", localPaths: { dev: "C:\\Users\\u\\Downloads" }, extra: { order: 0, preset: "downloads" } }),
    root("desktop", { kind: "personal", ownerId: "u", localPaths: { dev: "C:\\Users\\u\\Desktop" }, extra: { order: 1, preset: "desktop" } }),
    root("stick", { kind: "personal", ownerId: "u", localPaths: { dev: "E:\\" }, extra: { order: 2, preset: "custom" } }),
    root("nas", { storage: { kind: "network", site: "nas", library: "Projekte", path: "A", url: "\\\\nas\\Projekte" } }),
    root("demo-me", { kind: "personal", ownerId: "u" }),
    root("demo-proj", {}),
  ];
  const files = fileRoots.map((r) => file(`f-${r.id}`, r.id));
  return { fileRoots, files } as unknown as State;
}

describe("Laufwerk eines lokalen Pfads", () => {
  it("Laufwerksbuchstabe, UNC-Freigabe, Wechseldatenträger unter Linux und macOS", () => {
    expect(volumeOf("C:\\Users\\u\\Downloads")).toBe("c:");
    expect(volumeOf("e:/Fotos")).toBe("e:");
    expect(volumeOf("\\\\NAS\\Projekte\\A")).toBe("\\\\nas\\projekte");
    expect(volumeOf("/media/flo/STICK/Plan")).toBe("/media/flo/STICK");
    expect(volumeOf("/run/media/flo/STICK")).toBe("/run/media/flo/STICK");
    expect(volumeOf("/Volumes/USB/x")).toBe("/Volumes/USB");
    expect(volumeOf("/home/usr/Downloads")).toBe("/");
  });
});

describe("Ablage einer Wurzel", () => {
  it("Projektordner derselben Bibliothek teilen die Ablage, OneDrive und Netzlaufwerk sind andere", () => {
    const s = state();
    const of = (id: string) => storageOf(s.fileRoots.find((r) => r.id === id), "dev");
    expect(of("proj-a")).toBe(of("proj-b"));
    expect(of("me")).not.toBe(of("proj-a"));
    expect(of("nas")).not.toBe(of("proj-a"));
    expect(of("downloads")).toBe(of("desktop"));
    expect(of("stick")).not.toBe(of("downloads"));
    // ohne Ort (Beispieldaten): persönlich je Person, sonst Unternehmen
    expect(of("demo-me")).not.toBe(of("demo-proj"));
    expect(storageOf(undefined)).toBe("");
  });
});

describe("Kopieren oder verschieben", () => {
  const s = state();
  const to = (rootId: string) => ({ rootId, parentId: null });

  it("ohne Taste: andere Ablage kopieren, dieselbe verschieben (wie der Explorer)", () => {
    expect(dropMode(s, ["f-me"], to("proj-a"), {}, "dev")).toBe("copy");
    expect(dropMode(s, ["f-downloads"], to("proj-a"), {}, "dev")).toBe("copy");
    expect(dropMode(s, ["f-downloads"], to("stick"), {}, "dev")).toBe("copy");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), {}, "dev")).toBe("move");
    expect(dropMode(s, ["f-downloads"], to("desktop"), {}, "dev")).toBe("move");
    expect(dropMode(s, ["f-demo-me"], to("demo-proj"), {}, "dev")).toBe("copy");
  });

  it("Umschalt verschiebt, Strg kopiert (macOS: Befehl bzw. Wahl); beide zusammen wie ohne Taste", () => {
    expect(dropMode(s, ["f-me"], to("proj-a"), { shiftKey: true }, "dev")).toBe("move");
    expect(dropMode(s, ["f-me"], to("proj-a"), { metaKey: true }, "dev")).toBe("move");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), { ctrlKey: true }, "dev")).toBe("copy");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), { altKey: true }, "dev")).toBe("copy");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), { ctrlKey: true, shiftKey: true }, "dev")).toBe("move");
  });

  it("aus einem anderen Fenster: immer kopieren, auch in derselben Ablage; Umschalt verschiebt", () => {
    const other = { otherWindow: true };
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), {}, "dev", other)).toBe("copy");
    expect(dropMode(s, ["f-downloads"], to("desktop"), {}, "dev", other)).toBe("copy");
    expect(dropMode(s, ["f-me"], to("proj-a"), {}, "dev", other)).toBe("copy");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), { shiftKey: true }, "dev", other)).toBe("move");
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), { ctrlKey: true }, "dev", other)).toBe("copy");
    // im selben Fenster bleibt die Explorer-Regel
    expect(dropMode(s, ["f-proj-a"], to("proj-b"), {}, "dev", { otherWindow: false })).toBe("move");
  });

  it("gemischte Auswahl: liegt ein Element woanders, wird kopiert", () => {
    expect(sameStorage(s, ["f-proj-a", "f-me"], to("proj-b"), "dev")).toBe(false);
    expect(dropMode(s, ["f-proj-a", "f-me"], to("proj-b"), {}, "dev")).toBe("copy");
  });
});
