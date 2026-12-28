// DOCX-Vorlagen füllen: Platzhalter über Läufe und Absätze hinweg, Escapes, Umbrüche, Kopf-/Fußzeilen, .dotx.
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { buildDocx, docxText, docxTokens, fillDocx, fillXml } from "./docx-fill";

const V: Record<string, string> = { "projekt.name": "Neubau Sonnenhain", "project.number": "26-014", "rollen.client.anschrift": "Sonnenhalde 7\n88212 Talheim", "x": "a < b & c" }; // i18n-ignore
const value = (p: string) => V[p] ?? null;

describe("DOCX füllen", () => {
  it("ersetzt Platzhalter, die Word über mehrere Läufe verteilt hat", () => {
    const doc = buildDocx([{ runs: ["Projekt ", "f{projekt.", "na", "me}", " (f{project.number})"] }, "ohne"]); // i18n-ignore
    expect(docxTokens(doc)).toEqual(["projekt.name", "project.number"]);
    const r = fillDocx(doc, value);
    expect(docxText(r.bytes)).toBe("Projekt Neubau Sonnenhain (26-014)\nohne"); // i18n-ignore
    expect(r.missing).toEqual([]);
  });

  it("über Absatzgrenzen, Escape, Sonderzeichen, Zeilenumbruch, fehlende Werte", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>A f{pro</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">jekt.name} \\f{bleibt} f{x} f{rollen.client.anschrift} f{fehlt}</w:t></w:r></w:p></w:body></w:document>`;
    const seen = { tokens: new Set<string>(), missing: new Set<string>() };
    const out = fillXml(xml, value, seen);
    expect(out).toContain("A Neubau Sonnenhain"); // i18n-ignore
    expect(out).toContain("f{bleibt}");
    expect(out).not.toContain("\\f{bleibt}");
    expect(out).toContain("a &lt; b &amp; c");
    expect(out).toContain("Sonnenhalde 7</w:t><w:br/><w:t xml:space=\"preserve\">88212 Talheim"); // i18n-ignore
    expect(out).toContain("f{fehlt}");
    expect([...seen.missing]).toEqual(["fehlt"]); // i18n-ignore
    // Ergebnis bleibt wohlgeformt: jedes <w:t …> hat sein </w:t>
    expect((out.match(/<w:t[ >]/g) ?? []).length).toBe((out.match(/<\/w:t>/g) ?? []).length);
  });

  it("Kopf- und Fußzeilen, Dokumentvorlage (.dotx) wird zum Dokument", () => {
    const base = unzipSync(buildDocx(["f{projekt.name}"]));
    base["word/header1.xml"] = strToU8(`<w:hdr><w:p><w:r><w:t>f{project.number}</w:t></w:r></w:p></w:hdr>`);
    base["[Content_Types].xml"] = strToU8(strFromU8(base["[Content_Types].xml"]!).replace("document.main+xml", "template.main+xml"));
    const r = fillDocx(zipSync(base), value);
    const files = unzipSync(r.bytes);
    expect(strFromU8(files["word/header1.xml"]!)).toContain("26-014");
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain("document.main+xml");
    expect(strFromU8(files["[Content_Types].xml"]!)).not.toContain("template.main+xml");
  });
});
