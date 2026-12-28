// Eingabeschemas der Schnittstelle: die Teilmenge von JSON Schema, die MCP (`inputSchema`) und OpenAPI brauchen,
// plus eine kleine Prüfung. REST-Abfrageparameter kommen als Text und werden vorher passend umgewandelt.
import { t } from "../../i18n";
import "../../i18n/api";

export interface StringSchema {
  type: "string";
  description?: string;
  enum?: string[];
  format?: "date" | "date-time" | "email";
  minLength?: number;
  maxLength?: number;
  default?: string;
  nullable?: boolean;
}

export interface NumberSchema {
  type: "integer" | "number";
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: number;
}

export type Schema =
  | StringSchema
  | NumberSchema
  | { type: "boolean"; description?: string; default?: boolean }
  | { type: "array"; description?: string; items: Schema; maxItems?: number }
  | ObjectSchema;

export interface ObjectSchema {
  type: "object";
  description?: string;
  properties: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
}

/** Beschreibung als Text oder Funktion (übersetzt erst beim Lesen, damit ein Sprachwechsel sofort wirkt); Reihenfolge
 * der Felder wie gehabt: type, description, Rest */
type Text = string | (() => string);
function described<T extends object>(type: string, description: Text | undefined, rest: T): T & { type: string } {
  const out = { type } as T & { type: string };
  if (description !== undefined) Object.defineProperty(out, "description", { get: typeof description === "function" ? description : () => description, enumerable: true });
  return Object.assign(out, rest);
}

export const str = (description: Text, extra: Omit<StringSchema, "type" | "description"> = {}): Schema => described("string", description, extra) as Schema;
export const int = (description: Text, extra: Omit<NumberSchema, "type" | "description"> = {}): Schema => described("integer", description, extra) as Schema;
export const num = (description: Text, extra: Omit<NumberSchema, "type" | "description"> & { nullable?: boolean } = {}): Schema => described("number", description, extra) as Schema;
export const bool = (description: Text): Schema => described("boolean", description, {}) as Schema;
export const arr = (description: Text, items: Schema): Schema => described("array", description, { items }) as Schema;
export const obj = (properties: Record<string, Schema>, required: string[] = [], description?: Text): ObjectSchema => described("object", description, { properties, required, additionalProperties: false }) as ObjectSchema;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Fehlertexte (leer = gültig) */
export function validate(schema: Schema, value: unknown, path = ""): string[] {
  const at = path || t("api.input");
  if (value === undefined) return [];
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [t("api.expectedAnObject", { at })];
      const v = value as Record<string, unknown>;
      const errors: string[] = [];
      for (const key of schema.required ?? []) if (v[key] === undefined) errors.push(t("api.missing", { value: path ? `${path}.` : "", key }));
      for (const [key, sub] of Object.entries(v)) {
        const prop = schema.properties[key];
        if (!prop) {
          if (schema.additionalProperties === false) errors.push(t("api.unknownField", { value: path ? `${path}.` : "", key }));
          continue;
        }
        if (sub === null) {
          if (!("nullable" in prop && prop.nullable)) errors.push(t("api.canTBeNull", { value: path ? `${path}.` : "", key }));
          continue;
        }
        errors.push(...validate(prop, sub, path ? `${path}.${key}` : key));
      }
      return errors;
    }
    case "array":
      if (!Array.isArray(value)) return [t("api.expectedAList", { at })];
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return [t("api.atMostItems", { at, maxItems: schema.maxItems })];
      return value.flatMap((item, i) => validate(schema.items, item, `${at}[${i}]`));
    case "string":
      if (typeof value !== "string") return [t("api.expectedText", { at })];
      if (schema.enum && !schema.enum.includes(value)) return [t("api.oneOf", { at, join: schema.enum.join(", ") })];
      if (schema.format === "date" && !DATE.test(value)) return [t("api.expectedADateYyyymmdd", { at })];
      if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) return [t("api.expectedAPointInTime", { at })];
      if (schema.minLength !== undefined && value.trim().length < schema.minLength) return [t("api.canTBeEmpty", { at })];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return [t("api.atMostCharacters", { at, maxLength: schema.maxLength })];
      return [];
    case "integer":
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value) || (schema.type === "integer" && !Number.isInteger(value))) return [t("api.expectedANumber", { at })];
      if (schema.minimum !== undefined && value < schema.minimum) return [t("api.atLeast", { at, minimum: schema.minimum })];
      if (schema.maximum !== undefined && value > schema.maximum) return [t("api.atMost", { at, maximum: schema.maximum })];
      return [];
    case "boolean":
      return typeof value === "boolean" ? [] : [t("api.expectedTrueFalse", { at })];
  }
}

/** Abfrageparameter (Text) in die Typen des Schemas umwandeln; Listen kommagetrennt oder wiederholt */
export function coerceQuery(schema: ObjectSchema, params: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const prop = schema.properties[key];
    const all = params.getAll(key);
    const raw = all[all.length - 1]!;
    if (!prop) {
      out[key] = raw;
      continue;
    }
    switch (prop.type) {
      case "integer":
      case "number":
        out[key] = raw.trim() === "" ? undefined : Number(raw);
        break;
      case "boolean":
        out[key] = raw === "" || raw === "true" || raw === "1" ? true : raw === "false" || raw === "0" ? false : raw;
        break;
      case "array":
        out[key] = all.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
        break;
      default:
        out[key] = raw;
    }
  }
  return out;
}

/** Als JSON Schema (MCP `inputSchema`, OpenAPI 3.1): `nullable` → Typ-Liste */
export function jsonSchema(schema: Schema): Record<string, unknown> {
  if (schema.type === "object") {
    const { properties, ...rest } = schema;
    return { ...rest, properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, jsonSchema(v)])) };
  }
  if (schema.type === "array") return { ...schema, items: jsonSchema(schema.items) };
  if ("nullable" in schema && schema.nullable) {
    const { nullable: _n, ...rest } = schema;
    return { ...rest, type: [schema.type, "null"] };
  }
  return { ...schema };
}
