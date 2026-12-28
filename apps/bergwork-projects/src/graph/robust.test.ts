// Robustheit des ersten Abgleichs (0.1.8, „schwarzes Fenster nach der Anmeldung“): Mail nicht lesbar → trotzdem eigenes
// Postfach und keine Ausnahme in der Hülle; Mailordner einzeln fehlertolerant; erstes Mailfenster in Etappen;
// Zustand an genau ein Konto gebunden (lokal/Demo/anderes Konto → sichern und neu beginnen); approot-400.
// Die Zustände sind nachgebaut und anonymisiert (keine echten Kundendaten).

import { describe, expect, it, vi } from "vitest";
import type { State } from "../domain/types";
import { memoryKv, mockAuth } from "./auth";
import { emptyState } from "./map";
import { createMockGraph } from "./mock/server";
import { bindingProblem, startGraphSync } from "./sync";
import { harness, testStore } from "./testing";
import { personalMailboxId, shellReady } from "../domain/selectors";
import { computeDigest } from "../domain/digest-compute";
import { mailTabCount } from "../domain/mail-actions";

const account = (email: string, tenantId = "t-1") => ({ name: "X", email, tenantId, userId: `id-${email}`, scopes: [] });

/** Anmeldung über den Mock ohne Netz (wie testing.ts `harness`, aber mit eigenem Anfangszustand) */
async function syncOn(initial: State, mode: "demo" | "real", opts: { keep?: (r: string) => Promise<void> } = {}) {
  const mock = createMockGraph({});
  const store = testStore(initial);
  store.setMode(mode);
  const keep = vi.fn(opts.keep ?? (async () => undefined));
  const real = globalThis.fetch;
  const auth = mockAuth("https://graph.microsoft.com");
  const withFetch = async <T,>(fn: () => Promise<T>) => {
    globalThis.fetch = mock.fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = real;
    }
  };
  const sync = startGraphSync(
    { ...store, keepBeforeReset: keep },
    { auth: { ...auth, login: () => withFetch(() => auth.login()), token: (f) => withFetch(() => auth.token(f)), account: () => auth.account() }, kv: memoryKv(), fetch: mock.fetch, manual: true, firstMailWindowDays: 0 },
  );
  await sync.login();
  await sync.syncNow();
  return { mock, store, sync, keep };
}

/** Zustand aus dem lokalen Modus (0.1.3/0.1.4): Platzhalter-Person, lokales Postfach, lokale Ablage, `graph` ohne Konto */
function localModeState(): State {
  const s = emptyState();
  s.me = "u-local";
  s.people = [{ id: "u-local", name: "Platzhalter", initials: "P", email: "", title: "" } as State["people"][number]];
  s.mailboxes = [{ id: "mb-local", kind: "personal", name: "Lokal", address: "", ownerId: "u-local" }];
  s.fileRoots = [{ id: "root:personal:u-local", kind: "personal", ownerId: "u-local", label: "Platzhalter", location: "C:\\Users\\x\\OneDrive - Firma", localPaths: { dev: "C:\\Users\\x\\OneDrive - Firma" } } as State["fileRoots"][number]];
  s.graph = { pending: 0 };
  return s;
}

describe("Hülle ohne eigenes Postfach", () => {
  it("wirft nicht (Zustand ohne Postfach, wie bei gesperrtem Mailbereich)", () => {
    const s = emptyState();
    s.me = "u1";
    s.people = [{ id: "u1", name: "A", initials: "A", email: "a@x.example", title: "" } as State["people"][number]];
    expect(personalMailboxId(s)).toBe("");
    expect(() => mailTabCount(s, { scope: "personal", projectId: null })).not.toThrow();
    expect(() => computeDigest(s)).not.toThrow();
    // auch der leere Zustand direkt nach der Anmeldung (Speichern lief vorher in eine Ausnahme)
    expect(() => computeDigest(emptyState())).not.toThrow();
  });

  it("Mailbereich verweigert (403): erster Abgleich legt trotzdem das eigene Postfach an, Hülle bereit", async () => {
    const mock = createMockGraph({});
    mock.inject({ path: /^\/me\/mailFolders/, status: 403, times: 1000 });
    const h = await harness({ mock });
    const s = h.store.getState();
    expect(s.me).toBeTruthy();
    expect(personalMailboxId(s)).not.toBe("");
    expect(s.mails).toHaveLength(0);
    expect(() => computeDigest(s)).not.toThrow();
  });
});

describe("Mailordner einzeln fehlertolerant", () => {
  it("400 bei $expand im Delta: liest ohne weiter", async () => {
    const mock = createMockGraph({});
    mock.inject({ path: /messages\/delta.*expand/, status: 400, times: 1000 });
    const h = await harness({ mock });
    expect(h.store.getState().mails.length).toBeGreaterThan(5);
    expect(h.sync.status().limited).not.toContain("mail");
  });

  it("ein Ordner gestört: die anderen kommen trotzdem", async () => {
    const mock = createMockGraph({});
    const me = mock.seed.me;
    const sent = mock.folder(me, "sentitems");
    mock.inject({ path: new RegExp(`^/me/mailFolders/${sent.id}/messages/delta`), status: 403, times: 1000 });
    const h = await harness({ mock });
    const s = h.store.getState();
    const own = personalMailboxId(s);
    expect(s.mails.some((m) => m.mailboxId === own && m.folderId.endsWith(":inbox"))).toBe(true);
    expect(s.mails.some((m) => m.mailboxId === own && m.folderId.endsWith(":sent"))).toBe(false);
    expect(h.sync.status().limited).not.toContain("mail");
  });
});

describe("erstes Mailfenster in Etappen", () => {
  it("erst die letzten Wochen, beim nächsten Abgleich das ganze Fenster", async () => {
    const mock = createMockGraph({});
    const box = mock.mailbox(mock.seed.me);
    const inbox = mock.folder(mock.seed.me, "inbox");
    for (const days of [5, 50, 100]) {
      const id = `old-${days}`;
      box.messages.set(id, { id, conversationId: `c-${days}`, parentFolderId: inbox.id, subject: `vor ${days} Tagen`, body: { contentType: "text", content: "x" }, from: { emailAddress: { name: "A", address: "a@x.example" } }, toRecipients: [], ccRecipients: [], bccRecipients: [], receivedDateTime: new Date(Date.now() - days * 86_400_000).toISOString(), isRead: true, isDraft: false, flag: { flagStatus: "notFlagged" }, categories: [], hasAttachments: false, changeKey: "k", _attachments: [], _seq: 0 });
      box.log.push({ seq: 999_000 + days, folder: inbox.id, id, type: "upsert" });
    }
    const h = await harness({ mock, firstMailWindowDays: 30 });
    const subjects = () => h.store.getState().mails.map((m) => m.subject);
    expect(subjects()).toContain("vor 5 Tagen");
    expect(subjects()).not.toContain("vor 50 Tagen");
    await h.pull();
    expect(subjects()).toContain("vor 50 Tagen");
    expect(subjects()).toContain("vor 100 Tagen");
    // danach wieder normales Delta
    h.mock.clearRequests();
    await h.pull();
    expect(h.mock.requests.some((r) => /messages\/delta.*\$deltatoken/i.test(r.path))).toBe(true);
  });
});

describe("Zustand gehört genau einem Konto", () => {
  it("erkennt Demo, lokalen Modus, anderes Konto/Mandanten und andere Person", () => {
    const s = emptyState();
    expect(bindingProblem(s, "demo", account("a@x.example"))).toBe("aus-demo");
    expect(bindingProblem(localModeState(), "real", account("a@x.example"))).toBe("ohne-konto");
    const bound = { ...emptyState(), graph: { pending: 0, account: { name: "A", email: "A@x.example", tenantId: "t-1" } } } as State;
    expect(bindingProblem(bound, "real", account("a@x.example"))).toBeNull();
    expect(bindingProblem(bound, "real", account("admin@x.example"))).toBe("anderes-konto");
    expect(bindingProblem(bound, "real", account("a@x.example", "t-2"))).toBe("anderer-mandant");
    const otherMe = { ...bound, me: "p", people: [{ id: "p", name: "B", initials: "B", email: "b@x.example", title: "" }] } as State;
    expect(bindingProblem(otherMe, "real", account("a@x.example"))).toBe("andere-person");
  });

  it("lokaler Modus → Konto: sichern, neu beginnen, echter Nutzer wird `me`, nichts vom Platzhalter bleibt", async () => {
    const { store, keep, mock } = await syncOn(localModeState(), "real");
    const s = store.getState();
    expect(keep).toHaveBeenCalledWith("ohne-konto", undefined);
    expect(s.me).not.toBe("u-local");
    expect(s.people.some((p) => p.id === "u-local")).toBe(false);
    expect(s.people.find((p) => p.id === s.me)?.email.toLowerCase()).toBe(mock.seed.me.toLowerCase());
    expect(s.mailboxes.some((m) => m.id === "mb-local")).toBe(false);
    expect(s.fileRoots.some((r) => r.ownerId === "u-local")).toBe(false);
    expect(shellReady(s)).toBe(true);
    // der alte lokale Outlook-Ordner wurde nicht über das neue Konto angelegt
    expect(mock.allRequests().some((r) => r.method === "POST" && /mailFolders/.test(r.path) && JSON.stringify(r.body ?? "").includes("Projekte"))).toBe(false);
  });

  it("Konto A → Admin B → Konto A: jeder Wechsel beginnt neu, Warteschlange des anderen Kontos wird nicht abgearbeitet", async () => {
    const { store, sync, keep } = await syncOn(emptyState(), "demo");
    const a = store.getState().graph!.account!;
    expect(keep).toHaveBeenCalledWith("aus-demo", undefined);
    // ausstehende Änderung von A (noch nicht übertragen)
    store.mutate("Test", (d) => void (d.projects[0]!.name = "geändert von A"));
    await new Promise((r) => setTimeout(r, 300));
    expect(sync.queue.size).toBeGreaterThan(0);
    // der Admin meldet sich für die Freigabe am selben Gerät an
    await sync.adopt(account("admin@x.example", a.tenantId));
    // gesichert für das Konto, dem der Stand gehört (Mandant + Objekt-ID)
    expect(keep).toHaveBeenLastCalledWith("anderes-konto", `${a.tenantId}:${a.userId}`.toLowerCase());
    expect(sync.queue.size).toBe(0);
    expect(store.getState().projects.some((p) => p.name === "geändert von A")).toBe(false);
    // und wieder A
    await sync.adopt({ ...account(a.email, a.tenantId), name: a.name, userId: a.userId! });
    expect(keep).toHaveBeenLastCalledWith("anderes-konto", `${a.tenantId}:id-admin@x.example`.toLowerCase());
    expect(keep).toHaveBeenCalledTimes(3);
  });

  it("Abbruch mitten im ersten Abgleich: mit Konto, aber ohne lastSync → Verbindungsseite statt halber Hülle", () => {
    const s = emptyState();
    s.me = "u1";
    s.people = [{ id: "u1", name: "A", initials: "A", email: "a@x.example", title: "" } as State["people"][number]];
    s.graph = { pending: 0, account: { name: "A", email: "a@x.example", tenantId: "t" } };
    expect(shellReady(s)).toBe(false);
    s.graph.lastSync = new Date().toISOString();
    expect(shellReady(s)).toBe(true);
    // Demo/lokal (ohne Konto) wie bisher
    expect(shellReady({ ...s, graph: undefined })).toBe(true);
  });
});

describe("App-Ordner lehnt ab (400 invalidRequest)", () => {
  it("persönliche Datei landet im Ersatzordner, der Abgleich bleibt ohne Konflikt", async () => {
    const mock = createMockGraph({});
    mock.inject({ method: "PUT", path: /special\/approot/, status: 400, times: 1000, body: { error: { code: "invalidRequest", message: "Invalid request" } } });
    const h = await harness({ mock });
    await h.change((d) => {
      const ps = (d.personalSetup ??= {});
      ps[d.me] = { ...(ps[d.me] ?? {}), tipsOff: true } as never;
    });
    const puts = mock.allRequests().filter((r) => r.method === "PUT" && /einstellungen\.json/.test(r.path));
    expect(puts.some((r) => /root:\/Apps\/bergwork%20Projects\/einstellungen\.json|root:\/Apps\/bergwork Projects\/einstellungen\.json/.test(r.path) && r.status < 300)).toBe(true);
    expect(h.store.getState().sync.some((x) => /Konflikt|conflict/i.test(x.text) && /einstellungen/.test(x.text))).toBe(false);
  });
});
