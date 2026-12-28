// Alltagsaufgaben eines KI-Agenten (Claude Code, Codex) über MCP – so, wie ein Agent ohne Vorwissen sie lösen würde:
// nur mit `instructions`, `tools/list` und den Beschreibungen. Jede Aufgabe ist ein Fall; bricht einer, fehlt einem
// Agenten etwas (Liste: docs/AGENTS-USAGE.md, Bericht in interne Notiz agent-readiness).

import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { type ApiClient, type OpContext } from "./ops";
import { handleMcp } from "./mcp";

function setup(client: Partial<ApiClient> = {}) {
  let s: State = seed();
  s.signedIn = true;
  const ctx: OpContext = {
    client: { id: "c1", name: "Claude Code", scopes: ["read", "write"], confirm: "none", ...client },
    state: () => s,
    mutate: (_label, fn) => {
      s = produce(s, fn);
    },
    confirm: async () => true,
    now: () => new Date("2026-11-11T10:00:00"),
  };
  return { ctx, state: () => s };
}

let rpcId = 0;
async function rpc(ctx: OpContext, method: string, params: Record<string, unknown> = {}) {
  const reply = await handleMcp(ctx, { method: "POST", path: "/mcp", query: "", headers: { "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }, "0.1.0");
  return JSON.parse(reply.body).result;
}
/** tools/call wie ein Agent: Ergebnis als Objekt, Fehler als Text */
async function call(ctx: OpContext, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc(ctx, "tools/call", { name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return r.structuredContent ?? JSON.parse(r.content[0].text);
}

describe("Agent-Aufgaben über MCP", () => {
  it("die Anleitung des Servers stimmt mit den Werkzeugen überein", async () => {
    const { ctx } = setup();
    const init = await rpc(ctx, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } });
    const tools: { name: string }[] = (await rpc(ctx, "tools/list")).tools;
    const names = new Set(tools.map((t) => t.name));
    // Jedes in der Anleitung genannte Werkzeug gibt es
    for (const named of init.instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) expect(names, named).toContain(named);
    // Mail senden gibt es (mail_send) – die Anleitung darf nicht das Gegenteil behaupten
    expect(names).toContain("mail_send");
    expect(init.instructions).not.toMatch(/nie gesendet|never sent/i);
  });

  it("Rückmeldung: Gibt es neue Todos im Projekt XY? Wenn nein, erstell einen Kalendereintrag", async () => {
    const { ctx, state } = setup();
    const since = "2026-11-04";
    const fresh = await call(ctx, "tasks_list", { projectId: "Sonnenhain", createdSince: since });
    expect(fresh.tasks.every((t: { createdAt: string }) => t.createdAt >= since)).toBe(true);
    // Keine neuen → Termin im eigenen Kalender, dem Projekt zugeordnet
    const none = await call(ctx, "tasks_list", { projectId: "26-014", createdSince: "2099-01-01" });
    expect(none.total).toBe(0);
    const event = await call(ctx, "event_create", { title: "Sonnenhain: Stand prüfen", start: "2026-11-12T09:00", end: "2026-11-12T09:30", projectId: "26-014" });
    expect(event.projectId).toBe("p-sonnenhain");
    expect(state().events.some((e) => e.id === event.id)).toBe(true);
  });

  it("offene Aufgaben je Projekt (eine Abfrage)", async () => {
    const { ctx } = setup();
    const { projects } = await call(ctx, "projects_list", {});
    const sonnenhain = projects.find((p: { number: string }) => p.number === "26-014");
    expect(sonnenhain.open.tasks).toBeGreaterThan(0);
  });

  it("meine fälligen Aufgaben dieser Woche", async () => {
    const { ctx } = setup();
    const mine = await call(ctx, "tasks_list", { assignee: "me", dueBefore: "2026-11-15" });
    expect(mine.tasks.every((t: { due?: string }) => t.due && t.due <= "2026-11-15")).toBe(true);
  });

  it("Mail zu einem Projekt finden und ablegen (zuordnen)", async () => {
    const { ctx } = setup();
    const inbox = await call(ctx, "mails_list", {});
    expect(inbox.conversations.length).toBeGreaterThan(0);
    const mail = inbox.conversations[0];
    const assigned = await call(ctx, "mail_assign", { mailId: mail.latestMailId, projectId: "26-014" });
    expect(assigned.projectId).toBe("p-sonnenhain");
    const inProject = await call(ctx, "mails_list", { projectId: "26-014" });
    expect(inProject.conversations.some((c: { conversationId: string }) => c.conversationId === mail.conversationId)).toBe(true);
  });

  it("Aufgabe aus einer Mail", async () => {
    const { ctx } = setup();
    const { conversations } = await call(ctx, "mails_list", {});
    const task = await call(ctx, "mail_task_create", { mailId: conversations[0].latestMailId, projectId: "26-014" });
    expect(task.projectId).toBe("p-sonnenhain");
  });

  it("Datei in die Projektablage legen (Text und Binärdaten)", async () => {
    const { ctx } = setup();
    const text = await call(ctx, "file_write", { projectId: "26-014", path: "Notizen/agent.txt", text: "Hallo" });
    expect(text.path).toMatch(/agent\.txt$/);
    const bin = await call(ctx, "file_write", { projectId: "26-014", path: "Pläne/punkt.png", base64: "iVBORw0KGgo=" });
    expect(bin.size).toBe(8);
  });

  it("Zeiten eines Monats für die Abrechnung", async () => {
    const { ctx } = setup();
    const r = await rpc(ctx, "tools/call", { name: "time_export", arguments: { from: "2026-11-01", to: "2026-11-30", format: "csv" } });
    expect(r.isError).toBeUndefined();
  });

  it("überall suchen und Details holen", async () => {
    const { ctx } = setup();
    const hits = await call(ctx, "search", { query: "Sonnenhain" });
    expect(hits.hits.length).toBeGreaterThan(0);
  });

  it("mehrdeutige Projektnamen nennen Vorschläge statt zu raten", async () => {
    const { ctx } = setup();
    const r = await rpc(ctx, "tools/call", { name: "tasks_list", arguments: { projectId: "26-0" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/26-014 Neubau Sonnenhain/);
  });

  it("Fehlerbericht für ein Issue: nichts Privates, nichts gesendet (Rückmeldung 21.12.: erfundene Namen und Pfade)", async () => {
    const { ctx, state } = setup();
    // Zustand mit erfundenen Namen, Adressen und Pfaden an allen Stellen, die die Übersicht zählt
    const SECRET = ["Geheimhuber", "Zwetschgenweg", "anna.geheim@example.org", "/home/geheim", "C:\\Users\\Geheim", "Ordner Tannhäuser", "Mandant-4711"];
    const s = state();
    Object.assign(s, {
      projects: [...s.projects, { ...s.projects[0]!, id: "p-geheim", name: "Kunde Geheimhuber Zwetschgenweg", number: "99-001" }],
      fileRoots: [...s.fileRoots, { ...s.fileRoots[0]!, id: "r-geheim", name: "Ordner Tannhäuser", location: "/home/geheim/Ordner Tannhäuser" }],
      mailboxes: [...s.mailboxes, { ...s.mailboxes[0]!, id: "mb-geheim", address: "anna.geheim@example.org", name: "Anna Geheim" }],
      folderCandidates: [{ name: "Ordner Tannhäuser", path: "C:\\Users\\Geheim\\Ordner Tannhäuser" }],
      graph: { ...(s.graph ?? {}), account: { tenantId: "Mandant-4711" }, error: "Zugriff verweigert: C:\\Users\\Geheim\\Ordner Tannhäuser (anna.geheim@example.org)" },
    });
    const report = await call(ctx, "bug_report", { summary: "Termin erscheint nicht" });
    expect(report.issueUrl).toMatch(/^https:\/\/github\.com\/.+\/issues\/new\?template=bug\.yml/);
    expect(report.body).toContain("Termin erscheint nicht");
    expect(report.body).toMatch(/berg:work Projects/);
    expect(report.sent).toBe(false);
    const all = decodeURIComponent(JSON.stringify(report).replace(/\+/g, " "));
    for (const secret of SECRET) expect(all, secret).not.toContain(secret);
    expect(all).not.toMatch(/bwp_|@kerbler-vermessung\.de|Sonnenhain/);
  });

  it("Fehlerbericht: Protokollzeiten als UTC gekennzeichnet, mit Versatz zur Ortszeit (#374)", async () => {
    const { ctx } = setup();
    const now = new Date("2026-12-21T08:20:05Z");
    ctx.now = () => now;
    ctx.reportParts = async () => ({ version: "0.1.94", os: "windows", arch: "x86_64", summary: "{}", logs: ["2026-12-21 08:20:05Z error [sync] fehlgeschlagen"] });
    const report = await call(ctx, "bug_report", { summary: "Uhrzeit verschoben" });
    const offset = -now.getTimezoneOffset();
    const label = `UTC${offset < 0 ? "-" : "+"}${Math.floor(Math.abs(offset) / 60)}${Math.abs(offset) % 60 ? `:${String(Math.abs(offset) % 60).padStart(2, "0")}` : ""}`;
    expect(report.body).toContain(`times in UTC, local time = ${label}):`);
    expect(report.body).toContain("2026-12-21 08:20:05Z error [sync]");
  });
});
