// @vitest-environment happy-dom
import { createElement } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InlineText } from "./primitives";

afterEach(cleanup);
it.each([{}, { multiline: true }, { renameOnly: true }, { autoFocus: true }])("behält den bearbeiteten Text bei einem Abgleich %j", (props) => {
  const onChange = vi.fn();
  const field = (value: string) => createElement(InlineText, { ...props, value, onChange, ariaLabel: "Titel" });
  const ui = render(field("Anfang"));
  const el = ui.getByRole("textbox") as HTMLInputElement;
  act(() => el.focus());
  ui.rerender(field("Zwischenstand"));
  expect(el.value).toBe("Zwischenstand");
  fireEvent.change(el, { target: { value: "Mein Titel" } });
  ui.rerender(field("Kollege"));
  expect(el.value).toBe("Mein Titel");
  act(() => el.blur());
  expect(onChange).toHaveBeenCalledWith("Mein Titel");
});

it.each(["Tab", "Esc", "zurück", "gleich"])("gibt nur konkurrierende Änderungen an den Konfliktweg (%s)", (aktion) => {
  const onChange = vi.fn();
  const onConflict = vi.fn();
  const field = (value: string) => createElement(InlineText, { value, onChange, onConflict, ariaLabel: "Titel", renderText: (x) => x });
  const ui = render(field("Anfang"));
  act(() => ui.getByRole("textbox").focus());
  const el = ui.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(el, { target: { value: "Mein Titel" } });
  ui.rerender(field(aktion === "gleich" ? "Mein Titel" : "Kollege"));
  if (aktion === "zurück") fireEvent.change(el, { target: { value: "Anfang" } });
  if (aktion === "Esc") fireEvent.keyDown(el, { key: "Escape" });
  else act(() => el.blur());
  expect(onChange).not.toHaveBeenCalled();
  if (aktion === "Tab") expect(onConflict).toHaveBeenCalledWith("Mein Titel");
  else expect(onConflict).not.toHaveBeenCalled();
});
