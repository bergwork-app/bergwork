// #447: Der Android-Weg muss auch ohne lokale Dateiablage erreichbar sein.
import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import type { Platform } from "../platform/types";
import { resetTransfers, getTransfers } from "../platform/transfers";
import { downloadAttachment } from "../features/mail/attachments";
import { saveBlob } from "../features/files/download";
import { openDownloaded } from "../platform/filesync";
import { downloadNotice } from "./downloadNotice";
import { t } from "../i18n";

const downloads = vi.hoisted(() => ({
  save: vi.fn(async (name: string, _blob: Blob) => `bw-download:123/${name}`),
  open: vi.fn(async (_path: string, _share?: boolean) => undefined),
} satisfies NonNullable<Platform["downloads"]>));

vi.mock("../platform", async (original) => {
  const actual = await original<typeof import("../platform")>();
  return { ...actual, platform: new Proxy(actual.platform, {
    get: (target, key) => key === "files" ? undefined : key === "downloads" ? downloads : Reflect.get(target, key),
  }) };
});

beforeEach(() => {
  resetTransfers();
  vi.clearAllMocks();
});

it.each(["Anhang", "Datei"])("Android speichert %s und bietet Öffnen und Teilen an", async (kind) => {
  const name = "Skizze.txt";
  if (kind === "Anhang") await downloadAttachment({ name, mime: "text/plain", content: { type: "text", text: "ABC" } });
  else await saveBlob(new Blob(["ABC"]), name);
  expect(downloads.save).toHaveBeenCalledTimes(1);
  expect(await downloads.save.mock.calls[0]![1].text()).toBe("ABC");
  const x = getTransfers().find((item) => item.state === "done")!;
  expect(x.path).toBe("bw-download:123/Skizze.txt");
  const notice = downloadNotice([x], openDownloaded);
  expect(notice.action?.label).toBe(t("transfers.open"));
  expect(notice.second?.label).toBe(t("transfers.share"));
  notice.action!.run();
  notice.second!.run();
  expect(downloads.open.mock.calls).toEqual([[x.path, false], [x.path, true]]);
});
