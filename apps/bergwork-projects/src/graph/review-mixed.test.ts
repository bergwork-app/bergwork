import { afterEach, expect, it, vi } from "vitest";

import { harness } from "./testing";
import { loadMailView } from "./mail-view";
import { setThrottleClock, throttledFor } from "./throttle";
import { batchGet } from "./util";
import { readingTransport, fillPartialMessages, type GMessage } from "./pull";
afterEach(() => {
  vi.unstubAllGlobals();
  setThrottleClock(() => Date.now());
});
it("Vorschau: 429 Teil", async () => {
  const h = await harness();
  const s = h.store.getState();
  const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
  const id = s.mails.find((m) => m.mailboxId === box.id && m.graph && !m.isDraft)!.graph!.id;
  const path = "/me/messages/" + id;
  h.mock.clearRequests();
  h.mock.inject({ method: "GET", path: /\/me\/messages\/[^/]+\?\$select=body/, status: 429, retryAfter: 300, times: 1 });
  await loadMailView(h.sync.transport, "me", id).catch(() => null);

  expect(throttledFor(path)).toBeGreaterThan(295000);
});
it("Vierzig Nachrichten, Teil 1 sperrt Folgepaket über die Outlook-Ampel", async () => {
  const h = await harness();
  h.mock.clearRequests();
  h.mock.inject({ method: "GET", path: /\/me\/messages\/x0$/, status: 429, retryAfter: 300, times: 1 });
  const failed: any[] = [];
  await batchGet(
    readingTransport(h.sync.transport),
    Array.from({ length: 40 }, (_, i) => "/me/messages/x" + i),
    undefined,
    failed,
  );
  const n = h.mock.requests.filter((r) => r.path === "/$batch").length;

  expect(throttledFor("/me/messages/x0")).toBeGreaterThan(295000);
  expect(n).toBe(1);
});

it("40 echte unvollständig gelesene Mails, Teil 1 sperrt Folgepaket über die Outlook-Ampel", async () => {
  const h = await harness();
  const partial = Array.from({ length: 40 }, (_, i) => ({
    id: h.mock.receive(h.sync.status().account!.email, { subject: "Auftrag " + i, from: "info@extern.example" }).id,
  }));
  h.mock.clearRequests();
  h.mock.inject({ method: "GET", path: /^\/me\/messages\/[^/]+\?\$select=/, status: 429, retryAfter: 300, times: 1 });
  // Die Teilantwort enthält absichtlich nur die Kennung.
  await fillPartialMessages(readingTransport(h.sync.transport), "/me", partial as GMessage[]);
  const n = h.mock.requests.filter((r) => r.path === "/$batch").length;

  expect(throttledFor("/me/messages/" + partial[0]!.id)).toBeGreaterThan(295000);
  expect(n).toBe(1);
});
