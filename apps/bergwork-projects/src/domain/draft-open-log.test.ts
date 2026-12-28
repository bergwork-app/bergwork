// #266: Protokollzeile beim Öffnen eines Entwurfs – zeigt, wenn Bilder oder Formatierung verloren gehen (der alte Weg
// der klassischen Ansicht baute den Editor aus dem Text neu), ohne Namen oder Inhalte.
import { describe, expect, it } from "vitest";
import { toRich } from "./mail-compose";
import type { DraftInput } from "./mail-actions";
import { draftOpenLine } from "./draft-open-log";

const STORED = {
  body: "Hallo Herr Roth,\nanbei der Lageplan.\n",
  html: '<p>Hallo Herr Roth,</p><p><b>anbei</b> der <a href="https://beispiel.example/">Lageplan</a>.</p><p><img src="cid:logo@266" width="100" height="50" style="width: 100px; height: 50px;"></p>',
};
const input: DraftInput = { id: "d-1", mailboxId: "mb-1", to: [], cc: [], bcc: [], subject: "Lageplan", body: STORED.body, attachments: [] };

describe("Protokoll: Entwurf geöffnet (#266)", () => {
  it("mit gespeichertem HTML: alles da, Stufe info", () => {
    const editor = toRich({ ...input, html: STORED.html }, "").html!;
    const line = draftOpenLine(STORED, editor);
    expect(line.level).toBe("info");
    expect(line.text).toMatch(/^Entwurf geöffnet: html [\d.]+ kB → Editor [\d.]+ kB, Bilder 1→1, Formatierung erhalten ja$/);
  });

  it("alter Weg (Editor aus dem Text neu gebaut): Warnung mit Bilder 1→0 und Formatierung nein", () => {
    const editor = toRich(input, "").html!;
    const line = draftOpenLine(STORED, editor);
    expect(line.level).toBe("warn");
    expect(line.text).toContain("Entwurf geöffnet mit Verlust");
    expect(line.text).toContain("Bilder 1→0");
    expect(line.text).toContain("Formatierung erhalten nein");
  });

  it("leerer Editor bei vorhandenem HTML warnt; Text-Entwurf (Vorlage) nur info", () => {
    expect(draftOpenLine({ body: "x", html: "<p>Hallo</p>" }, "").level).toBe("warn");
    expect(draftOpenLine({ body: "Hallo f{name}" }, "Hallo f{name}")).toEqual({ level: "info", text: "Entwurf geöffnet: Text 0 kB → Editor 0 kB" });
  });

  it("keine Namen oder Inhalte in der Zeile", () => {
    const text = draftOpenLine(STORED, toRich(input, "").html!).text;
    for (const word of ["Roth", "Lageplan", "beispiel", "logo", "anbei"]) expect(text).not.toContain(word);
  });
});
