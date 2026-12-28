// Geteilte Bergwork-Dateien, die jemand von Hand geändert hat (Rückmeldung 24.11.2026: die Projektdateien sollen
// vollständig über die Oberfläche änderbar sein und Handänderungen vertragen; interne Notiz dateien-von-hand).
//
// Eine Stelle für alle Leser und Schreiber (graph/doc-file.ts):
// - Bytes → Text mit Kodierung: UTF-8 mit/ohne BOM, UTF-16 mit BOM (Windows-Editor), sonst Windows-1252.
// - Text → JSON-Objekt. Leer, kaputt oder kein Objekt: „unlesbar“. Die Datei wird dann nie geschrieben (auch nicht
//   „repariert“), der bekannte Stand bleibt, ein Hinweis nennt die Datei und die Auswege.
// - Gelesenes Objekt je Feld prüfen (`checkDoc`): ein Feld mit falschem Typ, ein ungültiger Listeneintrag oder ein
//   fehlendes Pflichtfeld wird nicht übernommen – dort bleibt der bekannte Wert (Hinweis „ungültig: …“); alles andere
//   gilt. Unbekannte Felder bleiben unangetastet (die Schreiber führen je Schlüssel zusammen).

import { decodeText, fromBase64 } from "./text-encoding";

export type DocProblem = "empty" | "syntax" | "notObject";

export type DocParse = { ok: true; doc: Record<string, unknown> } | { ok: false; problem: DocProblem; detail: string };

/** Text (ohne BOM) → JSON-Objekt */
export function parseDocText(text: string): DocParse {
  const body = text.replace(/^﻿/, "");
  if (!body.trim()) return { ok: false, problem: "empty", detail: "leer" }; // i18n-ignore (Protokoll)
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    return { ok: false, problem: "syntax", detail: error instanceof Error ? error.message.slice(0, 160) : "JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, problem: "notObject", detail: Array.isArray(value) ? "Liste" : typeof value }; // i18n-ignore (Protokoll)
  return { ok: true, doc: value as Record<string, unknown> };
}

/** Bytes → JSON-Objekt (Kodierung erkannt) */
export const parseDocBytes = (bytes: Uint8Array): DocParse => parseDocText(decodeText(bytes).text);

/** Base64 (Graph `responseType: "base64"`) → JSON-Objekt */
export const parseDocBase64 = (b64: string): DocParse => parseDocBytes(fromBase64(b64));

// ---------------------------------------------------------------- Prüfung je Feld

type Kind = "string" | "number" | "boolean" | "array" | "object";

interface FieldRule {
  kind: Kind;
  /** fehlt = ungültig (bekannter Wert bleibt); sonst heißt „fehlt“: geleert */
  required?: boolean;
  /** Listeneinträge bzw. Werte eines Objekts: ungültige werden einzeln verworfen */
  entry?: (x: unknown) => boolean;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const kindOf = (v: unknown): Kind | "null" => (v === null ? "null" : Array.isArray(v) ? "array" : (typeof v as Kind));
const withId = (x: unknown) => isObj(x) && isStr(x.id);
const withKey = (x: unknown) => isObj(x) && isStr(x.key);
const segment = (x: unknown) => isObj(x) && isStr(x.id) && isStr(x.start);

/** Bekannte Felder je Datei. Nicht aufgeführte Felder sind frei (neuere App-Fassung, eigene Notizen). */
const RULES: Record<string, Record<string, FieldRule>> = {
  "projekt.json": {
    id: { kind: "string", required: true },
    number: { kind: "string" },
    icon: { kind: "string" },
    iconColor: { kind: "string" },
    emoji: { kind: "string" },
    createdAt: { kind: "string" },
    ownerId: { kind: "string" },
    memberIds: { kind: "array", required: true, entry: isStr },
    templateId: { kind: "string" },
    templateVersion: { kind: "number" },
    archived: { kind: "boolean" },
    variables: { kind: "array", required: true, entry: (x) => withKey(x) && ["string", "number", "boolean", "undefined"].includes(typeof (x as { value?: unknown }).value) },
    roles: { kind: "array", required: true, entry: (x) => withKey(x) && Array.isArray((x as { contactIds?: unknown }).contactIds) },
    lastActivity: { kind: "string" },
    attachmentRule: { kind: "object" },
    automations: { kind: "array", entry: withId },
    automationOverrides: { kind: "object" },
    contactSuggestions: { kind: "boolean" },
    links: { kind: "object" },
    budget: { kind: "object" },
    costCenter: { kind: "string" },
    tasks: { kind: "object", entry: isObj },
    channelPins: { kind: "object", entry: isObj },
    statuses: { kind: "array", entry: isObj },
    m365: { kind: "object", required: true },
  },
  "einrichtung.json": {
    company: { kind: "object", required: true },
    setup: { kind: "object", required: true },
    templates: { kind: "array", required: true, entry: withId },
  },
  "zeiten.json": {
    work: { kind: "array", required: true, entry: segment },
    activities: { kind: "array", required: true, entry: segment },
    timerMemory: { kind: "object" },
  },
  "projekt-team.json": {
    contacts: { kind: "object", entry: isObj },
    stamps: { kind: "object", entry: isObj },
    conflicts: { kind: "object", entry: isObj },
  },
  "termine.json": { events: { kind: "object", entry: isObj } },
  "mails.json": { mails: { kind: "object", entry: isObj } },
  "mitarbeiter.json": { members: { kind: "array", required: true, entry: (x) => isObj(x) && isStr(x.email) } },
};

const kinds = (spec: Partial<Record<Kind, string>>): Record<string, Kind> => Object.fromEntries(Object.entries(spec).flatMap(([kind, keys]) => keys!.split(" ").map((k) => [k, kind as Kind])));

/** Einstellungen des Unternehmens (`setup.*`): erwarteter Typ, auch wenn die App den Wert noch nicht kennt */
const SETUP_KINDS = /* @__PURE__ */ kinds({
  string: "tenant numberScheme currency inboxPattern docTemplatesFolder deadlineVariable teamId teamSource unassignedTasksFor completedAt consentAt",
  number: "projectDepth",
  boolean: "shareProjectMails",
  array: "folders createProjectsIds editTemplatesIds workflow absenceCategories intakeFolders presets coStewards history automations",
  object: "projectsStorage behavior attachmentRule links billing insights kindLabels modules contactSuggestions region holidays mailboxAccess approval origin steward companyMailbox",
});

/** Persönliche Einstellungen (einstellungen.json `setup.*`) */
const PERSONAL_KINDS = /* @__PURE__ */ kinds({
  string: "completedAt since areaCount eventCount",
  number: "weekHours",
  boolean: "oneDriveConfirmed timeTracking timeCalendar timeCalendarWork",
  array: "projectFolders mailboxIds calendarIds workDays hiddenTabs pinnedProjects intakeFolders",
  object: "personColors timeClock behavior downloads",
});

export interface DocCheck {
  /** zum Übernehmen: ungültige Felder durch den bekannten Wert ersetzt (bzw. weggelassen, wenn es keinen gibt) */
  doc: Record<string, unknown>;
  /** ungültige Felder bzw. Einträge („memberIds“, „variables[2]“, „setup.numberScheme“) */
  invalid: string[];
}

/**
 * Gelesene Datei je Feld prüfen. `known` = der Stand, den die App gerade hat, in Dateiform (z. B. `projectToDoc`):
 * daraus kommt der Wert für ungültige Felder; für verschachtelte Einstellungen (einrichtung.json `setup.*`,
 * einstellungen.json `setup.*`) gibt er auch den erwarteten Typ vor.
 */
export function checkDoc(file: string, doc: Record<string, unknown>, known?: Record<string, unknown> | null): DocCheck {
  const out: Record<string, unknown> = { ...doc };
  const invalid: string[] = [];
  /** bekannter Wert; ohne ihn bei Listen/Objekten leer (nie `undefined`, wo die App eine Liste erwartet) */
  const keep = (k: string, kind?: Kind) => {
    if (known && known[k] !== undefined) out[k] = known[k];
    else if (kind === "array") out[k] = [];
    else if (kind === "object") out[k] = {};
    else delete out[k];
  };
  for (const [k, rule] of Object.entries(RULES[file] ?? {})) {
    const v = doc[k];
    if (v === undefined || v === null) {
      if (rule.required) {
        invalid.push(k);
        keep(k, rule.kind);
      } else delete out[k];
      continue;
    }
    if (kindOf(v) !== rule.kind) {
      invalid.push(k);
      keep(k, rule.required ? rule.kind : undefined);
      continue;
    }
    if (rule.entry && rule.kind === "array") {
      const list = v as unknown[];
      const good = list.filter((x, i) => rule.entry!(x) || (invalid.push(`${k}[${i}]`), false));
      if (good.length !== list.length) out[k] = good;
    } else if (rule.entry && rule.kind === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      const good = entries.filter(([key, x]) => rule.entry!(x) || (invalid.push(`${k}.${key}`), false));
      if (good.length !== entries.length) out[k] = Object.fromEntries(good);
    }
  }
  // Variablenwert als Zahl eingetippt (`"value": 12`): gemeint ist der Text
  if (file === "projekt.json" && Array.isArray(out.variables) && out.variables.some((x) => typeof (x as { value?: unknown }).value !== "string"))
    out.variables = (out.variables as Record<string, unknown>[]).map((x) => (typeof x.value === "string" ? x : { ...x, value: x.value === undefined ? "" : String(x.value) }));
  // verschachtelte Einstellungen: Typ wie der bekannte Wert (null/fehlt = geleert, erlaubt)
  if (file === "einrichtung.json" && isObj(out.setup)) {
    const ref = isObj(known?.setup) ? known.setup : {};
    const setup = { ...out.setup };
    for (const [k, v] of Object.entries(setup)) {
      const r = ref[k];
      const want = r !== undefined && r !== null ? kindOf(r) : SETUP_KINDS[k];
      if (v === null || v === undefined || !want || kindOf(v) === want) continue;
      invalid.push(`setup.${k}`);
      if (r !== undefined && r !== null) setup[k] = r;
      else delete setup[k];
    }
    out.setup = setup;
  }
  if (file === "einrichtung.json" && isObj(out.company) && out.company.name !== undefined && !isStr(out.company.name)) {
    invalid.push("company.name");
    out.company = { ...out.company, name: isObj(known?.company) ? known.company.name : "" };
  }
  if (file === "einstellungen.json") {
    for (const [k, v] of Object.entries(doc)) {
      if (k.startsWith("device.")) {
        if (!withId(v)) {
          invalid.push(k);
          keep(k);
        }
        continue;
      }
      const r = known?.[k];
      const want = r !== undefined && r !== null ? kindOf(r) : PERSONAL_KINDS[k.slice(6)];
      if (!k.startsWith("setup.") || v === null || !want || kindOf(v) === want) continue;
      invalid.push(k);
      if (r !== undefined && r !== null) out[k] = r;
      else delete out[k];
    }
    if (doc.format !== 2 && doc.personalSetup !== undefined && !isObj(doc.personalSetup)) {
      invalid.push("personalSetup");
      delete out.personalSetup;
    }
  }
  return { doc: out, invalid };
}
