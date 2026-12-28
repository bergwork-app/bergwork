import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { stableId } from "./id";
import { appObjectLink, isBergworkLink, objectLinkFor, parseLegacyLink, parseObjectLink, shareLink, viewLinkFor } from "./object-link";
import { resolveAnyLink, resolveObjectLink } from "./object-link-resolve";

describe("Links auf berg:work-Objekte", () => {
  it("Format: bergwork://o/<art>?…, zurückgelesen gleich; https über bergwork.app erst mit Basis (Fragment)", () => {
    const l = { kind: "task" as const, p: "p-1", g: "AAMk/x+y=", w: "https://tasks.office.com/x/Home/Task/AAMk" };
    const app = appObjectLink(l);
    expect(app).toBe("bergwork://o/task?p=p-1&g=AAMk%2Fx%2By%3D&w=https%3A%2F%2Ftasks.office.com%2Fx%2FHome%2FTask%2FAAMk");
    expect(parseObjectLink(app)).toEqual(l);
    expect(shareLink(l)).toBe(app);
    const web = shareLink(l, "https://bergwork.app/");
    expect(web.startsWith("https://bergwork.app/o/#task?p=p-1&g=")).toBe(true);
    expect(parseObjectLink(web)).toEqual(l);
    // Satzzeichen und spitze Klammern um den Link (Mail, Chat)
    expect(parseObjectLink(`<${app}>.`)).toEqual(l);
    expect(parseObjectLink("bergwork://o/unbekannt?g=1")).toBeNull();
    expect(parseObjectLink("bergwork://project/p-1")).toBeNull();
    expect(parseObjectLink("https://example.com/o/#task?g=1")).toBeNull();
  });

  it("alte Links aller Plattformen werden erkannt, fremde nicht", () => {
    const hash = "/project/p-1/tasks?item=task-abc";
    for (const base of ["http://tauri.localhost/", "https://tauri.localhost/", "tauri://localhost/", "http://localhost:1420/", "http://127.0.0.1:4173/", "https://bergwork.app/demo/projects/", "http://tauri.localhost/index.html"])
      expect(parseLegacyLink(`${base}#${hash}`), base).toBe(hash);
    expect(parseLegacyLink("https://example.com/#/project/p-1/tasks?item=x")).toBeNull();
    expect(isBergworkLink("https://teams.microsoft.com/l/message/19:x/1")).toBe(false);
    expect(isBergworkLink("tauri://localhost/#/personal/mail")).toBe(true);
  });

  it("ein Link trägt geräteübergreifende Kennungen; die lokale ID (`x`) nur, solange es keine gibt", () => {
    const s = seed();
    const local = s.tasks.find((t) => !t.deleted && t.projectId)!;
    local.graph = undefined;
    // noch nicht in Planner (Demo, vor dem Abgleich): trifft nur auf diesem Gerät
    expect(objectLinkFor(s, "task", local.id)).toMatchObject({ kind: "task", p: local.projectId, x: local.id });
    expect(resolveObjectLink(s, objectLinkFor(s, "task", local.id)!).id).toBe(local.id);
    local.graph = { id: "PLANNER-0" };
    const l = objectLinkFor(s, "task", local.id)!;
    expect(l.g).toBe("PLANNER-0");
    expect(JSON.stringify(l)).not.toContain(local.id);
    // Projekt mit projekt.json: dessen Kennung; Ordner-Projekt ohne projekt.json: Ordner in Microsoft 365 bzw. Name
    const p = s.projects.find((x) => x.id === local.projectId)!;
    expect(objectLinkFor(s, "project", p.id)).toMatchObject({ kind: "project", p: p.id });
    p.folderOnly = true;
    p.graph = { id: "x", extra: { driveId: "b!drive", folderId: "01FOLDER" } };
    expect(objectLinkFor(s, "project", p.id)).toEqual({ kind: "project", pd: "b!drive", pi: "01FOLDER", w: undefined });
    // anderes Gerät: gleiches Projekt mit anderer lokaler ID (von der Platte gelesen)
    const other = structuredClone(s);
    const op = other.projects.find((x) => x.id === p.id)!;
    op.id = "pl-anders";
    expect(resolveObjectLink(other, { kind: "project", pd: "b!drive", pi: "01FOLDER" }).projectId).toBe("pl-anders");
  });

  it("Aufgabe über die Planner-ID, Reiter-Link, nicht abgeglichen = ohne lokale ID", () => {
    const s = seed();
    const t = s.tasks.find((x) => !x.deleted && x.projectId)!;
    t.graph = { id: "PLANNER-1" };
    const there = structuredClone(s);
    const tt = there.tasks.find((x) => x.id === t.id)!;
    tt.id = "t-anders";
    const hit = resolveAnyLink(there, shareLink(objectLinkFor(s, "task", t.id)!))!;
    expect(hit.target).toMatchObject({ kind: "task", id: "t-anders", projectId: t.projectId });
    const missing = resolveObjectLink(there, { kind: "task", p: t.projectId, g: "GIBT-ES-NICHT" });
    expect(missing).toMatchObject({ id: null, projectId: t.projectId });
    expect(resolveObjectLink(there, { kind: "task", p: "p-weg", g: "PLANNER-1" })).toMatchObject({ id: "t-anders", projectMissing: true });
    const view = viewLinkFor(s, null, "company", "tasks")!;
    expect(resolveObjectLink(s, view)).toMatchObject({ kind: "project", projectId: null, scope: "company", tab: "tasks" });
  });

  it("alter Link: lokale ID, sonst Hash der Graph-ID (anderes Gerät), sonst nur das Projekt", () => {
    const s = seed();
    const t = s.tasks.find((x) => !x.deleted && x.projectId)!;
    t.graph = { id: "PLANNER-2" };
    const pid = t.projectId!;
    expect(resolveAnyLink(s, `http://tauri.localhost/#/project/${pid}/tasks?item=${t.id}`)!.target.id).toBe(t.id);
    expect(resolveAnyLink(s, `http://tauri.localhost/#/project/${pid}/tasks?item=${stableId("t", "PLANNER-2")}`)!.target.id).toBe(t.id);
    const gone = resolveAnyLink(s, `http://tauri.localhost/#/project/${pid}/tasks?item=task-nur-bei-jemand-anderem`)!;
    expect(gone).toMatchObject({ link: null, target: { id: null, projectId: pid } });
    expect(resolveAnyLink(s, "tauri://localhost/#/project/p-gibt-es-nicht/files")!.target).toMatchObject({ projectId: null, projectMissing: true });
  });
});
