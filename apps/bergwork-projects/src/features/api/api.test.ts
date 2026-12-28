// Schnittstelle ohne App: REST und MCP gegen die Beispieldaten, Änderungen über einen Store-Nachbau (Immer wie `mutate`).

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { taskKind } from "../../domain/selectors";
import { OPS, type ApiClient, type ConfirmRequest, type OpContext } from "./ops";
import { handleRest, type HttpReply } from "./rest";
import { decodeHeader, handleMcp, LEGACY, MODERN } from "./mcp";
import { buildOpenApi } from "./openapi";
import openapiFile from "../../../docs/openapi.json?raw";
import { coerceQuery, obj, str, int, arr, bool, validate } from "./schema";

function setup(client: Partial<ApiClient> = {}, answer = true) {
  let s: State = seed();
  s.signedIn = true;
  const labels: string[] = [];
  const confirms: ConfirmRequest[] = [];
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none", ...client },
    state: () => s,
    mutate: (label, fn) => {
      labels.push(label);
      s = produce(s, fn);
    },
    confirm: async (r) => {
      confirms.push(r);
      return answer;
    },
    now: () => new Date("2026-11-11T10:00:00"),
  };
  return { ctx, labels, confirms, state: () => s, set: (next: State) => (s = next) };
}

const rest = (ctx: OpContext, method: string, url: string, body?: unknown) => {
  const [p, q = ""] = url.split("?");
  return handleRest(ctx, { method, path: `/api/v1${p}`, query: q, headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
};
const data = (r: HttpReply) => JSON.parse(r.body);

const modern = (method: string, params: Record<string, unknown> = {}, id: number | null = 1) => ({
  jsonrpc: "2.0",
  ...(id === null ? {} : { id }),
  method,
  params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } },
});
const mcp = (ctx: OpContext, body: unknown, headers: Record<string, string> = {}) => handleMcp(ctx, { method: "POST", path: "/mcp", query: "", headers, body: JSON.stringify(body) }, "0.1.0");
const modernHeaders = (method: string, name?: string) => ({ "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) });

describe("REST", () => {
  it("Projekt anheften, Stelle ändern und lösen (persönlich, wie in der Projektleiste)", async () => {
    const { ctx, labels } = setup();
    expect(data(await rest(ctx, "POST", "/projects/26-014/pin", {})).pinned).toEqual(["p-sonnenhain"]);
    expect(data(await rest(ctx, "POST", "/projects/p-uferbogen/pin", { position: 0 })).pinned).toEqual(["p-uferbogen", "p-sonnenhain"]);
    expect(data(await rest(ctx, "POST", "/projects/p-uferbogen/pin", { move: 1 })).pinned).toEqual(["p-sonnenhain", "p-uferbogen"]);
    expect(data(await rest(ctx, "POST", "/projects/26-014/pin", { pinned: false })).pinned).toEqual(["p-uferbogen"]);
    expect(labels.at(-1)).toBe("Projekt anheften (Test)");
  });

  it("listet Projekte mit Fortschritt und findet sie über Nummer oder Name", async () => {
    const { ctx } = setup();
    const r = await rest(ctx, "GET", "/projects");
    expect(r.status).toBe(200);
    const sonnenhain = data(r).projects.find((p: { id: string }) => p.id === "p-sonnenhain");
    expect(sonnenhain.number).toBe("26-014");
    expect(sonnenhain.progress.total).toBeGreaterThan(0);
    expect(data(await rest(ctx, "GET", "/projects/26-014")).id).toBe("p-sonnenhain");
    expect(data(await rest(ctx, "GET", "/projects/Neubau%20Sonnenhain")).id).toBe("p-sonnenhain");
    expect((await rest(ctx, "GET", "/projects/gibtsnicht")).status).toBe(404);
  });

  it("legt Aufgaben über mutate an, ändert, verschiebt und löscht sie", async () => {
    const { ctx, labels, state } = setup();
    const created = await rest(ctx, "POST", "/tasks", { projectId: "26-014", title: "Über die API", assigneeIds: ["me", "jana.berger@kerbler-vermessung.example"].slice(0, 1), due: "2026-11-20", priority: "urgent" });
    expect(created.status).toBe(201);
    const task = data(created);
    expect(task.projectId).toBe("p-sonnenhain");
    expect(task.assigneeIds).toEqual([state().me]);
    expect(task.priority).toBe("urgent");
    // Startstatus des Projekts; `status` ist Alias der Grundart
    expect(task.category).toBe("open");
    expect(task.status).toBe("open");
    expect(task.statusId).toBe(state().buckets.find((b) => b.projectId === "p-sonnenhain" && b.isDefault)!.id);
    expect(labels).toEqual(["Aufgabe angelegt (Test)"]);

    const done = data(await rest(ctx, "PATCH", `/tasks/${task.id}`, { done: true, due: null }));
    expect(done.category).toBe("done");
    expect(done.done).toBe(true);
    expect(done.due).toBeUndefined();
    // alte Bucketklasse wird weiter angenommen (Alias der Grundart)
    const moved = data(await rest(ctx, "POST", `/tasks/${task.id}/move`, { status: "waiting_external" }));
    expect(moved.category).toBe("waiting");
    expect(taskKind(state(), state().tasks.find((t) => t.id === task.id)!)).toBe("waiting");
    const byCategory = data(await rest(ctx, "POST", `/tasks/${task.id}/move`, { category: "active" }));
    expect(byCategory.statusLabel).toBe("In Bearbeitung");
    const back = data(await rest(ctx, "POST", `/tasks/${task.id}/move`, { statusId: moved.statusId }));
    expect(back.category).toBe("waiting");
    const assigned = data(await rest(ctx, "POST", `/tasks/${task.id}/assign`, { personIds: ["u-jana"], mode: "add" }));
    expect(assigned.assigneeIds).toEqual([state().me, "u-jana"]);
    expect((await rest(ctx, "POST", `/tasks/${task.id}/comments`, { text: "Hallo" })).status).toBe(200);
    expect(data(await rest(ctx, "GET", `/tasks/${task.id}`)).comments[0].text).toBe("Hallo");

    const open = data(await rest(ctx, "GET", "/tasks?projectId=p-sonnenhain&status=waiting_external"));
    expect(open.tasks.some((t: { id: string }) => t.id === task.id)).toBe(true);
    const waiting = data(await rest(ctx, "GET", "/tasks?projectId=p-sonnenhain&category=waiting"));
    expect(waiting.tasks.every((t: { category: string }) => t.category === "waiting")).toBe(true);
    expect(waiting.tasks.some((t: { id: string }) => t.id === task.id)).toBe(true);

    expect((await rest(ctx, "DELETE", `/tasks/${task.id}`)).status).toBe(200);
    expect(state().tasks.find((t) => t.id === task.id)!.deleted).toBe(true);
    expect((await rest(ctx, "GET", `/tasks/${task.id}`)).status).toBe(404);
  });

  it("prüft Eingaben, Bereich, Pfade und Anmeldung", async () => {
    const { ctx, set, state } = setup();
    const bad = await rest(ctx, "POST", "/tasks", { title: 3, extra: true });
    expect(bad.status).toBe(400);
    expect(data(bad).details).toEqual(expect.arrayContaining(["projectId: fehlt", "title: Text erwartet", "extra: unbekanntes Feld"]));
    expect((await rest(ctx, "POST", "/tasks", { projectId: "p-sonnenhain", title: "x", due: "morgen" })).status).toBe(400);
    expect((await rest(ctx, "GET", "/gibtsnicht")).status).toBe(404);
    expect((await rest(ctx, "PUT", "/tasks")).status).toBe(405);
    expect((await handleRest(ctx, { method: "POST", path: "/api/v1/tasks", query: "", headers: {}, body: "{kaputt" })).status).toBe(400);

    const reader = setup({ scopes: ["read"] });
    const denied = await rest(reader.ctx, "POST", "/tasks", { projectId: "p-sonnenhain", title: "x" });
    expect(denied.status).toBe(403);
    expect(reader.labels).toEqual([]);

    set({ ...state(), signedIn: false });
    expect((await rest(ctx, "GET", "/projects")).status).toBe(503);
  });

  it("fragt je nach Zugang in der App nach – abgelehnt ändert nichts", async () => {
    const { ctx, confirms, labels } = setup({ confirm: "delete" }, false);
    const t = data(await rest(ctx, "POST", "/tasks", { projectId: "p-sonnenhain", title: "Bleibt" }));
    expect(confirms).toHaveLength(0);
    const del = await rest(ctx, "DELETE", `/tasks/${t.id}`);
    expect(del.status).toBe(403);
    expect(confirms[0]).toMatchObject({ destructive: true, detail: "Aufgabe „Bleibt“ löschen" });
    expect(labels).toEqual(["Aufgabe angelegt (Test)"]);

    const all = setup({ confirm: "all" }, true);
    expect((await rest(all.ctx, "POST", "/tasks", { projectId: "26-014", title: "Mit Rückfrage" })).status).toBe(201);
    expect(all.confirms[0]!.detail).toBe("Aufgabe „Mit Rückfrage“ in Neubau Sonnenhain anlegen");
  });

  it("Mails: Posteingang zeigt nur Unzugeordnetes, Zuordnen räumt ihn auf, Entwürfe statt Senden", async () => {
    const { ctx, state } = setup();
    const inbox = data(await rest(ctx, "GET", "/mails"));
    expect(inbox.total).toBeGreaterThan(0);
    const first = inbox.conversations[0];
    expect(first.projectId).toBeUndefined();
    const full = data(await rest(ctx, "GET", `/mails/${first.latestMailId}`));
    expect(full.body.length).toBeGreaterThan(0);
    expect(full.thread.length).toBeGreaterThan(0);

    const assigned = data(await rest(ctx, "POST", `/mails/${first.latestMailId}/assign`, { projectId: "26-014" }));
    expect(assigned.projectId).toBe("p-sonnenhain");
    const after = data(await rest(ctx, "GET", "/mails"));
    expect(after.conversations.some((c: { id: string }) => c.id === first.id)).toBe(false);
    const inProject = data(await rest(ctx, "GET", "/mails?projectId=p-sonnenhain"));
    expect(inProject.conversations.some((c: { id: string }) => c.id === first.id)).toBe(true);
    expect((await rest(ctx, "POST", `/mails/${first.latestMailId}/assign`, {})).status).toBe(400);

    const draft = data(await rest(ctx, "POST", "/mails/drafts", { to: ["Max Muster <max@example.com>"], subject: "Angebot", body: "Hallo", projectId: "p-sonnenhain" }));
    expect(draft.draft).toBe(true);
    expect(draft.to).toEqual([{ name: "Max Muster", email: "max@example.com" }]);
    expect(state().conversations[draft.conversationId]).toBe("p-sonnenhain");
    expect((await rest(ctx, "POST", "/mails/drafts", { to: ["kaputt"], body: "x" })).status).toBe(400);

    const reply = data(await rest(ctx, "POST", "/mails/drafts", { replyToMailId: first.latestMailId, body: "Danke!" }));
    expect(reply.subject).toMatch(/^AW: /);
    expect(reply.body.startsWith("Danke!")).toBe(true);
  });

  it("legt Projekte aus Vorlagen an, prüft doppelte Nummern", async () => {
    const { ctx, state } = setup();
    const r = await rest(ctx, "POST", "/projects", { name: "API-Projekt", number: "26-999", templateId: "tpl-verm", variables: {} });
    expect(r.status).toBe(201);
    const p = data(r);
    expect(p.buckets.length).toBeGreaterThan(0);
    expect(state().projects.some((x) => x.number === "26-999")).toBe(true);
    expect((await rest(ctx, "POST", "/projects", { name: "Doppelt", number: "26-999" })).status).toBe(409);
    expect((await rest(ctx, "POST", "/projects", { name: "X", templateId: "tpl-gibtsnicht" })).status).toBe(404);
  });

  it("Dateien, Termine, Zeiten, Kontakte, Suche", async () => {
    const { ctx } = setup();
    const files = data(await rest(ctx, "GET", "/files?projectId=p-sonnenhain"));
    expect(files.source).toBe("state");
    expect(files.items.length).toBeGreaterThan(0);
    const folder = files.items.find((i: { kind: string }) => i.kind === "folder");
    const inner = data(await rest(ctx, "GET", `/files?projectId=p-sonnenhain&path=${encodeURIComponent(folder.path)}`));
    expect(inner.total).toBeGreaterThanOrEqual(0);
    expect((await rest(ctx, "GET", "/files?projectId=p-sonnenhain&path=gibts/nicht")).status).toBe(404);
    const found = data(await rest(ctx, "GET", `/files/search?query=${encodeURIComponent(folder.name.slice(0, 4))}`));
    expect(found.items.length).toBeGreaterThan(0);

    const events = data(await rest(ctx, "GET", "/events?from=2026-01-01&to=2026-12-31"));
    expect(Array.isArray(events.events)).toBe(true);
    expect((await rest(ctx, "GET", "/events?from=2026-12-01&to=2026-01-01")).status).toBe(400);

    const segs = data(await rest(ctx, "GET", "/time/segments?from=2020-01-01&to=2030-12-31"));
    expect(Array.isArray(segs.rows)).toBe(true);
    const csv = await rest(ctx, "GET", "/time/export?from=2020-01-01&to=2030-12-31");
    expect(csv.contentType).toMatch(/^text\/csv/);
    expect(csv.body).toContain("Projektnummer");
    const work = data(await rest(ctx, "GET", "/time/work"));
    expect(work.days).toHaveLength(7);

    const contacts = data(await rest(ctx, "GET", "/contacts?projectId=p-sonnenhain"));
    expect(contacts.contacts.length).toBeGreaterThan(0);
    const created = await rest(ctx, "POST", "/contacts", { name: "Erika Beispiel", emails: ["erika@example.com"], projectId: "p-sonnenhain" });
    expect(created.status).toBe(201);
    expect(data(created).projectIds).toEqual(["p-sonnenhain"]);

    const hits = data(await rest(ctx, "GET", "/search?query=sonnenhain&kinds=project,task"));
    expect(hits.hits[0]).toMatchObject({ kind: "project", id: "p-sonnenhain" });
    expect(hits.hits.every((h: { kind: string }) => h.kind === "project" || h.kind === "task")).toBe(true);
  });

  it("Dateien aus dem Rust-Index, wo die Ablage indiziert ist – sonst aus dem Zustand", async () => {
    const { ctx } = setup();
    const item = { rootId: "root:p-sonnenhain", rel: "02_Plaene/Lageplan.pdf", name: "Lageplan.pdf", kind: "file" as const, size: 10, mtimeMs: 0, cloud: "online" as const };
    ctx.files = {
      index: {
        status: async () => [{ rootId: "root:p-sonnenhain", path: "/x", ready: true, building: false, files: 1, folders: 1, generation: 1 }],
        search: async () => ({ total: 1, items: [item], micros: 5 }),
        fulltext: async () => [],
        list: async (rootId: string) => (rootId === "root:p-sonnenhain" ? { total: 1, offset: 0, generation: 1, items: [item] } : null),
      },
    } as unknown as OpContext["files"];
    const listed = data(await rest(ctx, "GET", "/files?projectId=26-014"));
    expect(listed).toMatchObject({ source: "index", total: 1 });
    expect(listed.items[0]).toMatchObject({ path: "02_Plaene/Lageplan.pdf", cloud: "online" });
    expect(data(await rest(ctx, "GET", "/files?area=company")).source).toBe("state");
    const found = data(await rest(ctx, "GET", "/files/search?query=lageplan&projectId=p-sonnenhain"));
    expect(found).toMatchObject({ source: "index", items: [{ name: "Lageplan.pdf", projectId: "p-sonnenhain" }] });
    expect(data(await rest(ctx, "GET", "/files/search?query=a&area=company")).source).toBe("state");
  });

  it("liefert die OpenAPI-Beschreibung (docs/openapi.json aktuell)", async () => {
    const { ctx } = setup();
    const doc = data(await rest(ctx, "GET", "/openapi.json"));
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.paths["/tasks"].post.operationId).toBe("task_create");
    expect(doc.paths["/tasks/{taskId}"].patch.requestBody.content["application/json"].schema.properties.due.type).toEqual(["string", "null"]);
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p as Record<string, { operationId: string }>).map((o) => o.operationId));
    expect(new Set(ids).size).toBe(ids.length);
    const text = `${JSON.stringify(buildOpenApi(), null, 2)}\n`;
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
    if (env.UPDATE_OPENAPI) {
      const fs = (await import(/* @vite-ignore */ `node:${"fs"}`)) as { writeFileSync(file: string, text: string): void };
      fs.writeFileSync(new URL("../../../docs/openapi.json", import.meta.url).pathname, text);
      return;
    }
    expect(openapiFile, "docs/openapi.json veraltet: UPDATE_OPENAPI=1 npx vitest run src/features/api").toBe(text);
  });
});

describe("MCP", () => {
  it("ältere Clients: initialize handelt die Version aus, danach tools/list und Benachrichtigungen", async () => {
    const { ctx } = setup();
    const init = data(await mcp(ctx, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }));
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("bergwork-projects");
    expect(init.result.capabilities.tools).toBeDefined();
    const unknown = data(await mcp(ctx, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2024-01-01" } }));
    expect(unknown.result.protocolVersion).toBe(LEGACY[0]);
    expect((await mcp(ctx, { jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": "2025-06-18" })).status).toBe(202);
    const list = data(await mcp(ctx, { jsonrpc: "2.0", id: 3, method: "tools/list" }, { "mcp-protocol-version": "2025-06-18" }));
    const create = list.result.tools.find((t: { name: string }) => t.name === "task_create");
    expect(create.inputSchema.required).toEqual(["projectId", "title"]);
    expect(create.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(list.result.tools.find((t: { name: string }) => t.name === "task_delete").annotations.destructiveHint).toBe(true);
    expect(list.result.tools).toHaveLength(OPS.length);
    expect(list.result.resultType).toBeUndefined();
    expect((await mcp(ctx, { jsonrpc: "2.0", id: 4, method: "tools/list" }, { "mcp-protocol-version": "1999-01-01" })).status).toBe(400);
  });

  it("2026-07-28: zustandslos mit Pflicht-Kopfzeilen", async () => {
    const { ctx, state } = setup();
    const discover = data(await mcp(ctx, modern("server/discover"), modernHeaders("server/discover")));
    expect(discover.result.supportedVersions).toContain(MODERN);
    expect(discover.result.resultType).toBe("complete");
    expect(discover.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("bergwork-projects");

    const call = await mcp(ctx, modern("tools/call", { name: "task_create", arguments: { projectId: "26-014", title: "Von Claude" } }), modernHeaders("tools/call", "task_create"));
    expect(call.status).toBe(200);
    const result = data(call).result;
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.title).toBe("Von Claude");
    expect(state().tasks.some((t) => t.title === "Von Claude")).toBe(true);

    const noHeader = await mcp(ctx, modern("tools/list"), {});
    expect(noHeader.status).toBe(400);
    expect(data(noHeader).error.code).toBe(-32020);
    const wrongName = await mcp(ctx, modern("tools/call", { name: "projects_list", arguments: {} }), modernHeaders("tools/call", "task_delete"));
    expect(data(wrongName).error.code).toBe(-32020);
    const wrongMethod = await mcp(ctx, modern("tools/list"), modernHeaders("tools/call"));
    expect(data(wrongMethod).error.code).toBe(-32020);

    const future = { ...modern("tools/list"), params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2030-01-01" } } };
    const unsupported = await mcp(ctx, future, { "mcp-protocol-version": "2030-01-01", "mcp-method": "tools/list" });
    expect(unsupported.status).toBe(400);
    expect(data(unsupported).error).toMatchObject({ code: -32022, data: { requested: "2030-01-01" } });
    expect(data(unsupported).error.data.supported).toContain(MODERN);

    const missing = await mcp(ctx, modern("completion/complete"), modernHeaders("completion/complete"));
    expect(missing.status).toBe(404);
    expect(data(missing).error.code).toBe(-32601);
  });

  it("Werkzeugfehler gehen ans Modell, unbekannte Werkzeuge sind Protokollfehler", async () => {
    const { ctx } = setup();
    const bad = data(await mcp(ctx, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "project_get", arguments: { projectId: "gibtsnicht" } } }));
    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0].text).toContain("nicht gefunden");
    const unknown = data(await mcp(ctx, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rm_rf", arguments: {} } }));
    expect(unknown.error.code).toBe(-32602);
    const reader = setup({ scopes: ["read"] });
    const tools = data(await mcp(reader.ctx, { jsonrpc: "2.0", id: 3, method: "tools/list" })).result.tools;
    expect(tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint)).toBe(true);
    const csv = data(await mcp(ctx, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "time_export", arguments: { from: "2020-01-01", to: "2030-12-31" } } }));
    expect(csv.result.content[0].text).toContain("Projektnummer");
    expect((await mcp(ctx, [{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(400);
    expect(data(await handleMcp(ctx, { method: "POST", path: "/mcp", query: "", headers: {}, body: "{" })).error.code).toBe(-32700);
  });

  it("Projekte als Ressourcen, Prompts", async () => {
    const { ctx } = setup();
    const list = data(await mcp(ctx, { jsonrpc: "2.0", id: 1, method: "resources/list" })).result.resources;
    expect(list.find((r: { uri: string }) => r.uri === "bergwork://project/p-sonnenhain").title).toBe("Neubau Sonnenhain");
    const read = data(await mcp(ctx, { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "bergwork://project/26-014" } })).result;
    const content = JSON.parse(read.contents[0].text);
    expect(content.id).toBe("p-sonnenhain");
    expect(Array.isArray(content.openTasks)).toBe(true);
    const missing = data(await mcp(ctx, { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "bergwork://project/nix" } }));
    expect(missing.error.code).toBe(-32002);
    const templates = data(await mcp(ctx, { jsonrpc: "2.0", id: 4, method: "resources/templates/list" })).result.resourceTemplates;
    expect(templates[0].uriTemplate).toBe("bergwork://project/{projectId}");
    const prompts = data(await mcp(ctx, { jsonrpc: "2.0", id: 5, method: "prompts/list" })).result.prompts;
    expect(prompts.map((p: { name: string }) => p.name)).toEqual(["projekt_status", "posteingang_aufraeumen"]);
    const status = data(await mcp(ctx, { jsonrpc: "2.0", id: 6, method: "prompts/get", params: { name: "projekt_status", arguments: { projectId: "26-014" } } })).result;
    expect(status.messages[1].content.resource.uri).toBe("bergwork://project/p-sonnenhain");
  });

  it("dekodiert Base64-Kopfzeilen", () => {
    expect(decodeHeader("=?base64?TcO8aGxl?=")).toBe("Mühle");
    expect(decodeHeader("task_create")).toBe("task_create");
    expect(decodeHeader(undefined)).toBeUndefined();
  });
});

describe("Schema", () => {
  const schema = obj({ a: str("a", { enum: ["x", "y"] }), n: int("n", { minimum: 1 }), l: arr("l", str("e")), b: bool("b"), d: str("d", { format: "date", nullable: true }) }, ["a"]);
  it("prüft Typen, Pflichtfelder, null", () => {
    expect(validate(schema, { a: "x", n: 2, l: ["q"], b: true, d: null })).toEqual([]);
    expect(validate(schema, { a: "z" })).toEqual(["a: einer von x, y"]);
    expect(validate(schema, { n: 0, l: [1] })).toEqual(["a: fehlt", "n: mindestens 1", "l[0]: Text erwartet"]);
    expect(validate(schema, { a: "x", n: null })).toEqual(["n: darf nicht null sein"]);
  });
  it("wandelt Abfrageparameter um", () => {
    expect(coerceQuery(schema, new URLSearchParams("a=x&n=3&l=p,q&l=r&b"))).toEqual({ a: "x", n: 3, l: ["p", "q", "r"], b: true });
  });
});

describe("Verallgemeinerung (Nummer, Rollen, Kategorien, Aufgabe aus Mail)", () => {
  it("project_create ohne Nummer: nächste freie nach Nummernschema; leer = keine; interne Rolle bindet Mitarbeiter", async () => {
    const { ctx, state, set } = setup();
    const a = data(await rest(ctx, "POST", "/projects", { name: "Erstes", templateId: "tpl-verm" }));
    expect(a.number).toBe("26-031");
    const b = data(await rest(ctx, "POST", "/projects", { name: "Ohne", number: "" }));
    expect(b.number).toBe("");
    expect(b.folders.incoming).toBe("01_Eingang");
    set(produce(state(), (d) => void d.templates.find((t) => t.id === "tpl-verm")!.roles.push({ key: "pruefer", label: "Prüfung intern", kind: "person" })));
    const c = data(await rest(ctx, "POST", "/projects", { name: "Mit Rolle", templateId: "tpl-verm", roles: { pruefer: ["Jana Hoffmann"] } }));
    expect(c.roles.find((r: { key: string }) => r.key === "pruefer")).toMatchObject({ kind: "person", people: [{ id: "u-jana" }] });
    expect((await rest(ctx, "POST", "/projects", { name: "X", templateId: "tpl-verm", roles: { gibtsnicht: ["x"] } })).status).toBe(400);
    const tpls = data(await rest(ctx, "GET", "/templates")).templates;
    expect(tpls.find((t: { id: string }) => t.id === "tpl-verm")).toMatchObject({ numberScheme: "{JJ}-{NNN}" });
  });

  it("Kategorien aus Outlook lesen und setzen; Aufgabe aus Mail erledigt die Mail wie Ziehen", async () => {
    const { ctx, state } = setup();
    const cats = data(await rest(ctx, "GET", "/mail/categories")).categories;
    expect(cats[0]).toMatchObject({ name: "Rechnung", outlookColor: "preset4", color: "green" });
    const m = state().mails.find((x) => x.conversationId === "conv-maier-anfrage" && x.direction === "in")!;
    const set = data(await rest(ctx, "POST", `/mails/${m.id}/categories`, { category: "rechnung" }));
    expect(set.categories).toEqual(["Rechnung"]);
    await rest(ctx, "POST", `/mails/${m.id}/task`, { projectId: "p-muehlenhof" });
    expect(state().mails.filter((x) => x.conversationId === "conv-maier-anfrage" && x.direction === "in").every((x) => x.done)).toBe(true);
  });
});
