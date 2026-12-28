// Vertrag „KI-Assistent verbinden“ auf Anfrage eines Agenten (`--mcp-install`, Rückmeldung 21.12.): Dialog → Erlauben →
// Eintrag; Ablehnen → nichts geändert; nicht installiert → 4; Trennen ohne Dialog mit Hinweis.
import { describe, expect, it } from "vitest";
import type { ConnectTarget } from "@bergwork/schliff/agents/ConnectDialog";
import { answer, CODE, type RequestDeps } from "./agent-requests";

const codex: ConnectTarget = { assistant: "codex", label: "Codex", file: "/home/a/.codex/config.toml", method: { kind: "toml" }, state: { kind: "off" }, entry: "", connectedHere: false };
const vscode: ConnectTarget = { assistant: "vscode", label: "VS Code", file: null, method: null, state: { kind: "missing" }, entry: "", connectedHere: false };

function deps(allow: boolean, apiOn = false) {
  const calls: string[] = [];
  let asked: { title: string; items: string[] } | null = null;
  let finished: { code: number; results: { code: number }[] } | null = null;
  const d: RequestDeps = {
    targets: async () => [codex, vscode],
    apiEnabled: async () => apiOn,
    connect: async (a) => void calls.push(`connect ${a}`),
    disconnect: async (a) => void calls.push(`disconnect ${a}`),
    confirm: async (title, items) => ((asked = { title, items }), allow),
    notice: (text) => void calls.push(`notice ${text}`),
    log: () => undefined,
    done: async (_id, code, results) => void (finished = { code, results }),
  };
  return { d, calls, asked: () => asked, finished: () => finished };
}

describe("Anfrage eines Agenten", () => {
  it("Erlauben: Dialog mit Titel und kurzen Zeilen (nur Dateiname), dann Eintrag", async () => {
    const x = deps(true);
    expect(await answer({ id: "1", action: "install", assistants: ["codex"] }, x.d)).toBe(CODE.ok);
    expect(x.asked()!.title).toMatch(/Codex/);
    expect(x.asked()!.items).toHaveLength(3);
    expect(x.asked()!.items.join(" ")).toMatch(/config\.toml/);
    expect(x.asked()!.items.join(" ")).not.toMatch(/\/home\//);
    expect(x.calls).toEqual(["connect codex"]);
    expect(x.finished()!.code).toBe(0);
  });

  it("Ablehnen: nichts geändert, Code 3", async () => {
    const x = deps(false, true);
    expect(await answer({ id: "2", action: "install", assistants: null }, x.d)).toBe(CODE.declined);
    expect(x.asked()!.items).toHaveLength(2); // Schnittstelle war schon an
    expect(x.calls).toEqual([]);
  });

  it("nicht installiert: Code 4, kein Dialog", async () => {
    const x = deps(true);
    expect(await answer({ id: "3", action: "install", assistants: ["vscode"] }, x.d)).toBe(CODE.missing);
    expect(x.asked()).toBeNull();
    expect(x.calls).toEqual([]);
  });

  it("Trennen: ohne Dialog, mit Hinweis", async () => {
    const x = deps(false);
    codex.state = { kind: "on", current: true };
    expect(await answer({ id: "4", action: "uninstall", assistants: ["codex"] }, x.d)).toBe(CODE.ok);
    codex.state = { kind: "off" };
    expect(x.asked()).toBeNull();
    expect(x.calls[0]).toBe("disconnect codex");
    expect(x.calls[1]).toMatch(/^notice .*Codex/);
  });

  it("Trennen, wo nichts verbunden ist: erledigt, ohne Aufruf", async () => {
    const x = deps(false);
    expect(await answer({ id: "5", action: "uninstall", assistants: ["codex"] }, x.d)).toBe(CODE.ok);
    expect(x.calls).toEqual([]);
  });
});
