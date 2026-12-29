import { expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import { deleteBlobs } from "../domain/blobs";
import { deviceBackups } from "./device-backups";

vi.mock("../domain/blobs", () => ({ deleteBlobs: vi.fn() }));
vi.mock("../platform/session", async (orig) => ({ ...(await orig<typeof import("../platform/session")>()), nativeCommand: vi.fn() }));

it("Löschen erfasst auch lokale Chat- und Aufgabenanhänge, ohne Beispieldateien", async () => {
  const s = seed();
  const anhang = (key: string) => ({ id: key, name: "Tor", mime: "text/plain", size: 1, content: { type: "blob" as const, key } });
  s.chat[0]!.attachments = [anhang("chat-431"), anhang("sample:431")];
  s.tasks[0]!.attachments = [{ id: "task-431", name: "Tor", blob: "task-431" }];
  await deviceBackups({ getState: () => s, flush: async () => {} }).forgetAccount!("konto-a");
  const keys = vi.mocked(deleteBlobs).mock.calls[0]![0];
  expect(keys).toEqual(expect.arrayContaining(["task-431", "chat-431"]));
  expect(keys).not.toContain("sample:431");
});
