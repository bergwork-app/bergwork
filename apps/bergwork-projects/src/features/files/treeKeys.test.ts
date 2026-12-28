// #252: gemerkte Ordner im Baum über Ablage + Pfad statt Knoten-ID
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { folderKey, folderOfKey, MAX_KEYS, parseFolderKey, stableKeys } from "./treeKeys";

const store = await import("../../store/store");
const { createFolder, projectRootId } = await import("../../domain/files");

describe("Baum-Schlüssel (#252)", () => {
  store.startDemo();
  const rootId = projectRootId(store.getState().projects[0]!.id);
  store.mutate("Ordner", (d) => {
    const a = createFolder(d, rootId, null, "Treekey-Oben");
    createFolder(d, rootId, a.id, "Unten");
  });
  const s = store.getState();
  const top = s.files.find((f) => f.rootId === rootId && f.name === "Treekey-Oben")!;
  const sub = s.files.find((f) => f.rootId === rootId && f.parentId === top.id && f.name === "Unten")!;

  it("Pfad hin und zurück, ohne Groß-/Kleinschreibung", () => {
    const key = folderKey(s, sub);
    expect(key).toBe(`p|${rootId}|Treekey-Oben/Unten`);
    expect(parseFolderKey(key)).toEqual({ rootId, names: ["Treekey-Oben", "Unten"] });
    expect(folderOfKey(s, key)?.id).toBe(sub.id);
    expect(folderOfKey(s, `p|${rootId}|treekey-oben/UNTEN`)?.id).toBe(sub.id);
    expect(folderOfKey(s, `p|${rootId}|Treekey-Oben/fehlt`)).toBeUndefined();
    expect(parseFolderKey("root|x")).toBeNull();
  });

  it("alter Stand mit Knoten-IDs wird zu Pfaden; Unbekanntes fällt weg und wird gezählt", () => {
    const { keys, dropped } = stableKeys(s, ["quick", "thispc:seen", `root|${rootId}`, top.id, "f-gibt-es-nicht", `p|${rootId}|Treekey-Oben/Unten`]);
    expect(keys).toEqual(["quick", "thispc:seen", `root|${rootId}`, `p|${rootId}|Treekey-Oben`, `p|${rootId}|Treekey-Oben/Unten`]);
    expect(dropped).toBe(1);
  });

  it("höchstens MAX_KEYS gemerkte Einträge, die ältesten fallen heraus", () => {
    const many = Array.from({ length: MAX_KEYS + 7 }, (_, i) => `p|${rootId}|Ordner ${i}`);
    const { keys, dropped } = stableKeys(s, many);
    expect(keys).toHaveLength(MAX_KEYS);
    expect(keys[0]).toBe(`p|${rootId}|Ordner 7`);
    expect(dropped).toBe(7);
  });
});
