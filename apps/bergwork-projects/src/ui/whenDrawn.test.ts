// @vitest-environment happy-dom
// Zeile ansprechen, sobald sie gezeichnet ist (scroll-springen.spec.ts:121 im vollen Lauf auf 9c7703f81): sofort, wenn sie
// da ist; sonst nach dem Zeichnen; nie gekommen → eine Protokollzeile ohne Namen; ein neuer Aufruf beendet den vorigen.
import { afterEach, describe, expect, it, vi } from "vitest";
import { onAppLog } from "../platform/applog";
import { focusIfStill, listFocusFollow, whenDrawn } from "./whenDrawn";

const LOG = { area: "mail", what: "Konversation nach Pos1/Ende" };
const list = () => {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
};
const addRow = (root: HTMLElement, id: string) => {
  const r = document.createElement("div");
  r.dataset.conv = id;
  r.tabIndex = -1;
  root.append(r);
  return r;
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("whenDrawn", () => {
  it("Zeile schon da: sofort, nicht erst im nächsten Bild", () => {
    const root = list();
    const r = addRow(root, "c-1");
    const fn = vi.fn();
    whenDrawn(root, '[data-conv="c-1"]', fn, LOG);
    expect(fn).toHaveBeenCalledWith(r);
  });

  it("Zeile kommt später: sobald die Liste sie zeichnet, keine Protokollzeile", async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    const root = list();
    const fn = vi.fn();
    whenDrawn(root, '[data-conv="c-9"]', fn, LOG);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fn).not.toHaveBeenCalled();
    const r = addRow(root, "c-9");
    await vi.waitFor(() => expect(fn).toHaveBeenCalledWith(r));
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines.filter((l) => l.includes("Fokus:"))).toEqual([]);
    off();
  });

  it("Zeile kommt nie: nach der Obergrenze eine Warnung ohne Namen oder Kennung, danach nichts mehr", async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    const root = list();
    const fn = vi.fn();
    whenDrawn(root, '[data-conv="conv-geheim"]', fn, LOG, 3000);
    await vi.advanceTimersByTimeAsync(3100);
    expect(lines.filter((l) => l.includes("Fokus:"))).toEqual([expect.stringMatching(/^warn \[mail\] Fokus: Konversation nach Pos1\/Ende nach \d+ ms nicht gezeichnet, Auswahl ohne Fokus$/)]);
    expect(lines.join("\n")).not.toContain("conv-geheim");
    addRow(root, "conv-geheim");
    await Promise.resolve();
    expect(fn).not.toHaveBeenCalled();
    off();
  });

  it("neuer Aufruf für dieselbe Liste beendet das Warten des vorigen (Pos1 gleich nach Ende)", async () => {
    const root = list();
    const first = vi.fn();
    const second = vi.fn();
    whenDrawn(root, '[data-conv="c-last"]', first, LOG);
    whenDrawn(root, '[data-conv="c-first"]', second, LOG);
    addRow(root, "c-last");
    const r = addRow(root, "c-first");
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith(r));
    expect(first).not.toHaveBeenCalled();
  });

  it("focusIfStill stiehlt keinen Fokus, der inzwischen woanders steht", () => {
    const root = list();
    const r = addRow(root, "c-1");
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    focusIfStill(root, r);
    expect(document.activeElement).toBe(field);
    field.blur();
    focusIfStill(root, r);
    expect(document.activeElement).toBe(r);
  });
});

describe("listFocusFollow (Fokus auf body gefallen)", () => {
  it("Fokus in der Liste: mitnehmen, kein Zurückholen", () => {
    const root = list();
    addRow(root, "c-1").focus();
    expect(listFocusFollow(root)).toEqual({ follow: true, back: false });
  });

  it("Fokus auf body, nichts markiert: zurück in die Liste", () => {
    const root = list();
    addRow(root, "c-1");
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    expect(listFocusFollow(root)).toEqual({ follow: true, back: true });
  });

  it("Fokus im Leser bzw. in einem Feld: bleibt dort", () => {
    const root = list();
    addRow(root, "c-1");
    const reader = document.createElement("button");
    document.body.append(reader);
    reader.focus();
    expect(listFocusFollow(root)).toEqual({ follow: false, back: false });
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    expect(listFocusFollow(root)).toEqual({ follow: false, back: false });
  });

  it("Text im Leser markiert (Fokus auf body): löst nichts aus", () => {
    const root = list();
    addRow(root, "c-1");
    const text = document.createElement("p");
    text.textContent = "Text im Leser";
    document.body.append(text);
    (document.activeElement as HTMLElement | null)?.blur();
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    expect(listFocusFollow(root)).toEqual({ follow: false, back: false });
    document.getSelection()!.removeAllRanges();
  });
});

