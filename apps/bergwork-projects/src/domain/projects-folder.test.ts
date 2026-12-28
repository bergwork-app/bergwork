// Mail #9 (Audit 0.1.8): Ohne Outlook-Ordner „Projekte“ landeten Projektordner auf oberster Ebene und waren in berg:work
// unsichtbar. Jetzt wird „Projekte“ bei Bedarf angelegt und der Projektordner darunter.

import { describe, expect, it } from "vitest";
import { emptyState } from "../graph/map";
import { diffToOps } from "../graph/ops";
import { produce } from "../store/patches";
import { ensureProjectFolder } from "./mail";
import { ensureProjectsParent } from "./workspace";
import type { State } from "./types";

function base(): State {
  const s = emptyState();
  s.me = "u1";
  s.mailboxes = [{ id: "mb1", kind: "personal", ownerId: "u1", name: "Ich", address: "ich@firma.example" }];
  s.mailFolders = [{ id: "mb1:inbox", mailboxId: "mb1", parentId: null, name: "Posteingang", kind: "inbox" }];
  s.projects = [{ id: "p1", name: "Halle", number: "2026-01", outlookFolderIds: [] } as unknown as State["projects"][number]];
  return s;
}

describe("Outlook-Ordner „Projekte“", () => {
  it("legt ihn an, wenn er fehlt, und den Projektordner darunter", () => {
    const { next } = produce(base(), (d) => void ensureProjectFolder(d, "mb1", "p1"));
    const parent = next.mailFolders.find((f) => f.kind === "projects")!;
    expect(parent).toMatchObject({ id: "mb1:projects", parentId: null });
    expect(next.mailFolders.find((f) => f.kind === "project")!.parentId).toBe(parent.id);
    // Abgleich: beide werden angelegt (Elternordner zuerst: der Kindordner wartet auf dessen Graph-ID)
    const ops = diffToOps(base(), next).filter((o) => "kind" in o && o.kind === "mailFolder.create");
    expect(ops.map((o) => ("ref" in o ? o.ref : ""))).toEqual(expect.arrayContaining(["mb1:projects", next.mailFolders.find((f) => f.kind === "project")!.id]));
  });

  it("nimmt einen vorhandenen", () => {
    const s = base();
    s.mailFolders.push({ id: "mb1:projects", mailboxId: "mb1", parentId: null, name: "Projekte", kind: "projects", graph: { id: "AQMk-proj" } });
    const { next } = produce(s, (d) => void ensureProjectsParent(d, "mb1"));
    expect(next.mailFolders.filter((f) => f.kind === "projects")).toHaveLength(1);
  });
});
