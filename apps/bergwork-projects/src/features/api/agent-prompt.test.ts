// @vitest-environment happy-dom
// Rückfrage „Codex möchte berg:work Projects nutzen“ (Rückmeldung 21.12.): sie ersetzt keine offene Rückfrage des
// Nutzers und wird von keiner verdrängt, bekommt immer eine Antwort, und kein Knopf hat den Fokus (Enter/Leertaste).
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeConfirm, confirmAction, getUI } from "../../store/ui";
import { ApiPrompts } from "./ApiPrompts";
import { AGENT_TIMEOUT, askAgent, askConfirm, closePairing, showPairing } from "./prompts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(async () => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(h(ApiPrompts)));
});
afterEach(async () => {
  await act(async () => (closeConfirm(), root.unmount()));
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const dialog = () => document.querySelector<HTMLElement>(".api-prompt");
const press = (i: 0 | 1) => act(async () => dialog()!.querySelectorAll<HTMLButtonElement>("footer button")[i]!.click());
const ask = async (title: string) => {
  let answer: boolean | undefined;
  await act(async () => void askAgent(title, ["config.toml"]).then((x) => (answer = x)));
  return () => answer;
};

describe("Rückfrage eines Agenten", () => {
  it("kein Knopf hat den Fokus; der Fokus ist trotzdem im Dialog", async () => {
    await ask("Codex");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.closest("button, a, input, label")).toBeNull();
    await press(0);
  });

  it("offene Rückfrage des Nutzers bleibt; die des Agenten erscheint danach und wird beantwortet", async () => {
    const mine = vi.fn();
    await act(async () => confirmAction("Projekt löschen", "Löschen", mine));
    const answer = await ask("Codex");
    expect(dialog()).toBeNull();
    expect(getUI().dialog).toMatchObject({ type: "confirm", title: "Projekt löschen" });
    await act(async () => closeConfirm());
    expect(dialog()).not.toBeNull();
    await press(1);
    expect(answer()).toBe(true);
    expect(mine).not.toHaveBeenCalled();
  });

  it("Rückfrage des Nutzers kommt dazwischen: die des Agenten geht nicht verloren", async () => {
    const answer = await ask("Codex");
    await act(async () => confirmAction("Projekt löschen", "Löschen", () => undefined));
    expect(dialog()).toBeNull();
    await act(async () => closeConfirm());
    await press(0);
    expect(answer()).toBe(false);
  });

  it("zwei Agenten nacheinander, dieselbe Frage zweimal nur einmal", async () => {
    const a = await ask("Codex");
    const again = await ask("Codex");
    const b = await ask("Claude Code");
    await press(1);
    expect([a(), again(), b()]).toEqual([true, true, undefined]);
    await press(0);
    expect(b()).toBe(false);
    expect(dialog()).toBeNull();
  });

  it("keine Antwort: nach zehn Minuten abgelehnt, die Warteschlange ist frei", async () => {
    vi.useFakeTimers();
    const answer = await ask("Codex");
    await act(async () => vi.advanceTimersByTimeAsync(AGENT_TIMEOUT + 1));
    expect(answer()).toBe(false);
    expect(dialog()).toBeNull();
  });
});

// #388: Auch diese Fenster kommen ungefragt, während jemand tippt. Der Fokus lag auf dem ersten Knopf im Dialog: ein
// Leerzeichen setzte „nur noch beim Löschen fragen“ bzw. stellte den Zugang um.
describe("Rückfragen der Schnittstelle: blindes Tippen ändert nichts (#388)", () => {
  const client = { id: "c1", name: "Claude Code", scopes: ["read", "write"], confirm: "all" } as never;
  const onText = () => {
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.closest("button, a, input, label")).toBeNull();
  };

  it.each([false, true])("Änderung bestätigen (löschend: %s): Fokus auf dem Text, auch bei der nächsten Frage", async (destructive) => {
    const answers: boolean[] = [];
    await act(async () => {
      for (const detail of ["eins", "zwei"]) void askConfirm({ client, title: "Aufgabe", detail, destructive }).then((x) => answers.push(x));
    });
    onText();
    expect(document.activeElement!.textContent).toBe("eins");
    await press(0);
    onText();
    expect(document.activeElement!.textContent).toBe("zwei");
    expect(dialog()!.querySelector("[role=checkbox]")!.getAttribute("aria-checked")).toBe("false");
    await press(0);
    expect(answers).toEqual([false, false]);
  });

  it("Zugang anfragen (pair): Fokus nicht auf der Auswahl „Lesen / Lesen und ändern“", async () => {
    await act(async () => showPairing({ id: 7, name: "Rechnungsprogramm", scopes: ["read", "write"] } as never));
    onText();
    expect(dialog()!.querySelector("[role=radio]")).not.toBeNull();
    await act(async () => closePairing(7));
  });
});
