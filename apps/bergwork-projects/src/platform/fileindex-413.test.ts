// #413: `nodesFor` liefert die IDs an der Stelle ihres Eintrags. Lässt sich einer nicht anlegen, steht dort `undefined` –
// rückten die übrigen auf, bekäme ein Umschalt-Bereich (IndexList) für die angeklickte Zeile die ID der nächsten.
import { describe, expect, it, vi } from "vitest";

vi.mock("./filesync", () => ({
  ensureListed: () => undefined,
  hasLocalFiles: () => true,
  // „b.pdf“ lässt sich nicht anlegen
  materialize: async (_rootId: string, items: { rel: string }[]) => new Map(items.filter((it) => it.rel !== "Ordner/b.pdf").map((it) => [it.rel, `f-${it.rel.split("/").pop()}`])),
}));

const { nodesFor } = await import("./fileindex");

const eintrag = (name: string) => ({ rootId: "r-1", rel: `Ordner/${name}`, name, kind: "file" as const, size: 1, mtimeMs: 0 });

describe("nodesFor (#413)", () => {
  it("IDs an der Stelle ihres Eintrags, fehlende als Lücke", async () => {
    expect(await nodesFor([eintrag("a.pdf"), eintrag("b.pdf"), eintrag("c.pdf")])).toEqual(["f-a.pdf", undefined, "f-c.pdf"]);
  });
});
