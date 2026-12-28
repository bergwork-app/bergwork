// REST/JSON unter /api/v1: Pfad → Operation (ops.ts), Pfad-, Abfrage- und Körperparameter → Eingabe.

import { ApiError, execute, OPS, type Op, type OpContext, type RawResult } from "./ops";
import { coerceQuery } from "./schema";
import { buildOpenApi } from "./openapi";
import { t } from "../../i18n";
import "../../i18n/api";

export interface HttpRequest {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpReply {
  status: number;
  contentType?: string;
  body: string;
}

export const json = (status: number, value: unknown): HttpReply => ({ status, contentType: "application/json", body: JSON.stringify(value) });

const BASE = "/api/v1";

/** Passt der Pfad auf das Muster? Liefert die Pfadparameter */
function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/").filter(Boolean);
  const b = path.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const seg = a[i]!;
    if (seg.startsWith("{") && seg.endsWith("}")) params[seg.slice(1, -1)] = decodeURIComponent(b[i]!);
    else if (seg !== b[i]) return null;
  }
  return params;
}

/** Statische Pfade vor Parameterpfaden (/files/search vor /files/{id}) */
const ROUTES = [...OPS].sort((x, y) => Number(x.path.includes("{")) - Number(y.path.includes("{")));

export function findRoute(method: string, path: string): { op: Op; params: Record<string, string> } | "method" | null {
  let pathKnown = false;
  for (const op of ROUTES) {
    const params = matchPath(op.path, path);
    if (!params) continue;
    pathKnown = true;
    if (op.method === method) return { op, params };
  }
  return pathKnown ? "method" : null;
}

const isRaw = (v: unknown): v is RawResult => typeof v === "object" && v !== null && "raw" in v;

export function errorReply(error: unknown): HttpReply {
  if (error instanceof ApiError) return json(error.status, { error: error.message, ...(error.details ? { details: error.details } : {}) });
  console.error("Schnittstelle", error);
  return json(500, { error: error instanceof Error ? error.message : String(error) });
}

export async function handleRest(ctx: OpContext, req: HttpRequest, version = ""): Promise<HttpReply> {
  const path = req.path.startsWith(BASE) ? req.path.slice(BASE.length) || "/" : req.path;
  const method = req.method.toUpperCase();
  if (path === "/openapi.json" && method === "GET") return json(200, buildOpenApi(version));
  const route = findRoute(method, path);
  if (route === null) return json(404, { error: t("api.unknownPath", { path: req.path }) });
  if (route === "method") return json(405, { error: t("api.isnTAllowedHere", { method }) });
  try {
    let body: Record<string, unknown> = {};
    if (req.body.trim()) {
      const parsed: unknown = JSON.parse(req.body);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ApiError(400, t("api.expectedAJsonObject"));
      body = parsed as Record<string, unknown>;
    }
    const args = { ...coerceQuery(route.op.input, new URLSearchParams(req.query)), ...body, ...route.params };
    const result = await execute(ctx, route.op, args);
    if (isRaw(result)) return { status: 200, contentType: result.raw.contentType, body: result.raw.body };
    return json(method === "POST" && route.op.name.endsWith("_create") ? 201 : 200, result);
  } catch (error) {
    if (error instanceof SyntaxError) return json(400, { error: t("api.invalidJson") });
    return errorReply(error);
  }
}
