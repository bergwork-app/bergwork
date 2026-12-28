// #312 Nachtrag: Ein fehlgeschlagenes Lesen sperrt die Seite nicht für eine Minute – erneutes Öffnen liest wieder.
import { describe, expect, it } from "vitest";
import { refreshOpenPage } from "./note-refresh";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";

function transport(answers: GraphResponse<string>[]) {
  const asked: string[] = [];
  const t: GraphTransport = {
    request: async <T,>(req: GraphRequest) => {
      asked.push(req.path);
      return answers.shift() as unknown as GraphResponse<T>;
    },
  };
  return { t, asked };
}
const page = { id: "p1", graph: { id: "g1" } };
const html = "<html><head><title>T</title></head><body><p>Inhalt</p></body></html>";
const noop = () => undefined;

describe("geöffnete Seite lesen", () => {
  it("429: „failed“, und gleich danach wird wieder gelesen", async () => {
    const { t, asked } = transport([
      { status: 429, headers: { "retry-after": "3" }, body: "" },
      { status: 200, headers: { "content-type": "text/html" }, body: html },
    ]);
    const now = Date.now();
    expect(await refreshOpenPage(t, page, now, noop)).toBe("failed");
    expect(await refreshOpenPage(t, page, now + 1000, noop)).toBe("same");
    expect(asked).toHaveLength(2);
  });

  it("nach erfolgreichem Lesen höchstens einmal je Minute", async () => {
    const { t, asked } = transport([{ status: 200, headers: { "content-type": "text/html" }, body: html }]);
    const now = Date.now();
    expect(await refreshOpenPage(t, page, now, noop)).toBe("same");
    expect(await refreshOpenPage(t, page, now + 1000, noop)).toBe("same");
    expect(asked).toHaveLength(1);
  });

  it("ohne Abgleich (App-Start, kein Transport): „pending“, nicht „failed“", async () => {
    expect(await refreshOpenPage(null, page)).toBe("pending");
    expect(await refreshOpenPage(undefined, page)).toBe("pending");
  });

  it("gleichzeitiges Öffnen fragt einmal", async () => {
    const { t, asked } = transport([{ status: 200, headers: { "content-type": "text/html" }, body: html }]);
    const now = Date.now();
    const [a, b] = await Promise.all([refreshOpenPage(t, page, now, noop), refreshOpenPage(t, page, now, noop)]);
    expect([a, b]).toEqual(["same", "same"]);
    expect(asked).toHaveLength(1);
  });
});
