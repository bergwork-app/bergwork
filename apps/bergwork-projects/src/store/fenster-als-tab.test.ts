// „Zurück ins Hauptfenster“ eines Projektfensters (store/fenster-start.ts `backToMain`): das Hauptfenster hört
// `bw-fenster:hauptfenster` (store/fenster-leiter.ts), schickt die Adresse als Fenster-Ereignis „bw-fenster-als-tab“ an
// store/nav.ts, und store/tabs.ts legt den Ort wieder als Tab an – mit Reiter und Auswahl, nie doppelt.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (e: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: Handler) => {
    handlers.set(name, fn);
    return () => handlers.delete(name);
  },
  emit: async () => undefined,
  emitTo: async () => undefined,
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({ ...(await importOriginal<object>()), invoke: async (cmd: string) => (cmd === "fenster_liste" ? [] : undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: async () => () => undefined }) }));

const storage = new Map<string, string>();
const fakeStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) };

/** Tabs-Modul des laufenden Falls */
let offen: typeof import("./tabs") | undefined;

async function load() {
  vi.resetModules();
  handlers.clear();
  vi.stubGlobal("localStorage", fakeStorage);
  const loc = { hash: "#/personal/mail", pathname: "/" };
  vi.stubGlobal("location", loc);
  vi.stubGlobal("history", { state: null, pushState: () => undefined, replaceState: () => undefined, back: () => undefined });
  // Hauptfenster: Fenster-Ereignisse wie im Browser
  const win = new EventTarget();
  vi.stubGlobal("window", Object.assign(win, { location: loc, localStorage: fakeStorage }));
  const nav = await import("./nav");
  const tabs = await import("./tabs");
  offen = tabs;
  const leiter = await import("./fenster-leiter");
  await leiter.listenForWindows();
  const back = handlers.get("bw-fenster:hauptfenster");
  expect(back, "fenster-leiter hört auf bw-fenster:hauptfenster").toBeDefined();
  // nav lädt store/tabs nachgeladen: warten, bis der Tab steht
  const send = async (payload: { hash: string; tab?: boolean }) => {
    back!({ payload });
    await vi.dynamicImportSettled();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { nav, tabs, send, loc };
}

beforeEach(() => storage.clear());
afterEach(() => {
  // Tabs speichern 200 ms verzögert: sonst schreibt dieser Fall unter Last in den schon geleerten Speicher des nächsten
  offen?.flushTabs();
  vi.unstubAllGlobals();
});

describe("Projektfenster zurück ins Hauptfenster", () => {
  it("wird wieder Tab mit Reiter und Auswahl des Fensters; zweimal zurück gibt keinen zweiten Tab", async () => {
    const { nav, tabs, send, loc } = await load();
    const hash = nav.projectWindowHash("p-a", "files", "f-1");
    await send({ hash, tab: true });
    expect(tabs.getTabs().tabs).toHaveLength(1);
    const [t] = tabs.getTabs().tabs;
    expect(t!.nav).toMatchObject({ scope: "personal", projectId: "p-a", tab: "files", item: "f-1" });
    expect(tabs.getTabs().active).toBe(t!.id);
    // die Hauptansicht links bleibt, wo sie war
    expect(loc.hash).toBe("#/personal/mail");

    // dasselbe Projekt nochmals zurück (zweites Fenster, anderer Reiter): derselbe Tab vorn, mit dem neuen Reiter
    await send({ hash: nav.projectWindowHash("p-a", "mail", null), tab: true });
    expect(tabs.getTabs().tabs).toHaveLength(1);
    expect(tabs.getTabs().active).toBe(t!.id);
    expect(tabs.paneOf(t!.id).get().tab).toBe("mail");
  });

  it("„Im Hauptfenster zeigen“ ohne Tab navigiert links und legt keinen Tab an", async () => {
    const { nav, tabs, send, loc } = await load();
    const hash = nav.projectWindowHash("p-b", "tasks", null);
    await send({ hash });
    expect(tabs.getTabs().tabs).toHaveLength(0);
    expect(loc.hash).toBe(hash);
  });
});
