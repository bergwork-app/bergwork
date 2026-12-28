// @vitest-environment happy-dom
// #312 Nachtrag (Wache 04.12.2026 13:43): geöffnete Seite ohne Inhalt
// 1. App-Start, Abgleich noch nicht bereit (kein Transport): Skelett bleibt, gelesen wird, sobald er bereit ist – kein
//    „Nicht geladen“.
// 2. Nach der OneNote-Pause liest die Seite einmal von selbst neu; kommt wieder 429, bleibt es bei diesem einen Versuch
//    (danach gilt der Schutzschalter, „wartet auf OneNote“ bzw. „Nicht geladen“).

import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotePage } from "../../domain/types";
import type { GraphResponse, GraphTransport } from "../../graph/types";
import { seed } from "../../domain/seed";

const boot = vi.hoisted(() => ({ transport: undefined as GraphTransport | undefined }));
vi.mock("../../graph/boot", () => ({ graphSync: () => (boot.transport ? { transport: boot.transport } : null) }));

import { PageView } from "./PageView";

const s = seed();
const flush = async (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const html = "<html><head><title>T</title></head><body></body></html>";
let n = 0;
function emptyPage(): NotePage {
  n += 1;
  return { id: `p${n}`, sectionId: "sec", title: "Seite", blocks: [], createdAt: "", updatedAt: "", updatedBy: "", order: 0, graph: { id: `g${n}` } } as NotePage;
}
function transport(answers: GraphResponse<string>[]) {
  const asked: string[] = [];
  boot.transport = {
    request: async <T,>(req: { path: string }) => {
      asked.push(req.path);
      return (answers.shift() ?? { status: 200, headers: { "content-type": "text/html" }, body: html }) as unknown as GraphResponse<T>;
    },
  } as GraphTransport;
  return asked;
}
const view = (page: NotePage, paused = false) => createElement(PageView, { s, page, onEdit: () => undefined, paused });
const has = (sel: string) => !!document.querySelector(sel);

afterEach(() => {
  cleanup();
  boot.transport = undefined;
});

describe("geöffnete Seite ohne Inhalt", () => {
  it("Abgleich noch nicht bereit: Skelett, kein „Nicht geladen“; gelesen, sobald er bereit ist", async () => {
    boot.transport = undefined;
    render(view(emptyPage()));
    await flush(50);
    expect(has(".nt-loading")).toBe(true);
    expect(has(".nt-unread")).toBe(false);
    expect(has(".nt-blank")).toBe(false);
    await flush(1600);
    expect(has(".nt-loading")).toBe(true);
    expect(has(".nt-unread")).toBe(false);
    const asked = transport([]);
    await flush(1600);
    expect(asked).toHaveLength(1);
    // leer gelesen: jetzt erst die leere Seite
    expect(has(".nt-loading")).toBe(false);
    expect(has(".nt-blank")).toBe(true);
    expect(has(".nt-unread")).toBe(false);
  });

  it("nach der OneNote-Pause einmal von selbst neu lesen, bei erneutem 429 kein weiterer Versuch", async () => {
    const t429 = { status: 429, headers: { "retry-after": "30" }, body: "" };
    const asked = transport([t429, t429]);
    const page = emptyPage();
    const { rerender } = render(view(page));
    await flush(50);
    expect(asked).toHaveLength(1);
    rerender(view(page, true));
    await flush(50);
    expect(document.querySelector(".nt-unread.is-waiting")?.textContent).toBe("wartet auf OneNote");
    // Pause vorbei: einmal von selbst neu gelesen (kein Klick)
    rerender(view(page, false));
    await flush(50);
    expect(asked).toHaveLength(2);
    // wieder 429: Schutzschalter pausiert erneut, danach kein weiterer eigener Versuch
    rerender(view(page, true));
    await flush(50);
    rerender(view(page, false));
    await flush(50);
    expect(asked).toHaveLength(2);
    expect(document.querySelector(".nt-unread.is-failed")?.textContent).toContain("Nicht geladen");
    expect(has(".nt-blank")).toBe(false);
  });
});
