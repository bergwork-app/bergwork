// Sicherheitsprüfung 0.1.20: Laufwerke unter „Dieser PC“ (ganze Platte, USB-Stick) erreichen Automationen und die
// Schnittstelle nicht – weder per ID noch über die Suche. Vorher galten sie als „persönlich“ und waren per ID
// umbenennbar, verschiebbar und löschbar.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { FileNode, State } from "../../domain/types";
import { produce } from "../../store/patches";
import type { OpContext } from "./ops";
import { handleRest } from "./rest";

function setup() {
  let s: State = seed();
  s.signedIn = true;
  s.fileRoots.push({ id: "root:drive:E", kind: "personal", ownerId: s.me, label: "AUSSENDIENST (E:)", location: "E:\\", drive: { volume: "E", kind: "removable", name: "AUSSENDIENST", letter: "E" } });
  const node = (id: string, name: string): FileNode => ({ id, rootId: "root:drive:E", parentId: null, kind: "file", name, size: 3, createdAt: "2026-11-23T10:00:00Z", modifiedAt: "2026-11-23T10:00:00Z" }) as FileNode;
  s.files.push(node("stick-1", "Vertrag Stick.pdf"), node("stick-2", "Vertrag Stick 2.pdf"));
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => s,
    mutate: (_label, fn) => {
      s = produce(s, fn).next;
    },
    confirm: async () => true,
    now: () => new Date("2026-11-23T10:00:00"),
  };
  return { ctx, state: () => s };
}

async function call(ctx: OpContext, method: string, url: string, body?: unknown) {
  const [p, q = ""] = url.split("?");
  const r = await handleRest(ctx, { method, path: `/api/v1${p}`, query: q, headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
  return { status: r.status, data: r.body ? JSON.parse(r.body) : null };
}

describe("Dieser PC und die Schnittstelle", () => {
  it("Dateien auf einem Laufwerk lassen sich per ID weder umbenennen, verschieben, verdoppeln noch löschen", async () => {
    const { ctx, state } = setup();
    for (const [url, body] of [
      ["/files/trash", { ids: ["stick-1"] }],
      ["/files/purge", { ids: ["stick-1"] }],
      ["/files/move", { ids: ["stick-1"], toArea: "personal", to: "Ablage" }],
      ["/files/duplicate", { ids: ["stick-1"] }],
      ["/files/rename", { id: "stick-1", name: "weg.pdf" }],
    ] as const) {
      expect((await call(ctx, "POST", url, body)).status, url).toBe(404);
    }
    const n = state().files.find((f) => f.id === "stick-1")!;
    expect(n.name).toBe("Vertrag Stick.pdf");
    expect(n.trashedAt).toBeFalsy();
    expect(n.rootId).toBe("root:drive:E");
  });

  it("die Suche zeigt keine Laufwerke, Ablagen weiter", async () => {
    const { ctx } = setup();
    const r = await call(ctx, "GET", `/files/search?query=${encodeURIComponent("Vertrag Stick")}`);
    expect(r.status).toBe(200);
    expect(r.data.items.map((x: { name: string }) => x.name)).not.toContain("Vertrag Stick.pdf");
    await call(ctx, "POST", "/files/content", { area: "personal", path: "Vertrag Stick Ablage.txt", text: "x" });
    const again = await call(ctx, "GET", `/files/search?query=${encodeURIComponent("Vertrag Stick")}`);
    expect(again.data.items.map((x: { name: string }) => x.name)).toEqual(["Vertrag Stick Ablage.txt"]);
  });
});
