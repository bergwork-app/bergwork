import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { blobKeysInUse, createFile, saveText } from "./files";
import { createShareLink, removeShareLink, restoreVersion, shareLabel, shareUrl, versionsOf } from "./files-share";
import { projectRootId } from "./files";

const fileOf = (s: ReturnType<typeof seed>) => s.files.find((f) => f.kind === "file" && f.rootId === projectRootId("p-sonnenhain") && !f.trashedAt)!;

describe("Freigeben", () => {
  it("legt interne Links an, verwendet gleiche wieder und entfernt sie", () => {
    const s = seed();
    const f = fileOf(s);
    const org = createShareLink(s, f.id, { scope: "org", edit: false })!;
    expect(createShareLink(s, f.id, { scope: "org", edit: false })!.id).toBe(org.id);
    const edit = createShareLink(s, f.id, { scope: "people", edit: true, peopleIds: ["u-lukas", "gibts-nicht"] })!;
    expect(edit.peopleIds).toEqual(["u-lukas"]);
    expect(createShareLink(s, f.id, { scope: "people", edit: true, peopleIds: [] })).toBeNull();
    expect(f.shares).toHaveLength(2);
    expect(shareUrl(s, f, org)).toMatch(/^https:\/\/kerblervermessung\.sharepoint\.com\/.*\?share=.*&e=view$/);
    expect(shareLabel(s, edit)).toBe("Lukas · Bearbeiten");
    removeShareLink(s, f.id, org.id);
    removeShareLink(s, f.id, edit.id);
    expect(f.shares).toBeUndefined();
  });
});

describe("Versionsverlauf", () => {
  it("speichert beim Bearbeiten Versionen und stellt ältere wieder her", () => {
    const s = seed();
    const f = createFile(s, { rootId: projectRootId("p-sonnenhain"), parentId: null, name: "Notiz.txt", content: { type: "text", text: "eins" } });
    saveText(s, f.id, "zwei");
    saveText(s, f.id, "drei");
    const rows = versionsOf(f);
    expect(rows.map((r) => r.number)).toEqual(["3.0", "2.0", "1.0"]);
    expect(rows[0]!.current).toBe(true);
    const first = f.versions![0]!;
    expect(restoreVersion(s, f.id, first.id)).toBe(true);
    expect(f.content).toEqual({ type: "text", text: "eins" });
    expect(versionsOf(f)).toHaveLength(4);
  });

  it("hält Blob-Inhalte alter Versionen fest", () => {
    const s = seed();
    const f = createFile(s, { rootId: projectRootId("p-sonnenhain"), parentId: null, name: "Foto.jpg", content: { type: "blob", key: "alt" } });
    saveText(s, f.id, "neu");
    expect(blobKeysInUse(s).has("alt")).toBe(true);
  });
});
