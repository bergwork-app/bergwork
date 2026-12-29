import { afterEach, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import { memoryKv, mockAuth } from "./auth";
import { ALL_WORK } from "./capabilities";
import { createMockGraph } from "./mock/server";
import { startGraphSync } from "./sync";
import { testStore } from "./testing";

afterEach(() => vi.unstubAllGlobals());

it.each(["Wechsel", "Abmelden"])("Späte Antwort auf Rechteabfrage nach %s", async art => {
  const mock = createMockGraph({});
  vi.stubGlobal("fetch", mock.fetch);
  const konto = (id: string) => mockAuth("https://graph.microsoft.com", seed().people.find(p => p.id === id)!.email);
  let current = konto("u-alex");
  let antwort!: () => void;
  const auth = {
    ...current,
    account: () => current.account(),
    token: () => current.token(),
    login: () => current.login(),
    refreshScopes: () => {
      const result = current.account();
      return new Promise<Awaited<typeof result>>(resolve => { antwort = () => resolve(result); });
    },
  };
  const sync = startGraphSync(testStore(), { auth, kv: memoryKv(), capabilities: ALL_WORK, manual: true, fetch: mock.fetch });
  await sync.login(); await sync.syncNow();
  const alteAntwort = sync.refreshAccess();
  if (art === "Wechsel") {
    current = konto("u-jana");
    await sync.login(); await sync.syncNow();
  } else await sync.logout();
  const soll = sync.status().account;
  antwort();
  await alteAntwort;
  expect(sync.status().account).toEqual(soll);
  sync.stop();
});
