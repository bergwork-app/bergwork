// Vertrag #298 (Rückmeldung 03.12.2026): am Desktop meldet ein fertiger Download seinen Pfad, damit der Hinweis unten
// „Öffnen“ und „Im Ordner zeigen“ trägt – für Herunterladen (Dateien), Anhang speichern und Chat-Anhang. Nachgebildet
// ist die Windows-Brücke `platform.files.saveDownload` (gibt den Pfad im Download-Ordner zurück); der Rest ist echt.
import { beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import type { FilesApi } from "../platform/types";

const hoisted = vi.hoisted(() => ({
  saved: [] as string[],
  opened: [] as [string, boolean][],
}));

vi.mock("../platform", async (original) => {
  const actual = await original<typeof import("../platform")>();
  const files: Partial<FilesApi> = {
    saveDownload: async (name: string) => {
      const path = `C:\\Users\\x\\Downloads\\${name}`;
      hoisted.saved.push(path);
      return path;
    },
    openDownload: async (path: string, reveal?: boolean) => void hoisted.opened.push([path, !!reveal]),
  };
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key) => (key === "files" ? files : Reflect.get(target, key)) }) };
});

const { announcesDone, getTransfers, resetTransfers, startTransfer } = await import("../platform/transfers");
const { downloadAttachment } = await import("../features/mail/attachments");
const { saveBlob } = await import("../features/files/download");
const { openDownloaded } = await import("../platform/filesync");
const { downloadNotice } = await import("./downloadNotice");
const { t } = await import("../i18n");

/** Der zuletzt fertige Eintrag muss Pfad tragen und einen Hinweis mit beiden Aktionen ergeben, die die Datei öffnen */
async function expectDesktopNotice(name: string) {
  const x = getTransfers().find((y) => y.state === "done")!;
  expect(x).toBeTruthy();
  expect(x.path).toBe(`C:\\Users\\x\\Downloads\\${name}`);
  expect(announcesDone(x)).toBe(true);
  const n = downloadNotice([x], (path, reveal) => void openDownloaded(path, reveal));
  expect(n.text).toBe(name);
  expect(n.action?.label).toBe(t("transfers.open"));
  expect(n.second?.label).toBe(t("transfers.showInFolder"));
  n.action!.run();
  n.second!.run();
  await vi.waitFor(() => expect(hoisted.opened).toEqual([[x.path, false], [x.path, true]]));
}

describe("Desktop: fertiger Download trägt den Pfad – Hinweis mit „Öffnen“ und „Im Ordner zeigen“", () => {
  beforeEach(() => {
    resetTransfers();
    hoisted.saved.length = 0;
    hoisted.opened.length = 0;
  });

  it("Herunterladen (Dateien, features/files/download.ts)", async () => {
    const handle = startTransfer({ name: "Plan.pdf", kind: "download", total: 4 });
    await saveBlob(new Blob(["%PDF"], { type: "application/pdf" }), "Plan.pdf", handle);
    await expectDesktopNotice("Plan.pdf");
  });

  it("Anhang speichern (Mail) – derselbe Weg wie der Chat-Anhang (features/chat/parts.tsx → downloadAttachment)", async () => {
    await downloadAttachment({ name: "Punkte.csv", mime: "text/csv", content: { type: "text", text: "nr;x;y" } });
    await expectDesktopNotice("Punkte.csv");
  });

  it("Hinausziehen meldet sich nie unten (nur Punkt am Knopf)", () => {
    const h = startTransfer({ name: "3 .eml", kind: "download", outbound: true });
    h.done();
    expect(announcesDone(getTransfers()[0]!)).toBe(false);
  });

  it("mehrere Downloads: ein Hinweis „n Dateien gespeichert“ mit „Im Ordner zeigen“", () => {
    const items = ["a.pdf", "b.pdf", "c.pdf", "d.pdf"].map((name) => ({ name, path: `C:\\Users\\x\\Downloads\\${name}` }));
    const n = downloadNotice(items, () => undefined);
    expect(n.text).toBe(t("transfers.savedFiles", { count: 4 }));
    expect(n.action?.label).toBe(t("transfers.showInFolder"));
    expect(n.second).toBeUndefined();
  });
});
