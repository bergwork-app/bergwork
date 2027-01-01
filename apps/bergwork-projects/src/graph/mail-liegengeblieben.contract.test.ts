// Graph meldet eine Änderung nur einmal je Delta-Link. Wartete an der Mail gerade eine eigene Änderung, überging der
// Abgleich die fremde und rückte den Link trotzdem vor: ging die eigene nie hinaus (Senden angehalten, zurückgenommen),
// fehlte die fremde dauerhaft. Jetzt liest der nächste Abgleich ab dem vorigen Link noch einmal (graph/pull.ts `keepMailLinks`).

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { keepMailLinks } from "./pull";
import { resetThrottle } from "./throttle";
import { memoryKv } from "./auth";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());
afterEach(() => resetThrottle());

const ME = seed().people.find((p) => p.id === "u-alex")!.email;
const mailOf = (h: Harness, graphId: string) => h.store.getState().mails.find((m) => m.graph?.id === graphId);

async function mitNeuerMail() {
  const h = await harness({ user: ME });
  const g = h.mock.receive(ME, { subject: "Lageplan", from: "amt@extern.example" });
  await h.pull();
  expect(mailOf(h, g.id)).toBeTruthy();
  return { h, id: g.id as string };
}

/** dieselbe Mail in Outlook ändern oder löschen */
async function inOutlook(h: Harness, id: string, method: "PATCH" | "DELETE", body?: object) {
  const token = (await h.mock.fetch("https://graph.microsoft.com/mock/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user: ME }) }).then((r) => r.json())) as { access_token: string };
  const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${id}`, { method, headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  expect(res.ok).toBe(true);
}

/** eigene Änderung, die nicht hinausgeht */
async function eigeneWartet(h: Harness, id: string) {
  h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 503, times: 1000 });
  await h.change((d) => void (d.mails.find((m) => m.graph?.id === id)!.read = true));
  expect(h.sync.queue.pendingRefs().has(mailOf(h, id)!.id)).toBe(true);
}

async function eigeneVerwerfen(h: Harness, id: string) {
  const ref = mailOf(h, id)!.id;
  const ops = (h.sync.queue as unknown as { ops: { key: string; ref?: string; started?: unknown }[] }).ops;
  for (const o of ops) delete o.started;
  await h.sync.queue.discard(new Set(ops.filter((o) => o.ref === ref).map((o) => o.key)));
  h.mock.clearInjections();
  resetThrottle();
  expect(h.sync.queue.pendingRefs().has(ref)).toBe(false);
}

describe("Fremde Änderung an einer Mail mit eigener wartender Änderung", () => {
  it("geändert: erst gewinnt die eigene, nach dem Zurücknehmen kommt die fremde an", async () => {
    const { h: a, id } = await mitNeuerMail();
    await inOutlook(a, id, "PATCH", { categories: ["Wichtig"] });
    await eigeneWartet(a, id);
    await a.pull();
    expect(mailOf(a, id)!.categories ?? []).not.toContain("Wichtig");
    await eigeneVerwerfen(a, id);
    await a.pull();
    expect(mailOf(a, id)!.categories).toContain("Wichtig");
  });

  it("gelöscht: bleibt, solange die eigene wartet, und verschwindet danach", async () => {
    const { h: a, id } = await mitNeuerMail();
    await inOutlook(a, id, "DELETE");
    await eigeneWartet(a, id);
    await a.pull();
    expect(mailOf(a, id)).toBeTruthy();
    await eigeneVerwerfen(a, id);
    await a.pull();
    expect(mailOf(a, id)?.folderId ?? "weg").not.toMatch(/:inbox$/);
  });

  it("nur der betroffene Ordner liest noch einmal, ganz gelesene Ordner behalten ihren neuen Link", async () => {
    const kv = memoryKv();
    await kv.set("delta:a@extern.example", { eins: "neu-1", zwei: "neu-2", drei: "neu-3" });
    const n = await keepMailLinks(kv, [{ address: "A@extern.example", linksBefore: { eins: "alt-1", zwei: "alt-2" } }], [
      { address: "A@extern.example", folder: "eins" },
      { address: "A@extern.example", folder: "drei" },
      { address: "b@extern.example", folder: "zwei" },
    ]);
    expect(n).toBe(1);
    expect(await kv.get("delta:a@extern.example")).toEqual({ eins: "alt-1", zwei: "neu-2", drei: "neu-3" });
  });
});
