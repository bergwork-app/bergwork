// MCP-Server (Model Context Protocol) über Streamable HTTP, „dual-era“:
// - 2026-07-28 (aktuell): zustandslos, Version/Client in `_meta` jeder Anfrage, `server/discover`, Pflicht-Kopfzeilen
//   MCP-Protocol-Version / Mcp-Method / Mcp-Name (Abweichung → 400 HeaderMismatch -32020).
// - 2025-11-25, 2025-06-18, 2025-03-26: `initialize`-Handschlag, danach dieselben Methoden.
// Werkzeuge = Operationen aus ops.ts, Ressourcen = Projekte, dazu zwei Prompts.

import type { State } from "../../domain/types";
import { ApiError, execute, opAvailable, opByName, OPS, type OpContext, type RawResult } from "./ops";
import { jsonSchema } from "./schema";
import { json, type HttpReply, type HttpRequest } from "./rest";
import { projectDetail, projectSummary, findProject, taskView, conversationView } from "../../domain/api-views";
import { isCompleted, projectTitle } from "../../domain/selectors";
import { contextMailboxes, listConversations } from "../../domain/mail-actions";
import { t as tr } from "../../i18n";
import "../../i18n/api";

export const MODERN = "2026-07-28";
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED = [MODERN, ...LEGACY];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const SERVER_INFO = { name: "bergwork-projects", title: "berg:work Projects" };

export const instructions = () => [tr("api.bergWorkProjectsIsThe"), tr("api.projectsCanBeReferencedBy"), tr("api.startWithProjectslistOrSearch")].map((x) => x.trim()).join(" ");

const PROJECT_URI = /^bergwork:\/\/project\/(.+)$/;

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown> & { _meta?: Record<string, unknown> };
}

class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
    public data?: unknown,
    public http = 200,
  ) {
    super(message);
  }
}

/** `=?base64?…?=` aus Kopfzeilen (MCP 2026-07-28, Value Encoding) */
export function decodeHeader(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const m = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!m) return value;
  try {
    // kodierung-ok: Kopfzeilenwert (MCP: UTF-8 per Spezifikation), keine Datei
    return new TextDecoder().decode(Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

function tools(ctx: OpContext) {
  // nur Werkzeuge der Programme, die das Unternehmen nutzt (Module)
  const s = ctx.state();
  return OPS.filter((o) => (o.scope === "read" || ctx.client.scopes.includes("write")) && opAvailable(s, o)).map((o) => ({
    name: o.name,
    title: o.title,
    description: o.description,
    inputSchema: jsonSchema(o.input),
    annotations: { title: o.title, readOnlyHint: o.scope === "read", destructiveHint: !!o.destructive, idempotentHint: o.scope === "read" || !!o.idempotent, openWorldHint: false },
  }));
}

const isRaw = (v: unknown): v is RawResult => typeof v === "object" && v !== null && "raw" in v;

async function callTool(ctx: OpContext, params: Record<string, unknown>) {
  const name = String(params.name ?? "");
  const op = opByName(name);
  if (!op) throw new RpcError(-32602, tr("api.unknownTool", { name }));
  const args = (params.arguments ?? {}) as Record<string, unknown>;
  if (typeof args !== "object" || Array.isArray(args)) throw new RpcError(-32602, tr("api.argumentsMustBeAnObject"));
  try {
    const result = await execute(ctx, op, args);
    if (isRaw(result)) return { content: [{ type: "text", text: result.raw.body }] };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch (error) {
    // Fehler bei der Ausführung gehen an das Modell (es kann korrigieren), nicht als Protokollfehler
    const text = error instanceof ApiError ? `${error.message}${error.status === 403 ? "" : ` (${error.status})`}` : error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text }], isError: true };
  }
}

function projectResource(s: State, ref: string) {
  const p = findProject(s, ref);
  if (!p) throw new RpcError(-32002, tr("api.resourceNotFoundBergworkProject", { ref }), { uri: `bergwork://project/${ref}` });
  const tasks = s.tasks.filter((t) => t.projectId === p.id && !t.deleted && !isCompleted(s, t)).map((t) => taskView(s, t));
  const mails = listConversations(s, contextMailboxes(s, { scope: "company", projectId: p.id }), "project:all", p.id).slice(0, 20).map((c) => conversationView(s, c));
  return { ...projectDetail(s, p), openTasks: tasks, recentConversations: mails };
}

function prompts() {
  return [
    { name: "projekt_status", title: tr("api.projectStatus"), description: tr("api.summarizesTheStatusOpenTasks"), arguments: [{ name: "projectId", description: tr("api.projectIdNumberOrName"), required: true }] },
    { name: "posteingang_aufraeumen", title: tr("api.cleanUpInbox"), description: tr("api.assignsUnassignedInboxEmailsTo"), arguments: [] },
  ];
}

function prompt(s: State, name: string, args: Record<string, string>) {
  if (name === "projekt_status") {
    const p = findProject(s, args.projectId ?? "");
    if (!p) throw new RpcError(-32602, tr("api.projectNotFound", { value: args.projectId ?? "" }));
    const uri = `bergwork://project/${p.id}`;
    return {
      description: tr("api.statusOf", { project: projectTitle(p, s) }),
      messages: [
        { role: "user", content: { type: "text", text: tr("api.brieflySummarizeTheStatusOf", { project: projectTitle(p, s) }) } },
        { role: "user", content: { type: "resource", resource: { uri, mimeType: "application/json", text: JSON.stringify(projectResource(s, p.id)) } } },
      ],
    };
  }
  if (name === "posteingang_aufraeumen") {
    const projects = s.projects.filter((p) => !p.archived).map((p) => projectSummary(s, p)).map((p) => `${p.id}: ${p.title}`);
    return {
      description: tr("api.cleanUpInbox"),
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: tr("api.helpMeGetMyInbox", { join: projects.join("\n") }),
          },
        },
      ],
    };
  }
  throw new RpcError(-32602, tr("api.unknownPrompt", { name }));
}

async function dispatch(ctx: OpContext, method: string, params: Record<string, unknown>, version: string): Promise<Record<string, unknown>> {
  const s = ctx.state();
  switch (method) {
    case "server/discover":
      return { supportedVersions: SUPPORTED, capabilities: { tools: {}, resources: {}, prompts: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { ...SERVER_INFO, version } }, instructions: instructions() };
    case "ping":
      return {};
    case "tools/list":
      return { tools: tools(ctx) };
    case "tools/call":
      return callTool(ctx, params);
    case "resources/list":
      return {
        resources: s.projects
          .filter((p) => !p.archived)
          .sort((a, b) => a.number.localeCompare(b.number))
          .map((p) => ({ uri: `bergwork://project/${p.id}`, name: p.id, title: projectTitle(p, s), description: tr("api.projectTeamVariablesRolesOpen", { project: projectTitle(p, s) }), mimeType: "application/json" })),
      };
    case "resources/templates/list":
      return { resourceTemplates: [{ uriTemplate: "bergwork://project/{projectId}", name: "project", title: tr("common.project"), description: tr("api.projectByIdNumberOr"), mimeType: "application/json" }] };
    case "resources/read": {
      const uri = String(params.uri ?? "");
      const m = PROJECT_URI.exec(uri);
      if (!m) throw new RpcError(-32002, tr("api.resourceNotFound", { uri }), { uri });
      return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(projectResource(s, decodeURIComponent(m[1]!)), null, 2) }] };
    }
    case "prompts/list":
      return { prompts: prompts() };
    case "prompts/get":
      return prompt(s, String(params.name ?? ""), (params.arguments ?? {}) as Record<string, string>);
    case "logging/setLevel":
      return {};
    default:
      throw new RpcError(-32601, tr("api.methodNotFound", { method }));
  }
}

const rpcError = (id: RpcMessage["id"], e: RpcError) => ({ jsonrpc: "2.0", id: id ?? null, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } });

/** Eine HTTP-POST-Anfrage an /mcp */
export async function handleMcp(ctx: OpContext, req: HttpRequest, version = ""): Promise<HttpReply> {
  let msg: RpcMessage;
  try {
    msg = JSON.parse(req.body) as RpcMessage;
  } catch {
    return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });  // i18n-ignore – JSON-RPC-Standardtext
  }
  if (Array.isArray(msg) || typeof msg !== "object" || msg === null) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: tr("api.expectedASingleJsonrpcMessage") } });
  // Antworten des Clients (ältere Versionen) und Benachrichtigungen: nur annehmen
  if (!msg.method) return { status: 202, body: "" };
  const notification = !("id" in msg);
  const params = (msg.params ?? {}) as Record<string, unknown> & { _meta?: Record<string, unknown> };
  const metaVersion = typeof params._meta?.[META_VERSION] === "string" ? (params._meta[META_VERSION] as string) : undefined;
  const headerVersion = req.headers["mcp-protocol-version"];

  try {
    if (msg.method === "initialize") {
      // Ältere Clients: Version aushandeln (gewünschte, wenn unterstützt, sonst die neueste ältere)
      const requested = String(params.protocolVersion ?? "");
      const protocolVersion = (LEGACY as readonly string[]).includes(requested) ? requested : LEGACY[0];
      return json(200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion, capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } }, serverInfo: { ...SERVER_INFO, version }, instructions: instructions() } });
    }

    if (metaVersion !== undefined) {
      // 2026-07-28: Kopfzeilen müssen zum Inhalt passen
      const mismatch = (text: string) => new RpcError(-32020, `Header mismatch: ${text}`, undefined, 400);
      if (headerVersion !== metaVersion) throw mismatch(`MCP-Protocol-Version "${headerVersion ?? ""}" ≠ "${metaVersion}"`);
      if (metaVersion !== MODERN) throw new RpcError(-32022, "Unsupported protocol version", { supported: SUPPORTED, requested: metaVersion }, 400);
      if (req.headers["mcp-method"] !== msg.method) throw mismatch(`Mcp-Method "${req.headers["mcp-method"] ?? ""}" ≠ "${msg.method}"`);
      if (msg.method === "tools/call" || msg.method === "resources/read" || msg.method === "prompts/get") {
        const bodyName = String(params.name ?? params.uri ?? "");
        const headerName = decodeHeader(req.headers["mcp-name"]);
        if (headerName !== bodyName) throw mismatch(`Mcp-Name "${headerName ?? ""}" ≠ "${bodyName}"`);
      }
      if (notification) return { status: 202, body: "" };
      try {
        const result = await dispatch(ctx, msg.method, params, version);
        return json(200, { jsonrpc: "2.0", id: msg.id, result: { resultType: "complete", ...result } });
      } catch (e) {
        if (e instanceof RpcError && e.code === -32601) e.http = 404;
        throw e;
      }
    }

    // Ältere Versionen (nach `initialize`); ohne Kopfzeile gilt 2025-03-26
    if (headerVersion && !SUPPORTED.includes(headerVersion)) throw new RpcError(-32022, "Unsupported protocol version", { supported: SUPPORTED, requested: headerVersion }, 400);
    if (headerVersion === MODERN) throw new RpcError(-32020, tr("api.headerMismatchMetaIoModelcontextprotocol"), undefined, 400);
    if (notification) return { status: 202, body: "" };
    return json(200, { jsonrpc: "2.0", id: msg.id, result: await dispatch(ctx, msg.method, params, version) });
  } catch (error) {
    const e = error instanceof RpcError ? error : new RpcError(-32603, error instanceof Error ? error.message : String(error));
    return json(e.http, rpcError(msg.id, e));
  }
}
