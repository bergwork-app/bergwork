// @vitest-environment happy-dom
import { createElement } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import { createFile } from "../../domain/files";
import { adoptLeaderState, applyExternal, getState } from "../../store/store";
import { ContentView } from "./Preview";

afterEach(cleanup);
it.each(["Schließen", "Speichern", "Strg+S"])("behält beim %s beide Fassungen", (aktion) => {
  const s = seed();
  const file = createFile(s, { rootId: s.fileRoots[0]!.id, parentId: null, name: "Wald.txt", content: { type: "text", text: "Anfang" } });
  file.graph = { id: "wald", etag: "eins" };
  adoptLeaderState(s);
  const aktuell = () => getState().files.find((f) => f.id === file.id)!;
  const view = () => createElement(ContentView, { node: aktuell() });
  const ui = render(view());
  const el = ui.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(el, { target: { value: "Mein Text" } });
  applyExternal((d) => {
    const f = d.files.find((x) => x.id === file.id)!;
    f.graph!.etag = "zwei";
    f.content = { type: "text", text: "Kollege" };
  });
  if (aktion !== "Schließen") {
    ui.rerender(view());
    expect(el.value).toBe("Mein Text");
    if (aktion === "Speichern") fireEvent.click(ui.getByRole("button"));
    else fireEvent.keyDown(el, { key: "s", ctrlKey: true });
  }
  ui.unmount();
  expect(aktuell().content).toEqual({ type: "text", text: "Kollege" });
  expect(aktuell().graph?.conflict).toBeTruthy();
  expect(aktuell().versions?.map((v) => v.content)).toEqual([{ type: "text", text: "Mein Text" }]);
});

it("speichert ohne Fremdänderung genau einmal", () => {
  const s = seed();
  const file = createFile(s, { rootId: s.fileRoots[0]!.id, parentId: null, name: "Wald.txt", content: { type: "text", text: "Anfang" } });
  file.graph = { id: "wald", etag: "eins" };
  adoptLeaderState(s);
  const ui = render(createElement(ContentView, { node: file }));
  fireEvent.change(ui.getByRole("textbox"), { target: { value: "Mein Text" } });
  fireEvent.click(ui.getByRole("button"));
  ui.unmount();
  const saved = getState().files.find((f) => f.id === file.id)!;
  expect(saved.content).toEqual({ type: "text", text: "Mein Text" });
  expect(saved.versions?.map((v) => v.content)).toEqual([{ type: "text", text: "Anfang" }]);
  expect(saved.graph?.conflict).toBeUndefined();
});
