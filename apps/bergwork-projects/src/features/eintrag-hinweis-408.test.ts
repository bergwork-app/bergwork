// @vitest-environment happy-dom
// #408: Lehnt Microsoft 365 eine Änderung ab (`graph.conflict`, graph/queue.ts `mark`), steht das Warnzeichen am Eintrag
// auch bei Kontakt, Notiz und Datei – nicht nur bei Aufgabe, Termin und Mail. Ohne Marke kein Zeichen.

import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FileNode, NotePage } from "../domain/types";
import { seed } from "../domain/seed";
import { applyExternal, getState, startDemo } from "../store/store";
import { FileList, type ListHandlers } from "./files/FileList";
import { PageView } from "./notes/PageView";
import ContactsView from "./contacts/ContactsView";
import { EintragHinweis } from "../ui/Hinweis";
import { behoben, melde } from "../platform/hinweise";

const ABGELEHNT = { at: "2026-12-23T10:00:00.000Z", text: "Microsoft 365 hat die Änderung abgelehnt" };
const marken = () => [...document.querySelectorAll(".hw-mark")];

afterEach(cleanup);

describe("Warnzeichen am Eintrag (#408)", () => {
  it("Datei: Zeichen nur an der abgelehnten", () => {
    const s = seed();
    const at = "2026-12-01T10:00:00.000Z";
    const datei = (id: string, conflict?: typeof ABGELEHNT): FileNode => ({ id, rootId: s.fileRoots[0]!.id, parentId: null, name: `${id}.pdf`, kind: "file", createdAt: at, modifiedAt: at, modifiedBy: s.me, graph: { id: `g-${id}`, ...(conflict ? { conflict } : {}) } });
    const h = new Proxy({}, { get: () => () => false }) as ListHandlers;
    render(
      createElement(FileList, {
        s,
        items: [datei("ok"), datei("abgelehnt", ABGELEHNT)],
        mode: "details",
        compact: false,
        columns: [{ key: "name", label: "Name", width: "1fr" }],
        selected: new Set<string>(),
        cursor: null,
        renaming: null,
        cut: new Set<string>(),
        sort: { key: "name", dir: 1 },
        onSort: () => undefined,
        touch: false,
        h,
      }),
    );
    expect(marken()).toHaveLength(1);
    expect(marken()[0]!.closest("[data-id], .fx-item")?.textContent).toContain("abgelehnt.pdf");
    expect(marken()[0]!.getAttribute("aria-label")).toContain("abgelehnt");
  });

  it("Notiz: Zeichen im Kopf der Seite", () => {
    const s = seed();
    const seite = (conflict?: typeof ABGELEHNT) => ({ id: "p-1", sectionId: "sec", title: "Baubesprechung", blocks: [], createdAt: "", updatedAt: "", updatedBy: "", order: 0, graph: { id: "g-p-1", ...(conflict ? { conflict } : {}) } }) as unknown as NotePage;
    const { rerender } = render(createElement(PageView, { s, page: seite(), onEdit: () => undefined, paused: true }));
    expect(marken()).toHaveLength(0);
    rerender(createElement(PageView, { s, page: seite(ABGELEHNT), onEdit: () => undefined, paused: true }));
    expect(marken()).toHaveLength(1);
    expect(marken()[0]!.closest("h1")?.textContent).toContain("Baubesprechung");
  });

  it("Kontakt: Zeichen in der Zeile des abgelehnten", async () => {
    await startDemo();
    const c = getState().contacts.find((x) => !x.ownerId) ?? getState().contacts[0]!;
    render(createElement(ContactsView, { scope: "personal", projectId: null, item: null }));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(marken()).toHaveLength(0);
    await act(async () => applyExternal((d) => void (d.contacts.find((x) => x.id === c.id)!.graph = { id: `g-${c.id}`, conflict: ABGELEHNT })));
    expect(marken()).toHaveLength(1);
    expect(marken()[0]!.closest(".ct-row")?.textContent).toContain(c.name);
  });

  it("Hinweis zum Eintrag (ohne Marke am Eintrag): Zeichen erscheint und geht mit dem Hinweis", async () => {
    render(createElement("div", null, createElement(EintragHinweis, { id: "f-a" }), createElement(EintragHinweis, { id: "f-b" })));
    expect(marken()).toHaveLength(0);
    await act(async () => void melde({ key: "test:408", bereich: "dateien", was: "Datei nicht gespeichert", refs: ["f-b"] }));
    expect(marken()).toHaveLength(1);
    expect(marken()[0]!.getAttribute("aria-label")).toContain("Datei nicht gespeichert");
    await act(async () => void behoben("test:408"));
    expect(marken()).toHaveLength(0);
  });
});
