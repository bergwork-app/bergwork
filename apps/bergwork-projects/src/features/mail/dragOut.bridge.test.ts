// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { GraphRequest } from "../../graph/types";
import { seed } from "../../domain/seed";
import { getTransfers, resetTransfers } from "../../platform/transfers";

const bridge = vi.hoisted(() => ({
  dragOut: vi.fn(async (_paths: string[]) => "copy" as "copy" | "none"),
  tempFile: vi.fn(async (name: string, _bytes: Uint8Array) => `C:\\temp\\${name}`),
  request: vi.fn(async (_req: GraphRequest) => ({ status: 200, body: btoa("From: a@example.org\r\n\r\nOriginal"), headers: {} })),
  beginNative: vi.fn(), resumeNative: vi.fn(), endNative: vi.fn(),
  startDrag: vi.fn(), cancelDrag: vi.fn(),
}));
vi.mock("../../platform", () => ({ platform: { kind: "tauri", info: { platform: "win32" }, files: { dragOut: bridge.dragOut, preview: { tempFile: bridge.tempFile } } } }));
vi.mock("../../platform/filesync", () => ({ localPathOf: () => null }));
vi.mock("../../ui/dnd", () => ({ beginNative: bridge.beginNative, resumeNative: bridge.resumeNative, endNative: bridge.endNative, startDrag: bridge.startDrag, cancelDrag: bridge.cancelDrag }));
vi.mock("../../graph/boot", () => ({ graphSync: () => ({ transport: { request: async <T,>(req: GraphRequest) => { const r = await bridge.request(req); return { ...r, body: r.body as T }; } } }) }));
const { beginMailDragOut } = await import("./dragOut");

function start() {
  const s = seed();
  const box = s.mailboxes.find(b => b.kind === "personal" && b.ownerId === s.me)!;
  const m = { ...s.mails.find(m => m.mailboxId === box.id)!, graph: { id: "original" }, isDraft: false };
  const payload = { kind: "mail" as const, items: [{ kind: "mail" as const, id: m.conversationId, mailId: m.id, title: m.subject }] };
  const e = { preventDefault: vi.fn(), dataTransfer: {}, currentTarget: { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() }, pointerId: 1 } as unknown as React.PointerEvent;
  bridge.startDrag.mockImplementationOnce((_e, _payload, opts) => opts.onStart());
  const done = vi.fn();
  expect(beginMailDragOut(e, s, [m], payload, done)).toBe(true);
  expect(bridge.startDrag).toHaveBeenCalled();
  return { payload, done };
}
afterEach(() => { resetTransfers(); vi.clearAllMocks(); });

it("UI → Original-MIME → tempFile → vorhandene OS-Bridge; internes Mailpayload bleibt erhalten", async () => {
  const { payload, done } = start();
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(bridge.request).toHaveBeenCalledWith(expect.objectContaining({ path: "/me/messages/original/$value", responseType: "base64" }));
  expect(bridge.tempFile).toHaveBeenCalledOnce();
  expect(bridge.dragOut).toHaveBeenCalledWith([expect.stringMatching(/\.eml$/)]);
  expect(bridge.resumeNative).toHaveBeenCalledWith(payload);
  expect(getTransfers()[0]?.state).toBe("done");
});

it("internes Ziehen bleibt bei nicht ladbarer Quelle ohne OS-Bridge aktiv", async () => {
  bridge.request.mockResolvedValueOnce({ status: 403, body: "", headers: {} });
  const { done } = start();
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledOnce());
  expect(bridge.startDrag).toHaveBeenCalled();
  expect(bridge.cancelDrag).not.toHaveBeenCalled();
  expect(bridge.dragOut).not.toHaveBeenCalled();
  const opts = bridge.startDrag.mock.calls[0]![2];
  opts.onEnd(true);
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
});

it("Loslassen während des Ladens startet keinen verspäteten OS-Drag und meldet Abbruch statt Fehler", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  bridge.request.mockImplementationOnce(async () => { await pending; return { status: 200, body: btoa("Original"), headers: {} }; });
  const { done } = start();
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledOnce());
  window.dispatchEvent(new MouseEvent("mouseup"));
  finish();
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(bridge.tempFile).not.toHaveBeenCalled();
  expect(bridge.dragOut).not.toHaveBeenCalled();
  expect(getTransfers()[0]?.state).toBe("canceled");
});

it("#323: solange vorbereitet wird, läuft das Ziehen (kein Abgleich von selbst); Abbruch-Zeile nennt Haltedauer, Vorbereiten und Abgleich", async () => {
  const { ziehenLaeuft } = await import("../../platform/hinausziehen-vorrang");
  const { onAppLog } = await import("../../platform/applog");
  const zeilen: string[] = [];
  const off = onAppLog((_l, text) => void zeilen.push(text));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  bridge.request.mockImplementationOnce(async () => { await pending; return { status: 200, body: btoa("Original"), headers: {} }; });
  const { done } = start();
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledOnce());
  expect(ziehenLaeuft()).toBe(true);
  // Vorrang an der Outlook-Ampel vor dem Abgleich
  expect(bridge.request).toHaveBeenCalledWith(expect.objectContaining({ vorrang: true }));
  window.dispatchEvent(new MouseEvent("mouseup"));
  finish();
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(ziehenLaeuft()).toBe(false);
  await vi.waitFor(() => expect(zeilen.some(z => /reason=released-or-canceled prepareMs=\d+ heldMs=\d+ sync=(ja|nein)/.test(z))).toBe(true));
  off();
});

it("#323: nach dem gelungenen Ziehen ist die Sperre für den Abgleich wieder frei, die Zeile nennt das Vorbereiten", async () => {
  const { ziehenLaeuft } = await import("../../platform/hinausziehen-vorrang");
  const { onAppLog } = await import("../../platform/applog");
  const zeilen: string[] = [];
  const off = onAppLog((_l, text) => void zeilen.push(text));
  const { done } = start();
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(ziehenLaeuft()).toBe(false);
  await vi.waitFor(() => expect(zeilen.some(z => /result=copy prepareMs=\d+/.test(z))).toBe(true));
  off();
});
