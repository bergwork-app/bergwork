#!/usr/bin/env node
// Fragt Microsofts Berechtigungsdienst (graph-devx-api.microsoft.com, auch von Dev Proxy 4 genutzt) für jede
// Operation aus src/graph/mock/openapi-subset.ts nach den geringsten delegierten Berechtigungen – für Arbeits-
// und persönliche Konten – und vergleicht mit GRAPH_SCOPES (src-tauri/src/auth/scopes). Ergebnis als Markdown.
// Aufruf: node mock-graph/minimal-permissions.mjs [ausgabe.md]

import fs from "node:fs";
import path from "node:path";

const app = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const src = fs.readFileSync(path.join(app, "src/graph/mock/openapi-subset.ts"), "utf8");
const subset = JSON.parse(src.slice(src.indexOf("= ") + 2, src.indexOf(";\n\nexport interface")));
const SERVICE = "https://graph-devx-api.microsoft.com/permissions";

const ops = [];
for (const [template, methods] of Object.entries(subset.paths))
  for (const [method, op] of Object.entries(methods)) if (op) ops.push({ method: method.toUpperCase(), requestUrl: template.replace(/\{[^}]+\}/g, "{id}").replace(/\(\)$/, "") });
// Pfad-Adressierung (…/root:/pfad:/content) als Basisoperationen
ops.push({ method: "GET", requestUrl: "/drives/{id}/items/{id}/content" }, { method: "PUT", requestUrl: "/drives/{id}/items/{id}/content" }, { method: "GET", requestUrl: "/me/drive/special/{id}" });

async function ask(op, scopeType) {
  const res = await fetch(`${SERVICE}?scopeType=${scopeType}`, { method: "POST", headers: { "content-type": "application/json", "accept-language": "en-US" }, body: JSON.stringify([op]) });
  if (!res.ok) return { error: `${res.status}` };
  const text = await res.text();
  try {
    const body = JSON.parse(text);
    return { least: body.results.filter((r) => r.isLeastPrivilege).map((r) => `${r.value}${r.isAdmin ? "*" : ""}`) };
  } catch {
    return { error: text.slice(0, 60) };
  }
}

const rows = [];
const union = { DelegatedWork: new Set(), DelegatedPersonal: new Set() };
for (const op of ops) {
  const work = await ask(op, "DelegatedWork");
  const personal = await ask(op, "DelegatedPersonal");
  for (const s of work.least ?? []) union.DelegatedWork.add(s);
  for (const s of personal.least ?? []) union.DelegatedPersonal.add(s);
  rows.push(`| ${op.method} | \`${op.requestUrl}\` | ${work.least?.join(", ") || work.error || "–"} | ${personal.least?.join(", ") || personal.error || "nicht für persönliche Konten"} |`);
}
const out = [
  `# Geringste Berechtigungen je Operation (Microsoft-Berechtigungsdienst, ${new Date().toISOString().slice(0, 10)})`,
  "",
  "`*` = Admin-Zustimmung nötig. Quelle: graph-devx-api.microsoft.com/permissions (wie Dev Proxy 4).",
  "",
  "| Methode | Pfad | Arbeitskonto | Persönliches Konto |",
  "|---|---|---|---|",
  ...rows,
  "",
  `**Vereinigung Arbeitskonto:** ${[...union.DelegatedWork].sort().join(", ")}`,
  "",
  `**Vereinigung persönliches Konto:** ${[...union.DelegatedPersonal].sort().join(", ")}`,
  "",
].join("\n");
const file = process.argv[2];
if (file) fs.writeFileSync(file, out);
console.log(out);
