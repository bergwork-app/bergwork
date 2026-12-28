// Regression: geteilter PDF-Anhang ohne Outlook-Verweis muss über die Original-EML herunterladbar sein.
// Synthetische Binärbytes (CR/LF, NUL, 0xFF, 0x80, 0xE4), Dateiname mit Leerzeichen.
import { expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { harness, type Harness } from "../../graph/testing";
import { assignConversation } from "../../domain/mail";
import { seed } from "../../domain/seed";

let receiver: Harness;
const saved = vi.hoisted(() => ({
  download: vi.fn(async (_blob: Blob, name: string, report?: { done(extra?: { path?: string }): void }) => {
    report?.done({ path: `C:\\Downloads\\${name}` });
    return `C:\\Downloads\\${name}`;
  }),
}));
vi.mock("../../graph/boot", () => ({ graphSync: () => receiver.sync }));
vi.mock("../../platform/filesync", () => ({ saveDownload: saved.download }));
vi.mock("../../store/store", async (original) => {
  const real = await original<typeof import("../../store/store")>();
  return {
    ...real,
    getState: () => receiver.store.getState(),
    applyExternal: (fn: Parameters<typeof real.applyExternal>[0]) => receiver.store.applyExternal(fn as never),
  };
});
const { downloadAttachment } = await import("./attachments");
const { getTransfers, resetTransfers } = await import("../../platform/transfers");

it("Download eines geteilten PDF ohne content/graph liest Original-EML und übergibt exakte Bytes an Dateispeicherung", async () => {
  const sender = await harness({ validate: undefined });
  const colleague = seed().people.find(p => p.id === "u-tobias" && p.email !== sender.sync.status().account!.email)!;
  receiver = await harness({ mock: sender.mock, user: colleague.email, validate: undefined });
  await sender.change(s => {
    const project = s.projects.find(p => p.id === "p-uferbogen")!;
    project.memberIds = [...new Set([...project.memberIds, s.me, receiver.store.getState().me])];
  });
  const name = "Plan Abschnitt 2 v02.pdf";
  const bytes = Uint8Array.from([37,80,68,70,45,49,46,55,13,10,0,255,128,228]);
  const base64 = btoa(String.fromCharCode(...bytes));
  const address = sender.sync.status().account!.email;
  const message = sender.mock.receive(address, {
    subject: "Synthetische Download-Regression",
    from: "fixture@example.org",
    internetMessageId: "<pdf-download-regression@example.org>",
  });
  message._mime = btoa([
    "From: fixture@example.org", `To: ${address}`, "Subject: Synthetische Download-Regression",
    "Message-ID: <pdf-download-regression@example.org>", 'Content-Type: multipart/mixed; boundary="pdf-regression"',
    "", "--pdf-regression", "Content-Type: text/plain", "", "Fixture",
    "--pdf-regression", `Content-Type: application/pdf; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", base64,
    "--pdf-regression--", "",
  ].join("\r\n"));
  message.hasAttachments = true;
  message._attachments.push({ id: "pdf-regression", name, contentType: "application/pdf", size: bytes.length, isInline: false, _content: base64 });
  await sender.pull();
  const original = sender.store.getState().mails.find(m => m.graph?.id === message.id)!;
  await sender.change(s => assignConversation(s, original.conversationId, "p-uferbogen"));
  for (let attempts = 0; attempts < 8 && sender.sync.queue.size; attempts++) await sender.sync.flush();
  await receiver.pull();
  const copy = receiver.store.getState().mails.find(m => m.shared && m.internetMessageId === original.internetMessageId)!;
  expect(copy).toBeTruthy();
  const attachment = copy.attachments[0]!;
  expect(attachment.name).toBe(name);
  expect(attachment.graph).toBeUndefined();
  expect(attachment.content).toBeUndefined();
  saved.download.mockClear();
  resetTransfers();
  await downloadAttachment(attachment);
  expect(saved.download).toHaveBeenCalledOnce();
  const [blob, savedName] = saved.download.mock.calls[0]!;
  expect(savedName).toBe(name);
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes]);
  expect(getTransfers()).toHaveLength(1);
  expect(getTransfers()[0]).toMatchObject({ name, kind: "download", state: "done" });
});
