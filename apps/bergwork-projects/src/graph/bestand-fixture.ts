// Bestand als Fixture (Rückmeldung 23.11.2026: auch prüfen, wie sich die Korrekturen bei Konten verhalten, die schon
// falsch angelegte Daten haben): Mock-Mandant (SharePoint, OneDrive, Planner, Postfächer)
// und je Gerät der gespeicherte Zustand samt Schlüsselspeicher (Warteschlange, Delta-Stände). Erzeugt mit dem Code
// einer älteren Fassung (0.1.19), gelesen von der neuen – wie ein Update, bei dem die Daten liegen bleiben.
// Nur Testcode; absichtlich ohne Importe aus der App, damit dieselbe Datei in jedem Stand läuft (interne Notiz/
// bestand-martin.md).

import type { KeyValueStore } from "./types";

/** Schlüsselspeicher wie memoryKv, aber auslesbar (für die Fixture) und vorbelegbar (nach dem „Update“) */
export function dumpableKv(initial: Record<string, unknown> = {}): KeyValueStore & { dump(): Record<string, unknown> } {
  const mem = new Map<string, unknown>(Object.entries(structuredClone(initial)));
  return {
    async get<T>(key: string) {
      return (mem.has(key) ? structuredClone(mem.get(key)) : null) as T | null;
    },
    async set(key, value) {
      if (value === null || value === undefined) mem.delete(key);
      else mem.set(key, structuredClone(value));
    },
    dump: () => structuredClone(Object.fromEntries(mem)),
  };
}

/** Maps, Sets und Bytes JSON-fähig (der Mock-Mandant besteht aus verschachtelten Maps) */
export function encode(value: unknown): unknown {
  if (value instanceof Map) return { $map: [...value.entries()].map(([k, v]) => [encode(k), encode(v)]) };
  if (value instanceof Set) return { $set: [...value].map(encode) };
  if (value instanceof Uint8Array) return { $bytes: btoa(Array.from(value, (c) => String.fromCharCode(c)).join("")) };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v !== "function").map(([k, v]) => [k, encode(v)]));
  return value;
}

export function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ("$map" in o) return new Map((o.$map as [unknown, unknown][]).map(([k, v]) => [decode(k), decode(v)]));
    if ("$set" in o) return new Set((o.$set as unknown[]).map(decode));
    if ("$bytes" in o) return Uint8Array.from(atob(o.$bytes as string), (c) => c.charCodeAt(0));
    if ("$date" in o) return new Date(o.$date as string);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decode(v)]));
  }
  return value;
}

export interface DeviceDump {
  /** Anmeldeadresse */
  user: string;
  /** gespeicherter Zustand (wie platform/persist.ts ihn beim Neustart lädt) */
  state: unknown;
  /** Schlüsselspeicher: Warteschlange, Delta-Links, Postfach-Fenster */
  kv: Record<string, unknown>;
}

export interface BestandFixture {
  meta: { erzeugtMit: string; commit?: string; at: string; ablauf: string[] };
  /**
   * Gemischtbetrieb: JSON-Dateien, bevor die ältere Fassung (0.1.19) auf dem von der neueren bearbeiteten Mandanten lief
   * (`jsonFiles`), und welche Dateien sie dabei geschrieben hat (Pfade wie in `jsonFiles`)
   */
  schluessel?: { vorher: Record<string, JsonFile>; geschrieben: string[]; /** Pläne je Titel vorher */ plaene?: Record<string, number> };
  /** höchste vergebene Mock-ID (der neue Mock vergibt danach weiter, nie doppelt) */
  idCounter: number;
  tenant: unknown;
  devices: Record<string, DeviceDump>;
}

/** Zähler der Mock-IDs auslesen (über eine neue ID) */
export function currentIdCounter(mockId: (prefix: string) => string): number {
  return parseInt(mockId("x").slice(1), 16);
}

/** Mock-IDs bis hinter den gespeicherten Stand weiterzählen */
export function advanceIds(mockId: (prefix: string) => string, to: number) {
  while (currentIdCounter(mockId) < to);
}

/**
 * Wie Graph für jemanden, der nicht Mitglied der Gruppe ist: Planner-Pläne und -Buckets des Firmenteams antworten 403
 * (der Mock selbst prüft das in 0.1.19 noch nicht). Gilt für Martin, bis Florian ihn ins Team aufnimmt.
 */
export function asNonMember<M extends { fetch: typeof fetch; tenant: { team: unknown } }>(mock: M, userId: string): M {
  const blocked = (u: string) => {
    const team = mock.tenant.team as { id: string; members: { userId?: unknown }[] } | null;
    if (!team || team.members.some((m) => m.userId === userId)) return false;
    return /\/planner\/(plans|buckets|tasks)/.test(u) || u.includes(`/groups/${team.id}/planner`);
  };
  const f: typeof fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // i18n-ignore (Testgerüst: Graph-Fehlertext, nicht für Nutzer)
    const forbidden = { error: { code: "Forbidden", message: "Not a member of the group" } };
    if (blocked(decodeURIComponent(u))) return new Response(JSON.stringify(forbidden), { status: 403, headers: { "content-type": "application/json" } });
    // $batch: gesperrte Teilanfragen einzeln mit 403 beantworten, den Rest normal
    if (/\/\$batch(\?|$)/.test(u) && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { requests: { id: string; url: string }[] };
      const deny = body.requests.filter((r) => blocked(decodeURIComponent(r.url)));
      if (deny.length) {
        const rest = body.requests.filter((r) => !deny.includes(r));
        const answered = rest.length ? ((await (await mock.fetch(input, { ...init, body: JSON.stringify({ ...body, requests: rest }) })).json()) as { responses: unknown[] }).responses : [];
        return new Response(JSON.stringify({ responses: [...answered, ...deny.map((r) => ({ id: r.id, status: 403, body: forbidden }))] }), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    return mock.fetch(input, init);
  };
  return new Proxy(mock, { get: (t, k) => (k === "fetch" ? f : (t as unknown as Record<string | symbol, unknown>)[k]) });
}

/** Inhalt einer JSON-Datei im Mandanten: alle Schlüsselpfade (Listen als `[]`) und der Text */
export interface JsonFile {
  keys: string[];
  text: string;
}

type TenantLike = { drives: Map<string, { id: string; items: Map<string, { name: string; parentId?: string | null; content?: string | null }> }> };

/** Pfad eines Elements im Laufwerk (`<driveId>:/a/b/c.json`) */
function itemPath(d: TenantLike["drives"] extends Map<string, infer D> ? D : never, id: string): string {
  const parts: string[] = [];
  for (let it = d.items.get(id); it; it = it.parentId ? d.items.get(it.parentId) : undefined) parts.unshift(it.name);
  return `${d.id}:${parts.slice(1).join("/")}`;
}

/** Schlüsselpfade eines JSON-Werts: `a`, `a.b`, `a.list[]`, `a.list[].x` */
export function keyPaths(v: unknown, prefix = "", out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keyPaths(x, `${prefix}[]`, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.add(p);
      keyPaths(x, p, out);
    }
  return out;
}

/** Planner-Pläne je Titel */
export function planCounts(tenant: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of (tenant as { plans: Map<string, { title: string }> }).plans.values()) out[p.title] = (out[p.title] ?? 0) + 1;
  return out;
}

/** Alle JSON-Dateien der App im Mandanten (Ablage `.bergwork`, App-Ordner): Pfad → Schlüssel und Text */
export function jsonFiles(tenant: unknown): Record<string, JsonFile> {
  const out: Record<string, JsonFile> = {};
  for (const d of (tenant as TenantLike).drives.values())
    for (const [id, it] of d.items) {
      if (!it.name.endsWith(".json") || !it.content) continue;
      // kodierung-ok: eigene JSON-Dateien der App (immer UTF-8), nur im Testgerüst gelesen
      const text = new TextDecoder().decode(Uint8Array.from(atob(it.content), (c) => c.charCodeAt(0)));
      let doc: unknown;
      try {
        doc = JSON.parse(text);
      } catch {
        continue;
      }
      out[itemPath(d, id)] = { keys: [...keyPaths(doc)].sort(), text };
    }
  return out;
}
