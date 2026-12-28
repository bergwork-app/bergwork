// Ladeanzeige als App-Regel (Rückmeldung 24.11.2026: zumindest ein kleines Ladezeichen zeigen):
// ein Baustein, unsichtbar unter 300 ms, ohne Text außer „Wird geladen …“ für Screenreader und Tooltip.

import { beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Loading, LOADING_DELAY_MS } from "./Loading";
import { sanitizeMailHtml } from "../domain/mail-html";

/** Node-Dateizugriff ohne @types/node (wie coverage.test.ts) */
let css = "";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ "node:" + "fs")) as unknown as { readFileSync(path: URL, encoding: "utf8"): string };
  css = fs.readFileSync(new URL("./ui.css", import.meta.url), "utf8");
});

describe("Ladeanzeige (ui/Loading.tsx)", () => {
  it("Kreisel: Status für Screenreader, kein sichtbarer Text", () => {
    const html = renderToStaticMarkup(createElement(Loading));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Wird geladen …"');
    expect(html).toContain('data-tip="Wird geladen …"');
    expect(html).toContain("app-btn-spin");
    expect(html.replace(/<[^>]+>/g, "")).toBe("");
  });

  it("Platzhalter-Zeilen: so viele wie verlangt, verschieden lang", () => {
    const html = renderToStaticMarkup(createElement(Loading, { kind: "lines", lines: 4 }));
    const widths = [...html.matchAll(/app-loading-line" style="width:(\d+)%/g)].map((m) => m[1]);
    expect(widths).toHaveLength(4);
    expect(new Set(widths).size).toBeGreaterThan(1);
  });

  it("erscheint erst nach 300 ms (CSS), darunter flackert nichts", () => {
    expect(LOADING_DELAY_MS).toBe(300);
    const rule = /\.app-loading \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/opacity:\s*0;/);
    expect(rule).toMatch(/animation:\s*app-loading-in\s+\S+\s+\S+\s+300ms\s+forwards/);
  });
});

describe("Mail: eingebettete Bilder kommen ins stehende Dokument", () => {
  it("noch nicht geladene cid-Bilder behalten ihren Platz (data-cid), geladene stehen direkt drin", () => {
    const html = '<p>Hallo</p><img src="cid:logo@x" width="96"><img src="cid:Avatar@X">';
    const early = sanitizeMailHtml(html, { inline: new Map([["avatar@x", "data:image/png;base64,AAAA"]]) });
    expect(early.html).toContain('<img data-cid="logo@x" width="96">');
    expect(early.html).toContain('src="data:image/png;base64,AAAA"');
    expect(early.missing).toEqual(["logo@x"]);
  });
});
