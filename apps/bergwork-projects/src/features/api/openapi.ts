// OpenAPI-3.1-Beschreibung, erzeugt aus den Operationen (ops.ts). Die Datei docs/openapi.json wird daraus erzeugt
// und vom Test geprüft (`UPDATE_OPENAPI=1 npx vitest run src/features/api` schreibt sie neu).

import { OPS, opPermission } from "./ops";
import { jsonSchema, type ObjectSchema } from "./schema";
import { t } from "../../i18n";
import "../../i18n/api";
import "../../i18n/ansichten";

export const DEFAULT_PORT = 47821;

const ERROR = { $ref: "#/components/responses/Error" };

export function buildOpenApi(version = "") {
  const paths: Record<string, Record<string, unknown>> = {
    "/health": {
      get: { operationId: "health", summary: t("api.reachabilityAndVersionNoToken"), tags: [t("api.connection")], security: [], responses: { "200": { description: t("common.running"), content: { "application/json": { schema: { type: "object" } } } } } },
    },
    "/pair": {
      post: {
        operationId: "pair",
        summary: t("api.requestAccessNoTokenThe"),
        tags: [t("api.connection")],
        security: [],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, scopes: { type: "array", items: { type: "string", enum: ["read", "write"] } } }, required: ["name"] } } } },
        responses: { "200": { description: t("api.approved"), content: { "application/json": { schema: { type: "object", properties: { token: { type: "string" }, client: { type: "object" } } } } } }, "403": ERROR, "408": ERROR, "429": ERROR },
      },
    },
  };
  for (const op of OPS) {
    const pathParams = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const rest: ObjectSchema = { ...op.input, properties: Object.fromEntries(Object.entries(op.input.properties).filter(([k]) => !pathParams.includes(k))), required: (op.input.required ?? []).filter((k) => !pathParams.includes(k)) };
    const schema = jsonSchema(rest);
    const parameters = [
      ...pathParams.map((name) => ({ name, in: "path", required: true, schema: jsonSchema(op.input.properties[name]!) })),
      ...(op.method === "GET" || op.method === "DELETE"
        ? Object.entries(rest.properties).map(([name, s]) => ({ name, in: "query", required: (rest.required ?? []).includes(name), ...(s.description ? { description: s.description } : {}), schema: jsonSchema(s), ...(s.type === "array" ? { style: "form", explode: false } : {}) }))
        : []),
    ];
    const ok = op.name === "time_export"
      ? { description: t("common.file"), content: { "text/csv": { schema: { type: "string" } }, "application/json": { schema: { type: "object" } } } }
      : { description: t("api.result"), content: { "application/json": { schema: { type: "object" } } } };
    const status = op.method === "POST" && op.name.endsWith("_create") ? "201" : "200";
    (paths[op.path] ??= {})[op.method.toLowerCase()] = {
      operationId: op.name,
      summary: op.title,
      description: op.description,
      tags: [op.tag],
      "x-scope": op.scope,
      // Recht im Manifest von Automationen/Apps (domain/permissions.ts); `needs` = Microsoft-Berechtigungen darüber hinaus
      "x-permission": opPermission(op),
      ...(op.needs?.length ? { "x-needs": op.needs } : {}),
      // Programm (Modul), ohne das die Operation 404 liefert
      ...(op.module ? { "x-module": op.module } : {}),
      ...(op.destructive ? { "x-destructive": true } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(op.method === "POST" || op.method === "PATCH" ? { requestBody: { required: (rest.required ?? []).length > 0, content: { "application/json": { schema } } } } : {}),
      responses: { [status]: ok, "400": ERROR, "401": ERROR, "403": ERROR, "404": ERROR, "409": ERROR, "503": ERROR },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "berg:work Projects API",
      version: version || "1",
      /** 2 = Statusmodell: Aufgaben haben statusId + category (Grundart), `status` bleibt Alias; 3 = Module (`x-module`);
       * 4 = Dateiinhalte, Automationen, Rechte-Namen je Operation (`x-permission`) */
      "x-api-revision": 4,
      description:
        t("api.localInterfaceOfTheDesktop"),
    },
    servers: [{ url: `http://127.0.0.1:${DEFAULT_PORT}/api/v1` }],
    security: [{ bearer: [] }],
    tags: [...new Set([t("api.connection"), ...OPS.map((o) => o.tag)])].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: t("api.tokenBwpFromSettingsConnections") } },
      responses: { Error: { description: t("api.error"), content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, details: { type: "array", items: { type: "string" } } }, required: ["error"] } } } } },
    },
  };
}
