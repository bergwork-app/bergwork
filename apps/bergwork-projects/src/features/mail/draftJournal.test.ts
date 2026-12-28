// Mail-Entwurf speichert sich selbst (M7, Rückmeldung 22.11.2026: ebenfalls umsetzen): nach der Tipp-Pause lokal sofort
// und als Outlook-Entwurf; übersteht Absturz und Schließen eines Projektfensters. Plattform mit Journal im Speicher wie
// features/automations/absturz.test.ts, Neustart = Module frisch, Start aus Schnappschuss + Journal; localStorage
// (gemeinsam für alle Fenster) als Map, die den Neustart übersteht.

import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateJournal } from "../../platform/types";

const mem = vi.hoisted(() => ({ snap: null as string | null, lines: [] as string[], bootRaw: null as string | null, bootLines: null as string[] | null, local: new Map<string, string>() }));

vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
  const journal: StateJournal = {
    loadSnapshot: async () => mem.snap,
    load: async () => [...mem.lines],
    append: async (ls) => void mem.lines.push(...ls),
    snapshot: async (parts, seq) => {
      mem.snap = parts.join("");
      mem.lines = mem.lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
    },
    clear: async () => {
      mem.snap = null;
      mem.lines = [];
    },
  };
  const platform = { ...actual.platform, kind: "tauri" as const, caps: { localFiles: false, windowControls: false, reveal: false, mobile: false }, journal, loadState: async () => null, saveState: async () => undefined, files: undefined };
  return {
    ...actual,
    platform,
    takeBootState: () => {
      const raw = mem.bootRaw;
      mem.bootRaw = null;
      return raw;
    },
    takeBootJournal: () => {
      const lines = mem.bootLines;
      mem.bootLines = null;
      return lines;
    },
  };
});

const boot = async () => ({ store: await import("../../store/store"), dj: await import("./draftJournal"), sel: await import("../../domain/selectors") });

/** Neustart nach einem Absturz: frische Module, Zustand aus Schnappschuss + Journal */
async function restart() {
  mem.bootRaw = mem.snap;
  mem.bootLines = [...mem.lines];
  vi.resetModules();
  return boot();
}

beforeEach(() => {
  mem.snap = null;
  mem.lines = [];
  mem.local.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.local.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.local.set(k, v),
    removeItem: (k: string) => void mem.local.delete(k),
  });
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

async function started() {
  const b = await boot();
  // nach resetModules kommen die Beispieldaten asynchron: darauf warten, sonst ist der Zustand noch leer
  await b.store.startDemo();
  await b.store.flush();
  const s = b.store.getState();
  const draft = { mailboxId: b.sel.personalMailboxId(s), to: [{ name: "Kunde", email: "kunde@example.org" }], cc: [], bcc: [], subject: "Angebot Vermessung", body: "Sehr geehrte Damen und Herren,\n\nwie besprochen", attachments: [] };
  return { ...b, draft };
}

describe("Mail-Entwurf übersteht einen Absturz", () => {
  it("Tipp-Pause gespeichert, Absturz vor dem regulären Speichern → nach dem Neustart in „Entwürfe“", async () => {
    let { store, dj, draft } = await started();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    let id = "";
    try {
      id = dj.saveDraftNow("k1", draft);
      for (let i = 0; i < 50; i++) await null;
      // ohne Takt kein reguläres Speichern: nur das Journal des Zustands und das lokale Journal haben ihn
      expect(mem.lines.some((l) => l.includes("Angebot Vermessung"))).toBe(true);
      expect(dj.readJournal().k1?.draft.id).toBe(id);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
    ({ store, dj } = await restart());
    const m = store.getState().mails.find((x) => x.id === id);
    expect(m?.isDraft).toBe(true);
    expect(m?.body).toContain("wie besprochen");
    // der Zustand hat ihn schon: nichts wiederherzustellen, der Eintrag ist danach weg
    expect(dj.recoverDrafts()).toBe(0);
    expect(dj.readJournal()).toEqual({});
  });

  it("Zustand verlor die letzte Pause (Projektfenster zu, Absturz) → das lokale Journal holt den Entwurf zurück, genau einmal", async () => {
    let { store, dj, draft } = await started();
    const id = dj.saveDraftNow("k1", draft);
    await store.flush();
    // weitergetippt, lokal gesichert – die Änderung erreichte das Hauptfenster nicht mehr
    dj.journalPut("k1", { ...draft, id, body: `${draft.body} und vereinbart, anbei das Angebot.` }, new Date(Date.now() + 1000));
    // neuer Entwurf im Projektfenster, nie im Zustand angekommen
    dj.journalPut("k2", { ...draft, id: "m-nie-angekommen", subject: "Rückfrage Grenzpunkte" }, new Date());
    ({ store, dj } = await restart());
    expect(store.getState().mails.find((x) => x.id === id)?.body).not.toContain("vereinbart");
    expect(dj.recoverDrafts()).toBe(2);
    const s = store.getState();
    expect(s.mails.find((x) => x.id === id)?.body).toContain("vereinbart");
    const fresh = s.mails.find((x) => x.id === "m-nie-angekommen");
    expect(fresh?.isDraft).toBe(true);
    expect(fresh?.subject).toBe("Rückfrage Grenzpunkte");
    expect(fresh?.folderId).toBe(`${draft.mailboxId}:drafts`);
    await store.flush();
    await vi.waitFor(() => expect(dj.readJournal()).toEqual({}));
    // noch einmal: nichts mehr, kein Doppel
    expect(dj.recoverDrafts()).toBe(0);
    expect(store.getState().mails.filter((x) => x.subject === "Rückfrage Grenzpunkte")).toHaveLength(1);
  });

  it("nur die Formatierung fehlt im Zustand: auch das kommt zurück (#423)", async () => {
    let { store, dj, draft } = await started();
    const id = dj.saveDraftNow("k1", { ...draft, html: "<p>Guten Tag</p>" });
    await store.flush();
    dj.journalPut("k1", { ...draft, id, html: "<p><b>Guten Tag</b></p>" }, new Date(Date.now() + 1000));
    ({ store, dj } = await restart());
    expect(dj.recoverDrafts()).toBe(1);
    expect(store.getState().mails.find((x) => x.id === id)?.html).toBe("<p><b>Guten Tag</b></p>");
  });

  it("gesendet, im Zustand neuer oder fremdes Konto: nichts zurückholen", async () => {
    const { store, dj, draft } = await started();
    const sent = dj.saveDraftNow("gesendet", draft);
    store.mutate("senden", (s) => {
      const m = s.mails.find((x) => x.id === sent)!;
      m.isDraft = false;
      m.folderId = `${draft.mailboxId}:sent`;
    });
    const older = dj.saveDraftNow("aelter", { ...draft, subject: "älter" }, undefined, new Date(Date.now() - 60_000));
    store.mutate("in Outlook weitergeschrieben", (s) => {
      const m = s.mails.find((x) => x.id === older)!;
      m.body = "neuer aus Outlook";
      m.date = new Date().toISOString();
    });
    dj.journalPut("fremd", { ...draft, subject: "anderes Konto" }, new Date());
    const j = dj.readJournal();
    j.fremd!.me = "jemand-anderes";
    localStorage.setItem("bw.mail.draftJournal", JSON.stringify(j));
    const before = store.getState();
    expect(dj.recoverDrafts()).toBe(0);
    expect(store.getState()).toBe(before);
    expect(Object.keys(dj.readJournal())).toEqual(["fremd"]);
  });

  it("Projektfenster schließt: das Hauptfenster holt nur fremde Einträge (seine eigenen Composer sind offen)", async () => {
    const { dj, draft } = await started();
    dj.journalPut("haupt", { ...draft, subject: "im Hauptfenster offen" }, new Date());
    dj.journalPut("fenster", { ...draft, subject: "aus dem Projektfenster" }, new Date());
    const j = dj.readJournal();
    j.fenster!.owner = "p-sonnenhain";
    localStorage.setItem("bw.mail.draftJournal", JSON.stringify(j));
    expect(dj.recoverDrafts({ skipOwner: "main" })).toBe(1);
    expect(Object.keys(dj.readJournal())).toContain("haupt");
  });

  it("Fenster schließt: nur seine Einträge zurückholen, nicht die anderer offener Fenster (Ich/Unternehmen eigenes Fenster)", async () => {
    const { dj, draft } = await started();
    expect(dj.journalOwner(null, null)).toBe("main");
    expect(dj.journalOwner("p-sonnenhain", null)).toBe("p-sonnenhain");
    expect(dj.journalOwner(null, "personal")).toBe("bereich:personal");
    dj.journalPut("ich", { ...draft, subject: "aus dem Fenster Ich" }, new Date());
    dj.journalPut("projekt", { ...draft, subject: "im Projektfenster noch offen" }, new Date());
    const j = dj.readJournal();
    j.ich!.owner = "bereich:personal";
    j.projekt!.owner = "p-sonnenhain";
    localStorage.setItem("bw.mail.draftJournal", JSON.stringify(j));
    expect(dj.recoverDrafts({ onlyOwner: "bereich:personal" })).toBe(1);
    // erledigte Einträge fallen erst nach dem Speichern weg (persistNow)
    await vi.waitFor(() => expect(Object.keys(dj.readJournal())).toEqual(["projekt"]));
  });
});
