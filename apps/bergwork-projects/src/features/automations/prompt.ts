// „Anleitung für KI kopieren“: alles, was ein Sprachmodell (ChatGPT, Claude …) braucht, um eine Automation für
// berg:work Projects zu schreiben – Dateiformat, Auslöser, Ereignisdaten, jede Operation mit ihren Parametern (aus dem
// Register, also immer aktuell), Regeln und ein Beispiel. Bewusst Englisch: Modelle schreiben Code darin am
// zuverlässigsten; die Wunschbeschreibung darf in jeder Sprache folgen.

import { AUTOMATION_EVENTS, MANUAL_TARGETS } from "../../domain/automations";
import type { Schema } from "../api/schema";
import { OPS, opPermission } from "../api/ops";
import { builtins } from "./builtins";
import { automationOps } from "./engine";
import { t } from "../../i18n";

function typeOf(schema: Schema): string {
  if (schema.type === "array") return `${typeOf(schema.items)}[]`;
  if (schema.type === "object") return "object";
  if (schema.type === "string" && schema.enum) return schema.enum.map((e) => JSON.stringify(e)).join(" | ");
  return schema.type === "integer" ? "number" : schema.type;
}

function signature(name: string): string {
  const op = OPS.find((o) => o.name === name)!;
  const req = new Set(op.input.required ?? []);
  const params = Object.entries(op.input.properties).map(([k, v]) => `    ${k}${req.has(k) ? "" : "?"}: ${typeOf(v)};${v.description ? ` // ${v.description}` : ""}`);
  const kind = op.scope === "write" ? (op.destructive ? "writes, deletes" : "writes") : "reads";
  return `bw.${op.name}(${params.length ? `{\n${params.join("\n")}\n  }` : "{}"}) – ${kind}, permission "${opPermission(op)}". ${op.description}`;
}

export function aiGuide(): string {
  const config = builtins().find((b) => b.key === "config-file")!;
  const example = config.code();
  return `You write an automation for "berg:work Projects", a Microsoft 365 project app (projects with files, mails, tasks, calendar, contacts). Reply with ONE JavaScript file (ES module, no imports) and its README (Markdown, see "README") – always write both.

## File format
\`\`\`js
export const manifest = {
  id: "company.short-id",                          // stable package id; saving the same id again updates it
  name: "Short name",
  description: "What it does, one sentence",
  version: "1.0.0",
  publisher: "Who wrote it",
  trigger: { event: "project.created" },          // or { schedule: "0 7 * * 1-5" } (cron, local time) or { manual: "project" }
                                                   // { manual: "file", extensions: [".pdf"] }: right-click entry only on these file types
  triggers: [{ schedule: "0 7 * * 1-5" }],         // optional: other triggers the user may switch to in the app
  settings: { key: { type: "text" | "number" | "boolean" | "folder" | "path" | "choice" | "project" | "person", label: "Shown in the form", default: "…" },
              project: { type: "context", context: "project", required: false } },   // filled by where it is assigned, see "Project or not"
  permissions: ["files.read:company", "files.write:project/outgoing"],  // see "Permissions"
};
export default async function (event, bw, settings) { … }
\`\`\`
- Events: ${AUTOMATION_EVENTS.join(", ")}. Manual targets: ${MANUAL_TARGETS.join(", ")}.
- \`event\`: { type, at, project?, task?, mail?, file? } – project: { id, number, name, title, ownerId, memberIds, … }, task: { id, projectId, title, due, assigneeIds, done, … }, mail: { id, subject, from, to, body, attachments, … }, file: { id, name, path, projectId?, area? }.
- An automation can belong to a person, the company, a project template (runs in every project of that template) or one
  project; template/project automations always get \`event.project\` (schedules run once per project). Templates and
  projects may switch inherited automations off and change their settings – read everything from \`settings\`.
- Project or not: an automation does not need a project. \`event.project\` exists only if the trigger brings one (project,
  task, mail, file events; manual on a project/mail/file) or the automation sits in a template/project (schedules then run
  once per project). On company or personal level a schedule gets NO project – never throw because of that. Declare a
  context setting \`{ type: "context", context: "project" }\`: it is not editable in the app, the assignment fills it –
  \`settings.project\` is the project id of this run, or \`null\` on company/personal level: then walk the projects yourself
  (\`bw.projects_list({ scope: "company" })\`). Only if the code truly works on one project, set \`required: true\`: the app then
  offers it only in templates/projects and never runs it without one.
- A run that keeps failing with the same error is reported once and paused on that device after the third time, until
  the code, settings or trigger change.
- \`settings\`: the values the user entered (or the defaults). Put everything a user may want to change without code into settings
  (target subfolder, file name, recipient …). "folder"/"path": path with a folder picker, relative to \`base\` ("project" default,
  "company", "personal"; {Incoming}/{Outgoing} = the project's folder with that role). "choice": needs \`options\` (strings or
  { value, label }). "project"/"person": an id chosen from a list.
- The user can change the trigger in the app: any schedule; for file events a folder ("folder") and file pattern ("pattern",
  e.g. "*.pdf;*.dwg"); another kind only if listed in \`triggers\` (then handle every event shape you list).
- Paths are relative to the project folder (projectId) or to the company/personal storage (area). Use "/" as separator.
- Every bw function returns a Promise (use await) and throws an Error with a readable message on failure.
- Changes appear in the app with undo; the run log shows every call. Use bw.log(...) for your own notes. Return a short value if useful.
- The code runs sandboxed: no fetch, no file system, no timers, no imports, no top-level await. Only bw (network only via bw.http).
- Declare \`permissions\` with exactly what you need (same names as berg:work app packages).

## README
Every automation has a short README in Markdown. It is stored next to the code, not in it: the user pastes it into the
field "${t("automations.readme")}" of the editor; through the API it is \`readme\` of automation_save/automation_update. It is not
part of the approval, so it may be improved later without approving again – but it must describe what the code really does.
Keep it short and factual, in the language of the request, with these parts:
- one or two sentences: what it does;
- "When it runs": the trigger in words;
- "Settings": every setting with its label and what it changes (placeholders included);
- "What it does not do": limits a user might expect otherwise (existing files, other projects, sending …);
- "Undo": how to take a run back ("Undo run" in the log, or by hand).

## Permissions
Form: \`<area>.<kind>[:<where>,<where>…]\`. Every bw function below names the permission it needs. "*" and "files.*" are wildcards.
Where (files): \`project\`, \`company\`, \`personal\`, optionally with a path or a folder role: \`project/outgoing\`, \`project/incoming\`, \`company/Templates\`.
Example: "files.read:company/Templates" + "files.write:project/outgoing" may copy a template into the project's outgoing folder and nothing else.
Network: \`net:<host>\` for every host bw.http talks to, e.g. "net:api.example.com" (https), "net:*.example.com", "net:http://server.local:8080". "*" does not include network.

## Helpers
- bw.xml.get(text, path) → string | null, bw.xml.getAll(text, path) → string[], bw.xml.set(text, path, value, { all?: boolean, missing?: "error" | "ignore" }) → new text.
  Changes only the addressed spot, the rest of the file stays byte-identical. Path = simple XPath: /Root/Child, //Name, //Entry[@key='X'], //Entry[2], …/@attr.
- bw.http(url, { method?, headers?: {name: value}, body?: string | object }) → { status, ok, headers, text, json() }.
  Only hosts listed as net:<host> in permissions; one request, no cookies, redirects come back as 3xx (follow them yourself),
  30 s and 5 MB limit; an object body is sent as JSON. In a dry run only GET/HEAD are sent.
- bw.log(...values), console.log(...values)
- bw.notify(text, { level?: "error", folder?: { projectId?, area?, path } }) → one plain-text message shown when the run ends (the last call wins), with "Open folder" if that folder exists. No dialogs, no HTML.

## Functions (bw.<name>)
${automationOps().map(signature).join("\n\n")}

## Example
\`\`\`js
${example.trim()}
\`\`\`

README of this example:
\`\`\`markdown
${config.readme().trim()}
\`\`\`

## What the automation should do
`;
}
