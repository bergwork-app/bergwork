import { afterEach, expect, it, vi } from "vitest";
import { getVorschau, vormerken } from "../store/projektvorschau";
import { itemKey, placeKey } from "../domain/release-project";
import { existingChild } from "../domain/folder-projects";
import { memoryKv, mockAuth } from "./auth";
import { ALL_WORK } from "./capabilities";
import { createMockGraph } from "./mock/server";
import { testStore } from "./testing";
import { startGraphSync } from "./sync";
import { projektvorschau } from "./projektvorschau";
import type { GraphSnapshot } from "./pull";

afterEach(() => vi.unstubAllGlobals());

function aufschub() {
  let weiter!: () => void;
  const wartet = new Promise<void>((ok) => { weiter = ok; });
  return { wartet, weiter };
}

for (const abbruch of ["Fehler", "Kontowechsel", "Abmelden", "Übernahme"]) {
  it(`erste Projekte sind nur Vorschau, bis zur Aktion: ${abbruch}`, async () => {
    const mock = createMockGraph();
    const store = testStore();
    const url = "https://graph.microsoft.com";
    const a = mockAuth(url);
    const b = mockAuth(url, mock.seed.state.people.find((p) => p.id !== mock.seed.state.me && p.email)!.email);
    let konto = a;
    const auth = { ...a, login: () => konto.login(), token: () => konto.token(), account: () => konto.account() };
    vi.stubGlobal("fetch", mock.fetch);
    const halt = aufschub();
    const offen = aufschub();
    let angehalten = false;
    const fetchMock: typeof fetch = async (input, init) => {
      if (!angehalten && getVorschau()?.zeilen.length) {
        angehalten = true;
        offen.weiter();
        await halt.wartet;
        if (abbruch === "Fehler") return new Response("{}", { status: 403 });
      }
      return mock.fetch(input, init);
    };
    const sync = startGraphSync(store, { auth, kv: memoryKv(), fetch: fetchMock, manual: true, capabilities: ALL_WORK });
    try {
      await sync.login();
      const fertig = sync.syncNow();
      await Promise.race([offen.wartet, fertig]);
      const v = getVorschau();
      expect(v?.zeilen).toHaveLength(1);
      expect(v!.done).toBeLessThan(v!.total);
      expect(store.getState().projects).toHaveLength(0);
      const ziel = v!.zeilen[0]!;
      const oeffnen = vi.fn();
      vormerken(ziel, oeffnen);
      expect(oeffnen).not.toHaveBeenCalled();
      expect(store.getState().projects).toHaveLength(0);
      let wechsel;
      if (abbruch === "Abmelden") wechsel = sync.logout();
      if (abbruch === "Kontowechsel") {
        konto = b;
        wechsel = sync.login();
      }
      if (wechsel) await vi.waitFor(() => expect(getVorschau()).toBeUndefined());
      halt.weiter();
      await fertig;
      await wechsel;
      if (abbruch === "Fehler") {
        expect(getVorschau()).toBeUndefined();
        expect(store.getState().projects).toHaveLength(0);
        expect(sync.status().limited).toContain("projectsDrive");
      }
      await sync.syncNow();
      expect(getVorschau()).toBeUndefined();
      if (abbruch === "Übernahme") {
        expect(oeffnen).toHaveBeenCalledExactlyOnceWith(ziel.id);
        expect(store.getState().projects.find((p) => p.id === ziel.id)?.name).toBe(ziel.name);
      } else {
        expect(oeffnen).not.toHaveBeenCalled();
        if (abbruch === "Kontowechsel") expect(sync.status().account?.email).toBe((await b.account())!.email);
        if (abbruch === "Abmelden") expect(sync.status().account).toBeNull();
      }
    } finally {
      halt.weiter();
      sync.stop();
    }
  });
}

it("nur lesbare, aktive und nicht gelöste Ordner, auch nach Wiederholung keine alte Auswahl", () => {
  const mock = createMockGraph();
  const base = mock.seed.state.setup!.projectsStorage;
  const s = testStore().getState();
  s.graph = { pending: 0, account: { name: "Test", email: "a@example.org", userId: "a", tenantId: "test" } };
  const lauf = projektvorschau(s)!;
  const snap = {
    me: { id: "a" }, limited: [],
    docs: { personal: { json: { format: 2, "setup.releasedFolders": [itemKey("d", "f1"), placeKey(existingChild(base, "Gruppe/F2"))] } } },
    deletions: { entries: { p3: { keys: [itemKey("d", "f4")] } } },
  } as unknown as GraphSnapshot;
  expect(lauf.leser({ ...snap, me: { id: "b", displayName: "B" } }, base, "d", [])).toBeUndefined();
  expect(lauf.leser({ ...snap, deletions: {} }, base, "d", [])).toBeUndefined();
  expect(lauf.leser({ ...snap, limited: ["personal"] }, base, "d", [])).toBeUndefined();
  const gelesen = lauf.leser(snap, base, "d", [{ id: "g", name: "Gruppe" }])!;
  for (let i = 1; i <= 8; i++) {
    gelesen({ id: "f" + i, name: "F" + i, parentReference: { id: "g" } }, i === 6 ? 403 : 200,
      i === 7 ? null : { id: "p" + i, archived: i === 5, number: "1", emoji: "🌳" }, i, 8);
  }
  expect(getVorschau()?.zeilen).toEqual([expect.objectContaining({ id: "p8", gruppe: "Gruppe", number: "1", emoji: "🌳" })]);
  const oeffnen = vi.fn();
  vormerken(getVorschau()!.zeilen[0]!, oeffnen);
  const neu = projektvorschau(s)!;
  expect(getVorschau()).toBeUndefined();
  neu.zeige({ id: "neu", number: "", icon: "folder", driveId: "d", folderId: "neu", name: "Neu" }, 1, 2);
  gelesen({ id: "alt", name: "Alt" }, 200, { id: "alt" }, 2, 2);
  lauf.uebernehmen(s);
  expect(getVorschau()?.zeilen.map((z) => z.id)).toEqual(["neu"]);
  expect(oeffnen).not.toHaveBeenCalled();
  neu.verwerfen();
});
