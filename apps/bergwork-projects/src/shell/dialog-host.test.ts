// @vitest-environment happy-dom
// #389: Dialog-Host – Protokoll, wenn ein Fenster ausbleibt; Fehler beim Laden in einem Fenster statt über der ganzen App;
// das Fenster unter einer Rückfrage bleibt eingehängt.
import { createElement as h } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DIALOGS, type DialogProps } from "../features/registry";
import { onAppLog } from "../platform/applog";
import { closeDialog, confirmAction, openDialog } from "../store/ui";
import { nachladen } from "../ui/nachladen";
import { t } from "../i18n";
import { DIALOG_FRIST_MS, DialogHost } from "./Overlays";

type Modul = { default: (p: DialogProps<never>) => ReturnType<typeof h> };
const modul: Modul = { default: () => h("div", { role: "dialog", "aria-label": "Probe" }, h("input")) };
let zeilen: string[];
let ab: () => void;
const vor = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  zeilen = [];
  ab = onAppLog((level, text) => void (text.startsWith("[dialog]") && zeilen.push(`${level} ${text}`)));
});
afterEach(() => {
  act(() => closeDialog());
  cleanup();
  ab();
  delete DIALOGS.probe;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const probe = (lade: () => Promise<Modul>) => (DIALOGS.probe = nachladen<DialogProps<never>>("dialog:probe", lade, { beiFehler: "werfen" }));

describe("Dialog-Host (#389)", () => {
  it("bleibt ein Fenster aus, steht Art und Dauer im Protokoll – ohne Namen aus der Anfrage", async () => {
    let fertig!: (m: Modul) => void;
    probe(() => new Promise((r) => (fertig = r)));
    render(h(DialogHost));
    act(() => openDialog({ type: "probe", name: "Neubau Geheim" }));
    await vor(DIALOG_FRIST_MS - 100);
    expect(zeilen).toEqual([]);
    await vor(200);
    expect(zeilen).toEqual(["warn [dialog] probe: nach 3000 ms nicht erschienen, Datei geladen: nein"]);
    await vor(1000);
    await act(async () => fertig(modul));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(zeilen).toHaveLength(2);
    expect(zeilen[1]).toMatch(/^warn \[dialog\] probe: erst nach 4\d\d\d ms erschienen$/);
  });

  it("erscheint es rechtzeitig, bleibt das Protokoll leer", async () => {
    probe(async () => modul);
    render(h(DialogHost));
    await act(async () => openDialog({ type: "probe" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await vor(DIALOG_FRIST_MS * 2);
    expect(zeilen).toEqual([]);
  });

  it("Datei fehlt: Fenster mit „Neu laden“, der Rest steht", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    probe(async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    render(h("div", null, h("b", null, "Rest"), h(DialogHost)));
    await act(async () => openDialog({ type: "probe" }));
    expect(screen.getByText("Rest")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).toContain(t("fault.inlineTitle"));
    expect(screen.getByText(t("fault.reload"))).toBeTruthy();
    expect(screen.queryByText(t("fault.retry")), "ein neuer Versuch hilft hier nicht").toBeNull();
  });

  it("Fenster stürzt beim Zeichnen ab: ebenso ein Fenster, mit „Erneut versuchen“", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let heil = false;
    probe(async () => ({
      default: (p) => {
        if (!heil) throw new Error("Zeichnen");
        return modul.default(p);
      },
    }));
    render(h("div", null, h("b", null, "Rest"), h(DialogHost)));
    await act(async () => openDialog({ type: "probe" }));
    expect(screen.getByText("Rest")).toBeTruthy();
    heil = true;
    await act(async () => void fireEvent.click(screen.getByText(t("fault.retry"))));
    expect(screen.getByRole("dialog", { name: "Probe" })).toBeTruthy();
  });

  it("Rückfrage darüber: das Fenster bleibt eingehängt, Eingaben bleiben", async () => {
    probe(async () => modul);
    render(h(DialogHost));
    await act(async () => openDialog({ type: "probe" }));
    const feld = document.querySelector("input")!;
    feld.value = "getippt";
    act(() => confirmAction("Verwerfen?", "Ja", () => undefined));
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    expect(document.querySelector("input")).toBe(feld);
    expect(feld.value).toBe("getippt");
  });
});
