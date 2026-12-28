// @vitest-environment happy-dom
// #389: `useStateOhne` zeichnet nicht neu, wenn sich nur ausgenommene Bereiche ändern – sonst wie `useAppState`.
import { createElement as h } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { applyExternal, mutate, useStateOhne } from "./store";

afterEach(cleanup);
const OHNE = ["files", "timerMemory"] as const;
const bild = () => act(async () => void (await new Promise((r) => setTimeout(r, 120))));

it("ausgenommene Bereiche lösen kein Neuzeichnen aus, alle anderen schon (mit aktuellem Stand)", async () => {
  let n = 0;
  let dateien = -1;
  function Ansicht() {
    n += 1;
    dateien = useStateOhne(OHNE).files.length;
    return null;
  }
  render(h(Ansicht));
  await bild();
  const vorher = n;
  const anzahl = dateien;
  applyExternal((d) => void d.files.push({ ...d.files[0]!, id: "neu-389" }));
  applyExternal((d) => void (d.timerMemory = { projectId: d.projects[0]!.id }));
  await bild();
  expect(n).toBe(vorher);
  act(() => mutate("x", (d) => void (d.projects[0]!.name = "Umbenannt")));
  expect(n).toBeGreaterThan(vorher);
  expect(dateien, "beim nächsten Zeichnen aktuell").toBe(anzahl + 1);
});
