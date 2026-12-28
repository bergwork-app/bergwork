// Vertrag des Fehlerberichts (report.ts): nichts Privates, Link auf das Issue-Formular des Repos aus repo.json,
// Adresse unter der Längengrenze. Läuft mit `npm test -w @bergwork/ui` (node --test, ohne Browser).
import assert from "node:assert/strict";
import { test } from "node:test";
import repo from "./repo.json" with { type: "json" };
import { bugReport, redactSettings, redactText, shortName } from "./report.ts";

const SECRETS = ["max.muster@firma.de", "bwp_9f8e7d6c5b4a39281706", "Bauantrag_Mueller", "/home/usr", "C:\\Users\\Florian", "Florian", "Huber", "ghp_abcdefgh12345678", "Kunde"];
const LOG = [
  "2026-12-21 info [open] opened /home/usr/Kunden/Huber/Bauantrag_Mueller.pdf (12 pages)",
  "2026-12-21 warn [save] C:\\Users\\Florian\\Documents\\Kunde Huber\\Plan.pdf: access denied (os error 5)",
  "2026-12-21 error [mail] could not reach max.muster@firma.de, token bwp_9f8e7d6c5b4a39281706",
  "2026-12-21 error [export] „Bauantrag_Mueller.pdf“ failed: HTTP 500",
  "Authorization: Bearer ghp_abcdefgh12345678",
];

test("redaction removes mails, tokens, paths and names but keeps the technical part", () => {
  const out = LOG.map(redactText).join("\n");
  for (const secret of SECRETS) assert.ok(!out.includes(secret), `${secret} in ${out}`);
  for (const kept of ["(12 pages)", "(os error 5)", "HTTP 500", "[mail]", "[token]", "[path …/Bau…(17).pdf]", "[path …/Pla…(4).pdf]"]) assert.ok(out.includes(kept), `${kept} missing in ${out}`);
  assert.equal(shortName("a.pdf"), "a.pdf");
});

test("settings drop secret keys and redact strings", () => {
  const out = JSON.stringify(redactSettings({ theme: "dark", apiToken: "x", lastFolder: "/home/usr/Kunden", nested: { password: "p", zoom: 1.5 } }));
  assert.equal(out, JSON.stringify({ theme: "dark", lastFolder: "[path …/Kun…(6)]", nested: { zoom: 1.5 } }));
});

test("the report has the issue text and a prefilled link to the form of the configured repository", () => {
  const r = bugReport({ product: "PDF", version: "0.4.1", commit: "48cdae4bd", platform: "Linux", surface: "desktop", summary: "Export of /home/usr/x/Geheim.pdf hangs", logs: LOG, settings: { theme: "dark" } });
  assert.ok(r.issueUrl.startsWith(`${repo.host}/${repo.repository}/issues/new?`));
  const q = new URL(r.issueUrl).searchParams;
  assert.equal(q.get("template"), "bug.yml");
  assert.equal(q.get("product"), "berg:work PDF");
  assert.equal(q.get("version"), "0.4.1 (48cdae4bd)");
  assert.match(q.get("environment")!, /Platform: Linux, desktop/);
  assert.match(r.title, /^\[PDF\] Export of \[path …\/Geh…\(6\)\.pdf\] hangs$/);
  for (const secret of [...SECRETS, "Geheim"]) assert.ok(!(r.body + r.issueUrl + r.title).includes(secret), secret);
  assert.match(r.body, /### What happened[\s\S]*### Steps to reproduce[\s\S]*### Environment and diagnostics/);
  assert.equal(r.truncated, false);
});

test("a long log is shortened in the link, never in the text", () => {
  const logs = Array.from({ length: 500 }, (_, i) => `line ${i} ${"export failed ".repeat(12)}`);
  const r = bugReport({ product: "Image", version: "0.0.1", logs });
  assert.ok(r.issueUrl.length <= 7800, String(r.issueUrl.length));
  assert.equal(r.truncated, true);
  assert.match(r.body, /line 499/);
});

test("a large state overview leaves the link first, the log stays", () => {
  const extra = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`count${i}`, i]));
  const r = bugReport({ product: "Projects", version: "0.1.92", logs: ["10:00 error sync failed code=503"], extra });
  const env = new URL(r.issueUrl).searchParams.get("environment")!;
  assert.ok(r.issueUrl.length <= 7800);
  assert.match(env, /sync failed/);
  assert.doesNotMatch(env, /count399/);
  assert.match(r.body, /count399/);
  assert.equal(r.truncated, true);
});

test("log times are marked as UTC with the local offset (#374)", () => {
  const logs = ["2026-12-21 08:20:05Z error [sync] failed code=503"];
  const r = bugReport({ product: "Projects", version: "0.1.94", logs, utcOffsetMin: 60 });
  assert.match(r.body, /Log \(last 1 lines, redacted; times in UTC, local time = UTC\+1\):/);
  assert.match(new URL(r.issueUrl).searchParams.get("environment")!, /local time = UTC\+1/);
  assert.match(bugReport({ product: "Projects", logs, utcOffsetMin: 330 }).body, /local time = UTC\+5:30\)/);
  assert.match(bugReport({ product: "Projects", logs, utcOffsetMin: -180 }).body, /local time = UTC-3\)/);
  assert.match(bugReport({ product: "Projects", logs }).body, /Log \(last 1 lines, redacted\):/);
});

test("JSON in a summary keeps its keys and values; only file names are shortened; the title ends at a word", () => {
  const r = bugReport({ product: "Image", summary: 'image_info { "file": "Kunde-Huber.heic", "mode": "fast" } fails with not-image although the file is a valid HEIF picture from the phone' });
  assert.match(r.body, /"file": "Kun…\(11\)\.heic", "mode": "fast"/);
  assert.doesNotMatch(r.body + r.issueUrl, /Huber/);
  assert.match(r.title, /^\[Image\] image_info \{ "file": .* not-image…$/);
  assert.ok(r.title.length <= 90);
});
