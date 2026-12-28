// Prüft Anfragen gegen die offizielle Microsoft-Graph-API-Beschreibung (Teilmenge in openapi-subset.ts):
// Gibt es Pfad und Methode, und heißen alle Felder im Körper so, wie Graph sie kennt (rekursiv über die Schemas)?
// Graph-Beschreibungen haben keine Pflichtfelder; Pflichtangaben prüft der Mock selbst (z. B. planId, title).

import { OPENAPI_SUBSET, type OpenApiSubset } from "./openapi-subset";
import { withDocumented } from "./openapi-documented";

type Op = NonNullable<OpenApiSubset["paths"][string][string]>;

/** Dokumentierte Kurzformen stehen in der Beschreibung unter /drives/{drive-id} */
const alias = (path: string) => path.replace(/^\/(me|users\/[^/]+|groups\/[^/]+)\/drive\//, "/drives/{drive-id}/");

function regexOf(template: string): RegExp {
  const parts = template.split(/(\{[^}]+\})/).map((p) => (p.startsWith("{") ? "[^/]+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\(\\\)/g, "(?:\\(\\))?")));
  return new RegExp(`^${parts.join("")}$`);
}

export function createValidator(subset: OpenApiSubset = withDocumented(OPENAPI_SUBSET)) {
  const templates = Object.keys(subset.paths).map((t) => ({ t, rx: regexOf(t), params: (t.match(/\{/g) ?? []).length }));
  const addressed = subset.pathAddressed.map((t) => ({ t, rx: regexOf(t) }));

  function find(path: string) {
    return templates.filter((x) => x.rx.test(path)).sort((a, b) => a.params - b.params || a.t.length - b.t.length)[0];
  }

  function checkObject(value: unknown, schema: string, where: string, out: string[], depth = 0) {
    if (depth > 6 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const v of value) checkObject(v, schema, where, out, depth + 1);
      return;
    }
    // Abgeleiteter Typ (z. B. #microsoft.graph.fileAttachment statt attachment)
    const derived = (value as Record<string, unknown>)["@odata.type"];
    if (typeof derived === "string" && subset.schemas[derived.slice(1)]) schema = derived.slice(1);
    const s = subset.schemas[schema];
    if (!s) return;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.includes("@")) continue; // OData-Anmerkungen (@odata.type, …@odata.bind, @microsoft.graph.conflictBehavior)
      if (!(k in s.properties)) {
        if (!s.open) out.push(`${where}: unbekanntes Feld „${k}“ (${schema})`);
        continue;
      }
      const ref = s.properties[k];
      if (ref) checkObject(v, ref, `${where}.${k}`, out, depth + 1);
    }
  }

  return function validate(method: string, rawPath: string, body: unknown): string[] {
    const path = alias(decodeURIComponent(rawPath));
    if (path.includes(":/") || path.endsWith(":")) {
      const base = path.replace(/:\/.*$/, "").replace(/:$/, "").replace(/\/special\/approot$/, "/special/{driveItem-id}");
      return addressed.some((x) => x.rx.test(base)) || find(base) ? [] : [`Pfad-Adressierung auf unbekannter Basis ${base}`];
    }
    const hit = find(path);
    if (!hit) return [`Pfad nicht in der Graph-API-Beschreibung (Teilmenge mit mock-graph/extract-openapi.py neu erzeugen?)`];
    const ops = subset.paths[hit.t]!;
    const key = method.toLowerCase();
    if (!(key in ops)) return [`${method} für ${hit.t} nicht in der Teilmenge (neu erzeugen?)`];
    const op = ops[key] as Op | null;
    if (!op) return [`${method} gibt es laut Graph-API-Beschreibung für ${hit.t} nicht`];
    const out: string[] = [];
    if (op.body && body && typeof body === "object") {
      if (op.body.ref) checkObject(body, op.body.ref, "body", out);
      else if (op.body.inline && !op.body.open) {
        // Aktionsparameter: Graph vergleicht ohne Groß/Kleinschreibung
        const known = new Map(Object.entries(op.body.inline).map(([k, v]) => [k.toLowerCase(), v]));
        for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
          if (!known.has(k.toLowerCase())) out.push(`body: unbekannter Parameter „${k}“`);
          else if (known.get(k.toLowerCase())) checkObject(v, known.get(k.toLowerCase())!, `body.${k}`, out);
        }
      }
    }
    return out;
  };
}

export const OPENAPI_SOURCE = OPENAPI_SUBSET.source;
