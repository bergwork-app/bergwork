import { afterEach, expect, vi } from "vitest";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { resetHinweise } from "../platform/hinweise";
import { localStorageKv } from "./auth";
import type { GraphSyncOptions } from "./sync";
import { harness } from "./testing";

type Antwort = "send" | "skip" | "later";
export const fragen: Array<(antwort: Antwort) => void> = [];
export const angezeigt: Parameters<NonNullable<GraphSyncOptions["decideAussen"]>>[0][] = [];
export const decideAussen: NonNullable<GraphSyncOptions["decideAussen"]> = (info) => {
  angezeigt.push(info);
  return new Promise((resolve) => fragen.push(resolve));
};

afterEach(() => {
  resetHinweise();
  fragen.length = angezeigt.length = 0;
  vergissAussenFreigaben();
  vi.unstubAllGlobals();
});

// i18n-ignore (Testkennung)
export const id = "pruefung-0105c";
export const gast = { name: "Gast", email: "gast@extern.example" };
export const tag = "2026-12-28";
export const occ = id + "@" + tag;
export async function termin(serie = false) {
  let jetzt = Date.now();
  const now = () => jetzt;
  const kv = localStorageKv("review-0105c-" + Math.random() + ":");
  const h = await harness({ kv, now, decideAussen });
  await h.change((d) => {
    aussenFreigeben(id);
    d.events.push({
      id,
      ownerId: d.me,
      title: "Alt",
      // i18n-ignore (Testdaten)
      description: "Bisher",
      // i18n-ignore (Testdaten)
      location: "Büro",
      start: "2026-12-07T08:00:00.000Z",
      end: "2026-12-07T09:00:00.000Z",
      attendeeIds: [],
      external: [gast],
      recurrence: serie ? { freq: "weekly", interval: 1 } : undefined,
    });
  });
  const master = () => h.store.getState().events.find((e) => e.id === id)!;
  const gid = master().graph!.id;
  const email = h.sync.status().account!.email;
  const remote = () => h.mock.mailbox(email).events.get(gid)!;
  h.mock.clearPost();
  h.mock.clearRequests();
  async function neustart() {
    const initial = JSON.parse(JSON.stringify(h.store.getState()));
    h.sync.stop();
    jetzt += 60 * 60 * 1000;
    h.mock.clearInjections();
    return harness({ initial, mock: h.mock, kv, now, decideAussen });
  }
  return { h, master, remote, neustart };
}
export async function frage(n: number) {
  await vi.waitFor(() => expect(fragen).toHaveLength(n), { timeout: 5000 });
  return fragen[n - 1]!;
}
