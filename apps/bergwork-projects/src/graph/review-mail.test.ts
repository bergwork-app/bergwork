import { expect, it } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";

import { b64, drivePath, unb64 } from "./mock/store";
import type { MailIndexDoc } from "./mailshare";
import { harness } from "./testing";

const P = "p-uferbogen";
const people = seed().people;
const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
const flushAll = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
it.each(["zweite Mail", "erneut geteilt", "fremde Freigabe", "Rückgängig"])("Lösen bei Indexsperre, danach %s", async (fall) => {
  let time = Date.now();
  const now = () => time;
  const first = await harness({ user: TOBIAS, now });
  async function teilen(subject: string) {
    const mail = first.mock.receive(TOBIAS, { subject, from: "nils@example.org", body: subject });
    await first.pull();
    const original = first.store.getState().mails.find((m) => m.graph?.id === mail.id)!;
    await first.change((d) => assignConversation(d, original.conversationId, P));
    await flushAll(first);
    return original;
  }
  const original = await teilen("Erste");
  const h = await harness({ mock: first.mock, user: TOBIAS, now });
  const s = h.store.getState();
  const copy = s.mails.find((m) => m.shared && m.internetMessageId === original.internetMessageId)!;
  const { driveId, folderId } = s.projects.find((p) => p.id === P)!.graph!.extra!;
  const drive = h.mock.tenant.drives.get(driveId!)!;
  const index = drivePath(drive, folderId!, ".bergwork/mails/index.json")!;
  const read = () => (JSON.parse(unb64(index.content!)) as MailIndexDoc).mails;
  const item = read()[0]!.item!;
  h.mock.clearRequests();
  h.mock.inject({ method: "PUT", path: /\/mails\/index\.json/, status: 423, times: 1 });
  await h.change((d) => assignConversation(d, copy.conversationId, null));
  expect(h.sync.queue.ops.map((o) => o.kind)).toContain("mailShare.delete");
  time += 5000;
  if (fall === "Rückgängig") h.store.undo();
  if (fall === "erneut geteilt" || fall === "fremde Freigabe") {
    const [alt] = read();
    const neu = { ...alt!, sharedAt: new Date(time).toISOString(), ...(fall === "fremde Freigabe" ? { sharedBy: "extern@example.org" } : {}) };
    index.content = b64(JSON.stringify({ format: 1, mails: [neu] }));
    index.version++;
  }
  await teilen("Zweite");
  time += 5000;
  await h.pull();
  if (fall === "zweite Mail")
    expect(h.store.getState().mails.some((m) => m.shared && m.internetMessageId === original.internetMessageId)).toBe(false);
  time += 61000;
  await h.sync.flush();
  await h.pull();

  expect(h.sync.queue.ops.filter((o) => o.kind === "mailShare.delete")).toEqual([]);
  if (fall !== "zweite Mail") {
    expect(drive.items.has(item)).toBe(true);
    expect(read().map((e) => e.subject)).toEqual(["Erste", "Zweite"]);
    return;
  }
  expect(drive.items.has(item)).toBe(false);
  expect(read().map((e) => e.subject)).toEqual(["Zweite"]);
});
