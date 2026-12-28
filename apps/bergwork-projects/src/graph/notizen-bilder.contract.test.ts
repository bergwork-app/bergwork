// #290 (Rückmeldung 30.11.2026: Notizen sind unfertig, Bilder fehlen): Bilder einer OneNote-Seite
// liegen als Ressource hinter Graph und laden nur mit Anmeldung. Vertrag gegen den Mock: Abgleich liest die Seite mit
// Bild, Tabelle, Liste, Aufgabe und Anlage; das Bild lädt über den Graph-Zugang (Token), ohne Token nicht; eine
// duplizierte Seite (page.create) behält Bild, Anlage und Tabelle.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { loadNoteResource } from "./note-media";
import { mediaOf, oneNotePage, splitPageContent } from "./onenote-html";
import { refreshOpenPage } from "./note-refresh";
import { copyPage } from "../domain/clipboard";

// 1×1-PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PDF = btoa("%PDF-1.4 Testinhalt");

const HTML = `<html><head><title>Seite mit Bild</title></head><body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div style="position:absolute;left:48px;top:115px;width:624px">
<p>Telefonat mit Frau Beispiel</p>
<img alt="Luftbild" width="980" height="652" src="{{bild}}" />
<table style="border:1px solid;border-collapse:collapse"><tr><td style="border:1px solid">Punkt</td><td style="border:1px solid">Stand</td></tr><tr><td style="border:1px solid">A</td><td style="border:1px solid">offen</td></tr></table>
<ul><li>eins<ul><li>eins a</li></ul></li></ul>
<p data-tag="to-do">Rückruf</p>
<object data-attachment="Angebot.pdf" type="application/pdf" data="{{datei}}" />
</div></body></html>`;

async function setup() {
  const h = await harness();
  const made = h.mock.oneNotePage({ title: "Seite mit Bild", html: HTML, resources: [{ key: "bild", mime: "image/png", b64: PNG }, { key: "datei", mime: "application/pdf", b64: PDF }] });
  await h.pull();
  // Notizen geöffnet, dann die Seite (#307): Liste beim Öffnen der Notizen, Inhalt beim Öffnen der Seite
  await h.sync.readNotes!(null);
  const listed = h.store.getState().pages.find((p) => p.graph?.id === made.id)!;
  await refreshOpenPage(h.sync.transport, listed, Date.now(), h.store.applyExternal);
  const page = h.store.getState().pages.find((p) => p.graph?.id === made.id)!;
  return { h, made, page };
}

describe("Notizen: Bilder und Inhalte einer OneNote-Seite", () => {
  it("Seite mit Ressource-Bild: Bild als Pfad unter /me/onenote, lädt mit Token, ohne Token 401", async () => {
    const { h, page } = await setup();
    expect(page).toBeTruthy();
    const { images, files } = mediaOf(page.blocks);
    expect(images).toHaveLength(1);
    expect(images[0]!.img).toMatchObject({ w: 980, h: 652, mime: "image/png" });
    expect(images[0]!.img!.src).toMatch(/^\/me\/onenote\/resources\/[^/]+\/\$value$/);
    expect(files.map((f) => f.file!.name)).toEqual(["Angebot.pdf"]);
    // Tabelle, Liste (verschachtelt), Aufgabe
    const flat = page.blocks.flatMap((b) => (b.type === "box" ? (b.children ?? []) : [b]));
    expect(flat.map((b) => b.type)).toEqual(["p", "image", "table", "bullet", "bullet", "todo", "file"]);
    expect(flat[4]!.indent).toBe(1);

    const got = await loadNoteResource(h.sync.transport, images[0]!.img!.src, images[0]!.img!.mime);
    expect(got.mime).toBe("image/png");
    expect(btoa(String.fromCharCode(...new Uint8Array(await got.blob.arrayBuffer())))).toBe(PNG);
    const req = h.mock.requests.filter((r) => r.path.includes("/onenote/resources/")).at(-1)!;
    expect(req).toMatchObject({ method: "GET", status: 200 });
    // dieselbe Adresse ohne Anmeldung: abgewiesen (darum kein <img src> direkt im Fenster)
    const bare = await h.mock.fetch(`/v1.0${images[0]!.img!.src}`);
    expect(bare.status).toBe(401);
    expect(h.mock.violations).toEqual([]);
  });

  it("duplizierte Seite behält Bild, Anlage und Tabelle (page.create als multipart)", async () => {
    const { h, page } = await setup();
    let copy = "";
    await h.change((d) => void (copy = copyPage(d, page.id)!));
    const created = h.store.getState().pages.find((p) => p.id === copy)!;
    expect(created.graph?.id).toBeTruthy();
    const post = h.mock.requests.filter((r) => r.method === "POST" && /\/onenote\/sections\/[^/]+\/pages$/.test(r.path)).at(-1)!;
    expect(post.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    const html = h.mock.oneNoteHtml(created.graph!.id)!;
    expect(html).toMatch(/<img [^>]*src="[^"]+\/onenote\/resources\/[^"]+\/\$value"/);
    expect(html).toMatch(/<object data-attachment="Angebot.pdf" data="[^"]+\/onenote\/resources\/[^"]+\/\$value" type="application\/pdf"/);
    expect(html).toContain("<table");
    // die Kopie liest sich wie das Original, ihr Bild ist eine eigene Ressource mit demselben Inhalt
    const res = await h.sync.transport.request<string>({ method: "GET", path: `/me/onenote/pages/${created.graph!.id}/content?includeInkML=true`, responseType: "text" });
    const again = oneNotePage(splitPageContent(res.body, res.headers["content-type"]).html, "k", "/me/onenote");
    const img = mediaOf(again.blocks).images[0]!.img!;
    expect(img.src).not.toBe(mediaOf(page.blocks).images[0]!.img!.src);
    const bytes = await (await loadNoteResource(h.sync.transport, img.src)).blob.arrayBuffer();
    expect(btoa(String.fromCharCode(...new Uint8Array(bytes)))).toBe(PNG);
    expect(mediaOf(again.blocks).files.map((f) => f.file!.name)).toEqual(["Angebot.pdf"]);
    expect(h.mock.violations).toEqual([]);
  });
});
