// Downloads über die Schnittstelle (Zusammenführung 0.1.16: alles, was die Oberfläche an Downloads ändert, auch per
// REST/MCP): offene Downloads lesen, als erledigt/offen markieren, Zählmodus in den persönlichen Einstellungen. Dazu
// „Einzusortieren“ an Firmenordnern nur mit dem Recht „Vorlagen bearbeiten“, wie in der Oberfläche (canMarkIntake).

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "../../domain/seed";
import type { FileNode, State } from "../../domain/types";
import { setDownloadsFolder } from "../../domain/downloads-edit";
import { downloadsCountMode, openDownloadsCount } from "../../domain/downloads";
import { hasRight } from "../../domain/onboarding";
import { handleRest } from "./rest";
import type { OpContext } from "./ops";

function setup(fn: (s: State) => void = () => undefined) {
  let s: State = seed();
  s.signedIn = true;
  s.personalSetup ??= {};
  s.personalSetup[s.me] = { ...(s.personalSetup[s.me] ?? { oneDriveConfirmed: true, mailboxIds: [], calendarIds: [s.me], timeTracking: false }), since: "2026-11-01T08:00:00.000Z" };
  const root = setDownloadsFolder(s, { path: "/home/alex/Downloads", deviceId: "dev-1", label: "Downloads", auto: true });
  const put = (name: string): FileNode => {
    const node: FileNode = { id: `dl-${name}`, rootId: root, parentId: null, name, kind: "file", size: 10, createdAt: "2026-11-10T10:00:00Z", modifiedAt: "2026-11-10T10:00:00Z", modifiedBy: s.me };
    s.files.push(node);
    return node;
  };
  put("Angebot.pdf");
  put("Plan.dwg");
  fn(s);
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => s,
    mutate: (_label, f) => void (s = produce(s, f)),
    confirm: async () => true,
    now: () => new Date("2026-11-11T10:00:00"),
  };
  return { ctx, state: () => s };
}

const rest = (ctx: OpContext, method: string, url: string, body?: unknown) =>
  handleRest(ctx, { method, path: `/api/v1${url}`, query: "", headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
const data = (r: { body: string }) => JSON.parse(r.body);

describe("Downloads über die Schnittstelle", () => {
  it("liest offene Downloads, markiert erledigt und wieder offen (per ID oder Name)", async () => {
    const { ctx, state } = setup();
    const open = data(await rest(ctx, "GET", "/files/downloads"));
    expect(open.mode).toBe("since");
    expect(open.open.map((n: { name: string }) => n.name).sort()).toEqual(["Angebot.pdf", "Plan.dwg"]);

    const r = await rest(ctx, "POST", "/files/downloads/done", { ids: ["dl-Angebot.pdf"] });
    expect(r.status).toBe(200);
    expect(data(r).open.map((n: { name: string }) => n.name)).toEqual(["Plan.dwg"]);
    expect(openDownloadsCount(state())).toBe(1);

    await rest(ctx, "POST", "/files/downloads/done", { names: ["Angebot.pdf"], done: false });
    expect(openDownloadsCount(state())).toBe(2);

    expect((await rest(ctx, "POST", "/files/downloads/done", { ids: ["gibt-es-nicht"] })).status).toBe(404);
    // unbekannter Name: 404 wie bei IDs, kein Merker ohne Datei
    expect((await rest(ctx, "POST", "/files/downloads/done", { names: ["fehlt.pdf"] })).status).toBe(404);
    expect(state().personalSetup![state().me]!.downloads?.done?.["fehlt.pdf"]).toBeUndefined();
    // Groß-/Kleinschreibung egal (wie der Merker)
    expect((await rest(ctx, "POST", "/files/downloads/done", { names: ["PLAN.DWG"] })).status).toBe(200);
    expect(openDownloadsCount(state())).toBe(1);
  });

  it("Zählmodus über die persönlichen Einstellungen", async () => {
    const { ctx, state } = setup();
    expect((await rest(ctx, "PATCH", "/settings/personal", { downloadsCount: "off" })).status).toBe(200);
    expect(downloadsCountMode(state())).toBe("off");
    expect(openDownloadsCount(state())).toBe(0);
    expect((await rest(ctx, "PATCH", "/settings/personal", { downloadsCount: "sometimes" })).status).toBe(400);
  });

  it("ohne Downloads-Ordner: 404 mit Hinweis", async () => {
    const { ctx } = setup((s) => void (s.fileRoots = s.fileRoots.filter((r) => r.extra?.preset !== "downloads")));
    expect((await rest(ctx, "POST", "/files/downloads/done", { names: ["x.pdf"] })).status).toBe(404);
  });

  it("„Einzusortieren“ an Firmenordnern nur mit dem Recht „Vorlagen bearbeiten“", async () => {
    const { ctx, state } = setup();
    const companyRoot = state().fileRoots.find((r) => r.kind === "company");
    const folder = state().files.find((f) => f.rootId === companyRoot?.id && f.kind === "folder" && !f.trashedAt);
    expect(folder).toBeTruthy();
    const allowed = hasRight(state(), "editTemplates");
    const r = await rest(ctx, "POST", "/files/intake", { id: folder!.id, on: true });
    expect(r.status).toBe(allowed ? 200 : 403);
  });
});
