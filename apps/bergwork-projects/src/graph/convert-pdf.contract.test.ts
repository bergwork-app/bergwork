// Vertragstest „Neu aus Vorlage“ als PDF: Datei kurz im eigenen OneDrive ablegen, mit `?format=pdf` umwandeln, löschen.
import { describe, expect, it } from "vitest";
import { buildDocx } from "../domain/docx-fill";
import { docxToPdf } from "./convert-pdf";
import { harness } from "./testing";

describe("DOCX → PDF über OneDrive", () => {
  it("lädt hoch, wandelt um und räumt auf", async () => {
    const h = await harness();
    h.mock.clearRequests();
    const pdf = await docxToPdf(h.sync.transport, buildDocx(["Hallo"]));
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const reqs = h.mock.requests.map((r) => `${r.method} ${r.path}`);
    expect(reqs[0]).toMatch(/^PUT \/me\/drive\/root:\/\.bergwork\/tmp\/.+\.docx:\/content$/);
    expect(reqs, reqs.join("\n")).toEqual(expect.arrayContaining([expect.stringMatching(/^GET \/me\/drive\/items\/[^/]+\/content/)]));
    expect(reqs.at(-1)).toMatch(/^DELETE \/me\/drive\/items\//);
  });
});
