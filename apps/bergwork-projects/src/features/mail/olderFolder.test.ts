// #409: Ältere Mails über die Wege der Oberfläche (olderFolder.ts) gegen den Mock-Graph: Projekt öffnen liest am Desktop nur
// (nichts eingetragen, geteilt, verschoben, abgelegt), am Handy gar nichts von selbst; der Knopf im Ordner überspringt
// nichts, was dort schon vorhandene ältere Mails „hinter sich“ lassen, auch nach einem Neustart.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "../../graph/testing";
import { assignConversation, linkOutlookFolder } from "../../domain/mail";

const test = vi.hoisted(() => ({ h: null as unknown, mobile: false }));
const h = () => test.h as Harness;
vi.mock("../../store/store", async (original) => ({
  ...(await original<typeof import("../../store/store")>()),
  getMode: () => "real",
  getState: () => h().store.getState(),
  applyExternal: (fn: Parameters<Harness["store"]["applyExternal"]>[0]) => h().store.applyExternal(fn),
}));
vi.mock("../../graph/boot", () => ({ graphSync: () => h().sync }));
vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
  return { ...actual, platform: { ...actual.platform, caps: { ...actual.platform.caps, get mobile() { return test.mobile; } } } };
});

/** App (neu) gestartet: Lesestand der Sitzung ist weg, der Zustand bleibt */
const starte = async () => {
  vi.resetModules();
  return import("./olderFolder");
};

const P = "p-uferbogen";
const vor = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const mein = () => {
  const s = h().store.getState();
  return s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
};
const ordner = (kind: string) => h().store.getState().mailFolders.find((f) => f.mailboxId === mein().id && f.kind === kind && f.graph)!;
/** ältere Mail in Microsoft 365 (danach vor dem Laden nicht abgleichen, siehe graph/older.contract.test.ts) */
function alt(subject: string, tage: number, extra: { ordner?: string; conversationId?: string; internetMessageId?: string; attachments?: { name: string; content: string }[] } = {}) {
  const { ordner: folder, ...rest } = extra;
  const m = h().mock.receive(mein().address, { subject, from: "amt@extern.example", ...rest });
  m.receivedDateTime = m.sentDateTime = vor(tage);
  if (folder) m.parentFolderId = folder;
}
const da = (muster: RegExp) => h().store.getState().mails.filter((m) => muster.test(m.subject) && !m.shared).map((m) => m.subject).sort();
const abgleich = async (n = 3) => {
  for (let i = 0; i < n; i += 1) {
    await h().pull();
    for (let j = 0; j < 6 && h().sync.queue.size; j += 1) await h().sync.flush();
  }
};
/** Projekt mit einem zugeordneten Gespräch und seinem Outlook-Ordner */
async function projekt() {
  const m = h().mock.receive(mein().address, { subject: "Neu", from: "kunde@extern.example", conversationId: "conv-409", internetMessageId: "<409-neu@x.example>" });
  await h().pull();
  await h().change((d) => assignConversation(d, m.conversationId, P));
  await abgleich();
  return h().store.getState().mailFolders.find((f) => f.mailboxId === mein().id && f.projectId === P && f.graph)!;
}
const lesen = (ab: number) => h().mock.allRequests().slice(ab).filter((r) => /receivedDateTime[+ ]lt|receivedDateTime%20lt/.test(decodeURIComponent(r.path)));

beforeEach(async () => {
  test.mobile = false;
  test.h = await harness({ validate: undefined });
});

describe("Projekt öffnen", () => {
  for (const verknuepft of [false, true])
    it(`Desktop, ${verknuepft ? "selbst verknüpfter Outlook-Ordner" : "Projektordner"}: ältere Mails kommen, danach nichts eingetragen, geteilt, verschoben oder abgelegt`, async () => {
      let f = await projekt();
      if (verknuepft) {
        const mb = h().mock.mailbox(mein().address);
        mb.folders.set("fld-409", { id: "fld-409", displayName: "Altakte 409", parentFolderId: [...mb.folders.values()].find((x) => x._wellKnown === "inbox")!.parentFolderId });
        await h().pull();
        const id = h().store.getState().mailFolders.find((x) => x.graph?.id === "fld-409")!.id;
        await h().change((d) => void linkOutlookFolder(d, id, P));
        await abgleich();
        f = h().store.getState().mailFolders.find((x) => x.graph?.id === "fld-409")!;
        expect(f.projectId).toBe(P);
      }
      alt("Öffnen 1", 200, { ordner: f.graph!.id, internetMessageId: "<409-o1@x.example>", attachments: [{ name: "Plan-409.pdf", content: "PLAN" }] });
      alt("Öffnen 2", 210, { ordner: f.graph!.id, internetMessageId: "<409-o2@x.example>", conversationId: "conv-409" });
      (await starte()).loadOlderOnce([f.id]);
      await vi.waitFor(() => expect(da(/^Öffnen/)).toEqual(["Öffnen 1", "Öffnen 2"]), { timeout: 10_000 });
      const ab = h().mock.allRequests().length;
      await abgleich();
      const s = h().store.getState();
      const schreibt = h().mock.allRequests().slice(ab).filter((r) => r.method !== "GET").map((r) => `${r.method} ${decodeURIComponent(r.path)}`);
      expect(schreibt.filter((r) => /\/messages\/|\.bergwork\/mails|Plan-409/.test(r))).toEqual([]);
      for (const k of ["<409-o1@x.example>", "<409-o2@x.example>"]) expect(s.mailLinks?.[P]?.entries[k]).toBeUndefined();
      const mails = s.mails.filter((m) => m.subject.startsWith("Öffnen"));
      expect(mails.map((m) => [m.folderId, !!m.shared, m.archivedFolderId])).toEqual([[f.id, false, undefined], [f.id, false, undefined]]);
      expect(s.files.some((x) => x.name.includes("Plan-409"))).toBe(false);
      // im Projekt sind sie zu sehen
      for (const m of mails) expect(s.conversations[m.conversationId]).toBe(P);
    });

  it("Handy: keine Leseanfrage für ältere Mails, der Knopf holt sie", async () => {
    const f = await projekt();
    alt("Öffnen 1", 200, { ordner: f.graph!.id });
    test.mobile = true;
    const older = await starte();
    const ab = h().mock.allRequests().length;
    older.loadOlderOnce([f.id]);
    await new Promise((r) => setTimeout(r, 300));
    expect(lesen(ab)).toEqual([]);
    expect(da(/^Öffnen/)).toEqual([]);
    await older.loadOlderPage(f.id);
    expect(da(/^Öffnen/)).toEqual(["Öffnen 1"]);
    expect(lesen(ab).length).toBeGreaterThan(0);
  });
});

describe("„Ältere Mails laden“ in einem Ordner", () => {
  it("erst Projektmails mit einer sehr alten gesendeten, dann „Gesendet“: die dazwischen kommen", async () => {
    await projekt();
    const gesendet = ordner("sent");
    alt("Gesendet sehr alt", 900, { ordner: gesendet.graph!.id, conversationId: "conv-409" });
    for (let i = 0; i < 5; i += 1) alt(`Gesendet dazwischen ${i}`, 300 + i, { ordner: gesendet.graph!.id });
    const older = await starte();
    await older.loadOlderCombined("project:all", P);
    expect(da(/^Gesendet/)).toEqual(["Gesendet sehr alt"]);
    await older.loadOlderPage(gesendet.id);
    expect(da(/^Gesendet/)).toEqual([0, 1, 2, 3, 4].map((i) => `Gesendet dazwischen ${i}`).concat("Gesendet sehr alt"));
  });

  it("Neustart mit schon geladenen: der Knopf liefert weiter Neues, bis der Server nichts mehr hat", async () => {
    const archiv = ordner("archive");
    // mehr Bekannte als eine Seite Kopfdaten (250): nur Bekanntes ist noch kein Ende
    for (let i = 0; i < 310; i += 1) alt(`Archiv ${String(i).padStart(3, "0")}`, 200 + i, { ordner: archiv.graph!.id });
    let older = await starte();
    for (let i = 0; i < 6; i += 1) await older.loadOlderPage(archiv.id);
    expect(da(/^Archiv/)).toHaveLength(300);
    // eine Lücke zwischen den vorhandenen: hinter der ältesten anzusetzen fände sie nie
    h().store.applyExternal((d) => void d.mails.splice(d.mails.findIndex((m) => m.subject === "Archiv 290"), 1));
    older = await starte();
    await older.loadOlderPage(archiv.id);
    expect(da(/^Archiv/)).toHaveLength(310);
    expect(await older.loadOlderPage(archiv.id)).toMatchObject({ added: 0, end: true });
  }, 60_000);
});
