import { describe, expect, it } from "vitest";
import { LOCAL_USER_ID, localState } from "./localmode";
import { rootLocalPath } from "./localfs";

const info = { deviceId: "dev1", hostName: "BUERO-PC", userName: "anna" };

describe("lokaler Modus ohne Client-ID", () => {
  it("legt mich, das Unternehmen und die persönliche Ablage im OneDrive-Ordner an", () => {
    const s = localState(info, [{ kind: "sharepoint", label: "Team", path: "/home/anna/Team" }, { kind: "onedrive", label: "OneDrive", path: "/home/anna/OneDrive" }], "Mein Unternehmen");
    expect(s.signedIn).toBe(true);
    expect(s.me).toBe(LOCAL_USER_ID);
    expect(s.people).toEqual([expect.objectContaining({ id: LOCAL_USER_ID, name: "anna" })]);
    expect(s.company.name).toBe("Mein Unternehmen");
    expect(s.projects).toEqual([]);
    // eigenes Postfach mit Standardordnern (Mail-Reiter, Zähler)
    expect(s.mailboxes).toEqual([expect.objectContaining({ kind: "personal", ownerId: LOCAL_USER_ID })]);
    expect(s.mailFolders.map((f) => f.kind)).toEqual(["inbox", "drafts", "sent", "archive", "trash", "projects"]);
    const root = s.fileRoots[0]!;
    expect(root).toMatchObject({ kind: "personal", ownerId: LOCAL_USER_ID, location: "/home/anna/OneDrive" });
    expect(rootLocalPath(root, { id: "dev1", userId: LOCAL_USER_ID, name: "BUERO-PC", platform: "linux", syncs: [], lastSeen: "" })).toBe("/home/anna/OneDrive");
  });

  it("ohne Sync-Ordner bleibt die Ablage offen (Ordner wählt man in Dateien)", () => {
    const s = localState({ ...info, userName: "" }, [], "Mein Unternehmen");
    expect(s.people[0]!.name).toBe("BUERO-PC");
    expect(s.fileRoots[0]!.localPaths).toBeUndefined();
  });
});
