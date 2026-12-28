// #309 Stück-Upload (interne Notiz upload-obergrenze-309): Wiederholungen begrenzt je Stück und insgesamt, mit
// Retry-After; vor dem Wiederholen der Stand der Sitzung (`nextExpectedRanges`), damit nach einer verlorenen Antwort
// nichts doppelt ankommt; kommt ein Anhang nicht durch, endet der Versand mit klarer Meldung statt zu hängen; dieselben
// Regeln für Stücke an SharePoint/OneDrive. Gegen den Graph-Mock, Fehler über `wrapFetch` an der uploadUrl.

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { placeTaskImage, type IncomingImage } from "../domain/task-images";
import { sendMail } from "../domain/mail-actions";
import { resetTransfers } from "../platform/transfers";
import { onAppLog } from "../platform/applog";
import type { ID, State, Task } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import * as exec from "./exec";
import type { Json } from "./mock/store";

type H = Awaited<ReturnType<typeof harness>>;
const FLORIAN = seed().people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";
const JANA = "jana.hoffmann@kerbler-vermessung.example";

afterAll(() => dumpRequests());
/** Wartezeit vor Wiederholungen im Test aus (fehlt vor #309 – die Rotprobe scheitert dann am Verhalten, nicht am Import) */
const wait = (exec as { uploadWait?: { scale: number } }).uploadWait;
let lines: string[] = [];
let untap: (() => void) | undefined;
beforeEach(() => {
  resetTransfers();
  lines = [];
  untap?.();
  untap = onAppLog((_l, text) => void (text.startsWith("[upload]") && lines.push(text)));
  if (wait) wait.scale = 0;
});
afterEach(() => void (wait && (wait.scale = 1)));

/** Aufruf an die uploadUrl des Mocks: Methode und Content-Range */
function chunkOf(input: RequestInfo | URL, init?: RequestInit): { put: boolean; from: number; to: number; total: number } | null {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes("/mock-upload/")) return null;
  const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(String((init?.headers as Record<string, string> | undefined)?.["content-range"] ?? ""));
  return { put: init?.method === "PUT", from: Number(range?.[1] ?? -1), to: Number(range?.[2] ?? -1), total: Number(range?.[3] ?? -1) };
}
async function resume(h: H) {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// ---------------------------------------------------------------- Mail (Outlook-Upload-Sitzung)

const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const text = "0123456789abcdef".repeat((7 * 1024 * 1024) / 16);
const big = { id: "att-7mb", name: "Plan.txt", mime: "text/plain", size: text.length, content: { type: "text" as const, text } };
const mailInput = (s: State, subject: string) => ({ mailboxId: ownBox(s).id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject, body: "Hallo Jana,\n\nanbei.", attachments: [big] });
const sendCalls = (h: H) => h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path));
const received = (h: H, subject: string) => [...h.mock.mailbox(JANA).messages.values()].filter((m) => m.subject === subject);

describe("Mailanhang in Stücken", () => {
  it("1. Stück gedrosselt (503, Retry-After): wiederholt, Mail geht raus, Protokollzeile ohne Namen", async () => {
    let n = 0;
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        // zweites Stück: einmal 503, dann durch (nur `sendChunks` wiederholt, der Transport nicht)
        if (c?.put && c.from > 0 && c.from < 4_000_000 && (n += 1) <= 1) return json(503, { error: { code: "serviceNotAvailable" } }, { "retry-after": "0" });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ validate: undefined, wrapFetch: wrap });
    await h.change((d) => void sendMail(d, mailInput(h.store.getState(), "Gedrosselt")));
    expect(sendCalls(h)).toHaveLength(1);
    const got = received(h, "Gedrosselt");
    expect(got).toHaveLength(1);
    expect(got[0]!._attachments).toHaveLength(1);
    expect(atob(got[0]!._attachments[0]._content)).toBe(text);
    expect(lines.some((l) => /^\[upload\] 3 Stücke, Wiederholungen 1, \d+ ms$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.join("\n")).not.toMatch(/Plan\.txt|mock-upload/);
  });

  it("1. Obergrenze: Stück bleibt gedrosselt – endet nach begrenzten Versuchen mit klarer Meldung", async () => {
    let puts = 0;
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        if (c?.put) puts += 1;
        if (c?.put && c.from > 0) return json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "0" });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ validate: undefined, wrapFetch: wrap });
    let id = "";
    await h.change((d) => void (id = sendMail(d, mailInput(h.store.getState(), "Dauerhaft gedrosselt"))));
    for (let i = 0; i < 3; i += 1) await h.sync.flush();
    expect(sendCalls(h)).toHaveLength(0);
    expect(h.sync.queue.ops.some((o) => o.kind === "mail.send")).toBe(false);
    expect(h.store.getState().mails.find((x) => x.id === id)!.sendError?.text).toBe("„Plan.txt“ ließ sich nicht hochladen.");
    // erstes Stück 1×, zweites: 4 Versuche (eine Wiederholungsebene)
    expect(puts).toBe(5);
    expect(lines.some((l) => /^\[upload\] 3 Stücke, Wiederholungen 3, \d+ ms, abgebrochen$/.test(l)), lines.join("\n")).toBe(true);
  });

  it("2./b) Antwort verloren, Stück kam an; Outlook beantwortet GET an die Sitzung mit 405: wie vor #309 neue Sitzung, ein Anhang, kein endgültiger Fehler", async () => {
    let lost = false;
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        if (c?.put && c.from > 0 && c.from < 4_000_000 && !lost) {
          lost = true;
          await f(input, init);
          throw new TypeError("Failed to fetch");
        }
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ validate: undefined, wrapFetch: wrap });
    let id = "";
    await h.change((d) => void (id = sendMail(d, mailInput(h.store.getState(), "Antwort verloren"))));
    await resume(h);
    expect(sendCalls(h)).toHaveLength(1);
    const got = received(h, "Antwort verloren");
    expect(got).toHaveLength(1);
    expect(got[0]!._attachments).toHaveLength(1);
    expect(atob(got[0]!._attachments[0]._content)).toBe(text);
    expect(h.store.getState().mails.find((x) => x.id === id)!.sendError).toBeUndefined();
    // erste Sitzung ohne Stand abgebrochen (neuer Versuch), zweite durch
    expect(lines.some((l) => /^\[upload\] 3 Stücke, Wiederholungen \d, \d+ ms, abgebrochen$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.some((l) => /^\[upload\] 3 Stücke, Wiederholungen 0, \d+ ms$/.test(l)), lines.join("\n")).toBe(true);
  });

  it("c) letztes Stück kam an, Antwort ging verloren: kein Doppel, kein Fehler – das Nachsehen am Entwurf findet den Anhang", async () => {
    let lost = false;
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        if (c?.put && c.to === c.total - 1 && !lost) {
          lost = true;
          await f(input, init);
          throw new TypeError("Failed to fetch");
        }
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ validate: undefined, wrapFetch: wrap });
    let id = "";
    await h.change((d) => void (id = sendMail(d, mailInput(h.store.getState(), "Letzte Antwort verloren"))));
    await resume(h);
    expect(sendCalls(h)).toHaveLength(1);
    const got = received(h, "Letzte Antwort verloren");
    expect(got).toHaveLength(1);
    expect(got[0]!._attachments).toHaveLength(1);
    expect(atob(got[0]!._attachments[0]._content)).toBe(text);
    expect(h.store.getState().mails.find((x) => x.id === id)!.sendError).toBeUndefined();
    // keine zweite Sitzung: der Anhang hing schon am Entwurf
    expect(h.mock.requests.filter((r) => r.method === "POST" && /attachments\/createUploadSession$/.test(r.path))).toHaveLength(1);
  });

  it("3. uploadUrl nicht erreichbar, Graph sonst erreichbar: Versand endet mit klarer Meldung statt ohne Ende zu warten", async () => {
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (chunkOf(input, init)) throw new TypeError("Failed to fetch");
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ validate: undefined, wrapFetch: wrap });
    let id = "";
    await h.change((d) => void (id = sendMail(d, mailInput(h.store.getState(), "Ohne Upload-Adresse"))));
    for (let i = 0; i < 3; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(sendCalls(h)).toHaveLength(0);
    expect(h.sync.queue.ops.some((o) => o.kind === "mail.send")).toBe(false);
    expect(h.sync.queue.ops.some((o) => o.paused === "offline")).toBe(false);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.sendError?.text).toBe("„Plan.txt“ ließ sich nicht hochladen.");
    expect(m.isDraft).toBe(true);
  });
});

// ---------------------------------------------------------------- SharePoint/OneDrive (Aufgabenbild über 4 MB, #308)

const desktop = { localSync: (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id)) };
const blobs = new Map<string, string>();
const blob = async (key: string) => blobs.get(key) ?? null;
async function image(seedText: string, size: number): Promise<IncomingImage> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seedText.charCodeAt(i % seedText.length)) & 0xff;
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `img-${sha.slice(0, 40)}`;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  blobs.set(key, btoa(bin));
  return { name: "image.png", mime: "image/png", size, sha, content: { type: "blob", key } };
}
async function newTask(h: H, title: string): Promise<Task> {
  await h.change((d) => void addTask(d, { projectId: P, title, assigneeIds: [d.me] }));
  await resume(h);
  return h.store.getState().tasks.find((x) => x.title === title)!;
}
function pngs(h: H): string[] {
  const out: string[] = [];
  for (const d of h.mock.tenant.drives.values()) for (const item of d.items.values()) if (/\.png$/i.test(item.name) && !(item as Json).deleted) out.push(item.name);
  return out.sort();
}

describe("4. Stücke an SharePoint/OneDrive: dieselben Regeln", () => {
  it("Stück gedrosselt (503, Retry-After): wiederholt, eine Datei, Protokollzeile", async () => {
    let n = 0;
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        if (c?.put && c.from > 1_000_000 && (n += 1) <= 1) return json(503, { error: { code: "serviceNotAvailable" } }, { "retry-after": "0" });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Gedrosseltes Foto");
    const img = await image("drossel", 5_000_000);
    await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    await resume(h);
    expect(pngs(h)).toEqual(["Gedrosseltes Foto 1.png"]);
    expect(lines.some((l) => /^\[upload\] 16 Stücke, Wiederholungen 1, \d+ ms$/.test(l)), lines.join("\n")).toBe(true);
  }, 120_000);

  it("letztes Stück kam an, Antwort ging verloren (auch die Nachfrage): nächster Versuch übernimmt die Datei – genau eine", async () => {
    const net = { cut: false };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const c = chunkOf(input, init);
        if (c && net.cut) throw new TypeError("Failed to fetch");
        if (c?.put && c.to === c.total - 1) {
          await f(input, init);
          net.cut = true;
          throw new TypeError("Failed to fetch");
        }
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Verlorene Antwort");
    const img = await image("verloren", 5_000_000);
    await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    await h.sync.flush();
    net.cut = false;
    await resume(h);
    expect(pngs(h)).toEqual(["Verlorene Antwort 1.png"]);
    const a = h.store.getState().tasks.find((x) => x.id === t.id)!.attachments![0]!;
    expect(h.store.getState().files.find((f) => f.id === a.fileId)!.graph?.id).toBeTruthy();
  }, 120_000);
});

