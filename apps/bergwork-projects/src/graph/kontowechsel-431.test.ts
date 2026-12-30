import { afterEach, expect, it, vi } from "vitest";
import { accountPrefs } from "../domain/account-prefs";
import { seed } from "../domain/seed";
import { zweiKonten } from "./test-konten";

afterEach(() => vi.unstubAllGlobals());

it("11 – beim Wechsel keine Zugriffe mehr auf die bisherige Datenbibliothek", async () => {
  const { mock, old, sync, zuB } = await zweiKonten();
  const alt = sync.transport;
  old.name = "Alt";
  const n = mock.allRequests().length;
  await zuB();
  expect(sync.status().account?.email).toBe(seed().people.find((p) => p.id === "u-jana")!.email);
  expect((await alt.request({ method: "GET", path: "/me" })).notSent).toBe(true);
  expect(mock.allRequests().slice(n).filter((r) => r.path.includes("/drives/" + old.id + "/")).map((r) => r.method)).toEqual([]);
});

it("11 – Abmelden trennt die Datenbibliothek sofort", async () => {
  const { sync } = await zweiKonten();
  await sync.logout();
  expect(sync.datenbibliothek?.()).toEqual({ art: "unbekannt", nurNeu: false });
});

it("12 – Entwürfe und Freigaben bleiben beim Konto, auch beim Zurückwechseln", async () => {
  const { mock, prefs, zuB, zuA, sync } = await zweiKonten();
  prefs.set("chat.draft.team", { text: "Nur A" });
  prefs.set("mail.images.a@example.org", true);
  mock.clearRequests();
  await zuB();
  expect.soft(JSON.stringify(mock.requests.filter((r) => r.method === "PUT" && /chat.json|ansichten.json/.test(r.path)))).not.toContain("Nur A");
  expect.soft(prefs.get("chat.draft.team")).toBeUndefined();
  expect.soft(prefs.get("mail.images.a@example.org")).toBeUndefined();
  prefs.set("chat.draft.team", { text: "Nur B" });
  await zuA();
  expect(prefs.get("chat.draft.team")).toEqual({ text: "Nur A" });
  expect(prefs.get("mail.images.a@example.org")).toBe(true);
  await sync.logout({ wipe: true });
  expect(prefs.get("chat.draft.team")).toBeUndefined();
  await zuB();
  expect(prefs.get("chat.draft.team")).toEqual({ text: "Nur B" });
});

it("12 – Anhänge bleiben lokal beim Entwurf, auch nach Abmelden und erneutem Anmelden", async () => {
  const { draftOf, saveDraft } = await import("../features/chat/local");
  const { prefs, sync, zuA, zuB } = await zweiKonten(accountPrefs());
  const draft = { text: "Nur A", attachments: [{ id: "x", name: "Tor", mime: "text/plain", size: 1 }] };
  prefs.setLocalOnly("chat", true);
  saveDraft("team", draft);
  await sync.logout();
  expect.soft(draftOf("team")).toBeUndefined();
  await zuB();
  expect.soft(prefs.localOnly("chat")).toBe(false);
  expect.soft(draftOf("team")).toBeUndefined();
  await zuA();
  expect(draftOf("team")).toEqual(draft);
  await sync.logout({ wipe: true });
  await zuA();
  expect(draftOf("team")).toBeUndefined();
});

it("Kontowechsel wartet auf die Ergebnissicherung des bisherigen Kontos", async () => {
  const { store, sync, zuB, mock } = await zweiKonten();
  const vorher = sync.status().account!.email;
  let fertig!: () => void;
  const sicherung = new Promise<void>((resolve) => { fertig = resolve; });
  store.persistDurably = async () => {
    if (!store.getState().graph?.aufrufe) await sicherung;
    return true;
  };
  store.mutate("Test", (d) => void d.events.push({
    id: "ev-wechsel", ownerId: d.me, title: "Test", attendeeIds: [],
    start: new Date().toISOString(), end: new Date(Date.now() + 3_600_000).toISOString(),
  }));
  await sync.flush();
  const id = sync.queue.recent.find((r) => r.op.ref === "ev-wechsel")!.op.id;
  expect(sync.queue.erledigtSeitSicherung(id)).toBe(false);
  let wartet!: () => void;
  const halt = new Promise<void>((resolve) => { wartet = resolve; });
  const idle = sync.queue.idle.bind(sync.queue);
  vi.spyOn(sync.queue, "idle").mockImplementation(async () => { wartet(); await idle(); });
  const wechsel = zuB();
  await halt;
  expect(sync.status().account!.email).toBe(vorher);
  fertig();
  await wechsel;
  expect(sync.status().account!.email).not.toBe(vorher);
  expect(sync.queue.erledigtSeitSicherung(id)).toBe(true);
  expect(mock.allRequests().filter((r) => r.method === "POST" && r.path === "/me/events")).toHaveLength(1);
});
