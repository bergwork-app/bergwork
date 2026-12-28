// Schnittstelle „Neu aus Vorlage“: Vorlagen auflisten und gefülltes Dokument im Projektordner anlegen.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import type { OpContext } from "./ops";
import { handleRest } from "./rest";
import { getBlob } from "../../domain/blobs";
import { docxText } from "../../domain/docx-fill";

function setup() {
  let s: State = seed();
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => s,
    mutate: (_label, fn) => void (s = produce(s, fn)),
    confirm: async () => true,
    now: () => new Date("2026-11-12T10:00:00"),
  };
  return { ctx, state: () => s };
}
const rest = (ctx: OpContext, method: string, url: string, body?: unknown) => {
  const [p, q = ""] = url.split("?");
  return handleRest(ctx, { method, path: `/api/v1${p}`, query: q, headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
};

describe("Dokumentvorlagen über die Schnittstelle", () => {
  it("listet Vorlagen mit Dateinamen und legt das gefüllte Dokument an", async () => {
    const { ctx, state } = setup();
    const list = JSON.parse((await rest(ctx, "GET", "/documents/templates?projectId=26-014")).body);
    const ab = list.find((x: { name: string }) => x.name.startsWith("Auftrags")); // i18n-ignore
    expect(ab.fileName).toBe("Auftragsbestätigung 26-014.docx"); // i18n-ignore
    const r = await rest(ctx, "POST", "/documents/from-template", { templateId: ab.id, projectId: "26-014", path: "02_Ausgang" });
    expect(r.status).toBe(200);
    const out = JSON.parse(r.body);
    expect(out.path).toBe("02_Ausgang/Auftragsbestätigung 26-014.docx"); // i18n-ignore
    const node = state().files.find((f) => f.id === out.id)!;
    expect(node.content?.type).toBe("blob");
    const blob = await getBlob((node.content as { key: string }).key);
    const text = docxText(new Uint8Array(await blob!.arrayBuffer()));
    expect(text).toContain("Gemarkung Talheim, Flurstück 1287/4"); // i18n-ignore
    expect(text).toContain("Daniel Roth");
    expect(text).not.toContain("f{");
    expect(out.missing).toEqual([]);
    expect((await rest(ctx, "POST", "/documents/from-template", { templateId: "gibtsnicht", projectId: "26-014" })).status).toBe(404);
  });
});
