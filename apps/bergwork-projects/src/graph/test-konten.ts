import { expect, vi } from "vitest";
import { createPrefStore } from "../domain/account-prefs";
import { seed } from "../domain/seed";
import { memoryKv, mockAuth } from "./auth";
import { ALL_WORK } from "./capabilities";
import { DATEN_NAME } from "./datenbibliothek";
import { createMockGraph } from "./mock/server";
import { startGraphSync } from "./sync";
import { testStore } from "./testing";

export async function zweiKonten(prefs = createPrefStore(null, "desktop")) {
  const mock = createMockGraph({});
  vi.stubGlobal("fetch", mock.fetch);
  const konto = (id: string) => mockAuth("https://graph.microsoft.com", seed().people.find((p) => p.id === id)!.email);
  const a = konto("u-alex");
  const b = konto("u-jana");
  let current = a;
  const auth = {
    ...a,
    login: () => current.login(),
    token: () => current.token(),
    account: () => current.account(),
    logout: () => current.logout(),
  };
  const drive = [...mock.tenant.drives.values()].find((d) => d.webUrl === mock.seed.state.setup!.projectsStorage.url)!;
  mock.bibliothekAnlegen(drive.id, DATEN_NAME);
  const old = [...mock.tenant.drives.values()].find((d) => d.name === DATEN_NAME)!;
  const store = testStore();
  const sync = startGraphSync(store, {
    auth,
    kv: memoryKv(),
    fetch: mock.fetch,
    manual: true,
    firstMailWindowDays: 0,
    capabilities: ALL_WORK,
    prefs,
  });
  const login = async (user: typeof a) => {
    current = user;
    await sync.login();
    await sync.syncNow();
  };
  await login(a);
  expect(sync.datenbibliothek?.()).toMatchObject({ art: "da", driveId: old.id });
  return { store, mock, old, sync, prefs, zuB: () => login(b), zuA: () => login(a) };
}
