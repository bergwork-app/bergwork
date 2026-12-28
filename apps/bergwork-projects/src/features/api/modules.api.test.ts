// API/MCP passen sich den Modulen an (Verallgemeinerung Paket 7): Werkzeuge nicht genutzter Programme fehlen in der
// MCP-Liste, REST/MCP-Aufrufe liefern 404.

import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { setModule } from "../../domain/modules";
import { OPS, opAvailable, type OpContext } from "./ops";
import { handleRest } from "./rest";
import { handleMcp } from "./mcp";

function ctxWith(fn: (s: State) => void): OpContext {
  const s = seed();
  s.signedIn = true;
  fn(s);
  return { client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" }, state: () => s, mutate: () => undefined, confirm: async () => true, now: () => new Date("2026-11-11T10:00:00") };
}

const toolNames = async (ctx: OpContext) => {
  const r = await handleMcp(ctx, { method: "POST", path: "/mcp", query: "", headers: { "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }, "0.1.0");
  return (JSON.parse(r.body).result.tools as { name: string }[]).map((t) => t.name);
};

describe("Module in API/MCP", () => {
  it("Aufgaben und Stempeluhr aus: keine Werkzeuge dafür, Aufrufe 404; alles andere bleibt", async () => {
    const on = ctxWith(() => undefined);
    expect(await toolNames(on)).toEqual(expect.arrayContaining(["tasks_list", "time_segments", "mail_task_create"]));
    const off = ctxWith((s) => {
      setModule(s, "tasks", false);
      setModule(s, "time", false);
    });
    const names = await toolNames(off);
    expect(names).not.toContain("tasks_list");
    expect(names).not.toContain("mail_task_create");
    expect(names).not.toContain("work_times");
    expect(names).toContain("projects_list");
    expect(names).toHaveLength(OPS.filter((o) => opAvailable(off.state(), o)).length);
    const r = await handleRest(off, { method: "GET", path: "/api/v1/tasks", query: "", headers: {}, body: "" });
    expect(r.status).toBe(404);
  });
});
