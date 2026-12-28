// Feldfehler #308 an #300 (Rückmeldung 04.12.2026, 0.1.67, Windows): Auf dem Desktop synchronisiert der OneDrive-Client die
// Projektablage. Das eingefügte Bild landete nur im Sync-Ordner, der Planner-Verweis wartete auf die SharePoint-Adresse
// („wartet auf Planner · noch nicht in OneDrive/SharePoint“), die Vorschau zeigte ein Datei-Symbol. Jetzt: Bilder für
// Aufgaben gehen sofort über Graph in den Projektordner der Bibliothek (Upload-Sitzung, Fortschritt in Bytes), der
// Verweis folgt im selben Abgleich; der OneDrive-Client holt die Datei danach selbst herunter.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { markCloudFirst, placeTaskImage, type IncomingImage } from "../domain/task-images";
import { attachFilesToTask } from "../domain/dnd";
import { createFile, projectRootId, restoreNodes, trashNodes } from "../domain/files";
import { removeAttachment } from "../domain/tasks-planner";
import { allowDelete } from "../domain/delete-guard";
import { mergeScan } from "../platform/localfs";
import { getTransfers, resetTransfers } from "../platform/transfers";
import { getHinweise } from "../platform/hinweise";
import { onAppLog } from "../platform/applog";
import type { ID, State, Task } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { refUrl } from "./task-attachments";
import { drivePath, putFile, type Json } from "./mock/store";

const FLORIAN = seed().people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";
type H = Awaited<ReturnType<typeof harness>>;

afterAll(() => dumpRequests());
/** Protokollzeilen „[aufgabe-bild] …“ (Beleg gegen echtes Microsoft 365 im Diagnose-ZIP) */
let lines: string[] = [];
let untap: (() => void) | undefined;
beforeEach(() => {
  resetTransfers();
  lines = [];
  untap?.();
  untap = onAppLog((_l, text) => void (text.startsWith("[aufgabe-bild]") && lines.push(text)));
});

/** Desktop: der OneDrive-Client synchronisiert die Projektablagen (lokal zuerst, graph/boot.ts `onlineRoots` leer) */
const desktop = { localSync: (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id)) };

const blobs = new Map<string, string>();
const blob = async (key: string) => blobs.get(key) ?? null;

/** Bildschirmfoto, ~700 kB (mehrere Stücke der Upload-Sitzung) */
async function image(seedText: string, size = 700_000): Promise<IncomingImage> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seedText.charCodeAt(i % seedText.length)) & 0xff;
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `img-${sha.slice(0, 40)}`;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  blobs.set(key, btoa(bin));
  return { name: "image.png", mime: "image/png", size, sha, content: { type: "blob", key } };
}

const flushAll = async (h: H) => {
  for (let i = 0; i < 10 && h.sync.queue.size; i += 1) await h.sync.flush();
};
async function resume(h: H) {
  for (let i = 0; i < 5 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

async function newTask(h: H, title: string): Promise<Task> {
  await h.change((d) => void addTask(d, { projectId: P, title, assigneeIds: [d.me] }));
  await flushAll(h);
  return h.store.getState().tasks.find((x) => x.title === title)!;
}

function pngs(h: H): string[] {
  const out: string[] = [];
  for (const d of h.mock.tenant.drives.values())
    for (const item of d.items.values()) {
      if (!/\.png$/i.test(item.name) || (item as Json).deleted) continue;
      const parts: string[] = [];
      let cur: typeof item | undefined = item;
      while (cur?.parentId) {
        parts.unshift(cur.name);
        cur = d.items.get(cur.parentId);
      }
      out.push(parts.join("/"));
    }
  return out.sort();
}
const refs = (h: H, t: Task) => Object.entries(((h.mock.tenant.details.get(t.graph!.id) as Json).references ?? {}) as Json).filter(([, v]) => v).map(([k]) => refUrl(k));
const att = (h: H, t: Task) => h.store.getState().tasks.find((x) => x.id === t.id)!.attachments![0]!;
const hints = (t: Task) => getHinweise().filter((x) => x.key.startsWith(`anhang:${t.id}`));
const writes = (h: H) => h.mock.allRequests().filter((r) => r.method !== "GET").map((r) => `${r.method} ${decodeURIComponent(r.path)}`);

describe("Desktop mit synchronisierter Projektablage: Bild sofort über Graph, Verweis ohne Warten auf den Sync", () => {
  it("Einfügen → Upload-Sitzung in den Projektordner, dann Planner-Verweis; keine Warnung, Fortschritt in Bytes", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Neuer Teilungsentwurf erstellen");
    const img = await image("teilung");
    await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    // kein Sync-Ordner, kein Warten: ein Abgleich genügt
    await flushAll(h);
    expect(pngs(h), JSON.stringify(writes(h).slice(-6))).toEqual([expect.stringMatching(/Eingang\/Neuer Teilungsentwurf erstellen 1\.png$/)]);
    // klein (unter 4 MB): ein einfacher PUT an Graph, keine Upload-Sitzung, kein Content-Range (FUND 127)
    expect(writes(h).some((w) => /^PUT .*Neuer Teilungsentwurf erstellen 1\.png:\/content\?@microsoft\.graph\.conflictBehavior=fail$/.test(w))).toBe(true);
    expect(writes(h).some((w) => /createUploadSession/.test(w))).toBe(false);
    expect(h.mock.allRequests().some((r) => r.path.includes("/mock-upload/"))).toBe(false);
    expect(refs(h, t)).toHaveLength(1);
    expect(att(h, t)).toMatchObject({ inM365: true });
    expect(att(h, t).error).toBeUndefined();
    expect(hints(t)).toEqual([]);
    // die Datei kennt ihre Adresse in SharePoint; lokal schreibt die App nichts (der OneDrive-Client holt sie)
    const file = h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    expect(file.graph?.webUrl).toBeTruthy();
    expect(file.cloudFirst).toBe(true);
    // Fortschritt in Bytes an der Datei, still in der Übertragungsliste, fertig
    const tr = getTransfers().find((x) => x.nodeId === file.id)!;
    expect(tr).toMatchObject({ kind: "upload", state: "done", quiet: true, loaded: img.size, total: img.size });
    // Protokoll: Weg, Dauer, Verweis – ohne Namen
    expect(lines.some((l) => /^\[aufgabe-bild\] hochgeladen \(graph\) #[0-9a-f]{6} 684 kB in \d+ ms, ein PUT$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.some((l) => /^\[aufgabe-bild\] verweis gesetzt \(planner\) #[0-9a-f]{6} nach \d+ ms$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.join("\n")).not.toMatch(/Teilungsentwurf|\.png/);
    expect(h.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("429 bzw. offline: wartet in der Warteschlange ohne Warnung, danach eine Datei und ein Verweis", async () => {
    const net = { mode: "ok" as "ok" | "429" | "off" };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        if (net.mode === "off") throw new TypeError("Failed to fetch");
        if (net.mode === "429" && /\.png:\/(createUploadSession|content)/.test(url)) return new Response(JSON.stringify({ error: { code: "TooManyRequests" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Gedrosselt");
    net.mode = "429";
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    expect(pngs(h)).toEqual([]);
    expect(hints(t)).toEqual([]);
    expect(att(h, t).error).toBeUndefined();
    expect(lines.some((l) => /hochladen \(graph\) später erneut #[0-9a-f]{6} HTTP 429/.test(l)), lines.join("\n")).toBe(true);
    net.mode = "off";
    await h.sync.flush();
    expect(hints(t)).toEqual([]);
    net.mode = "ok";
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);
    expect(hints(t)).toEqual([]);
  }, 60_000);

  it("endgültig abgelehnt (403): Fehler in Übertragungsliste und Hinweis, Datei kommt auf die Platte; OneDrive lädt hoch → „Erneut versuchen“ übernimmt sie ohne zweiten Upload", async () => {
    const block = { on: true };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        if (block.on && /\.png:\/(createUploadSession|content)/.test(url)) return new Response(JSON.stringify({ error: { code: "accessDenied" } }), { status: 403, headers: { "content-type": "application/json" } });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Ohne Rechte");
    const img = await image("rechte");
    await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    await flushAll(h);
    expect(getTransfers().find((x) => x.name === "Ohne Rechte 1.png")).toMatchObject({ state: "error" });
    expect(lines.some((l) => /^\[aufgabe-bild\] hochladen \(graph\) fehlgeschlagen #[0-9a-f]{6} HTTP 403 nach \d+ ms$/.test(l)), lines.join("\n")).toBe(true);
    const hint = getHinweise().find((x) => x.bereich === "dateien");
    expect(hint?.erneut).toBeTypeOf("function");
    // hängt nicht nur im Gerätespeicher: auf die Platte in den Eingangsordner (platform/localfs `planOps`, cloudFailed)
    const file = h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    expect(file).toMatchObject({ cloudFirst: true, cloudFailed: true });
    expect(file.graph).toBeUndefined();
    // der OneDrive-Client lädt sie aus dem Sync-Ordner hoch (mit seinen Rechten bzw. nach Freigabe)
    const root = h.store.getState().fileRoots.find((r) => r.id === file.rootId)!;
    const folderName = root.storage!.path.split("/").filter(Boolean).pop()!;
    for (const d of h.mock.tenant.drives.values())
      for (const item of [...d.items.values()])
        if (item.folder && item.name === folderName) putFile(d, drivePath(d, item.id, "Eingang", true)!.id, file.name, btoa("png"), "image/png");
    block.on = false;
    const sessions = () => writes(h).filter((w) => /\.png:\/(createUploadSession|content)/.test(w)).length;
    const before = sessions();
    hint!.erneut!();
    await resume(h);
    expect(sessions()).toBe(before);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);
    expect(h.store.getState().files.find((f) => f.id === file.id)!.graph?.webUrl).toBeTruthy();
  }, 60_000);
});

describe("FUND 127: kleine Dateien ohne Upload-Sitzung, uploadUrl nicht erreichbar", () => {
  it("große Datei (über 4 MB): Upload-Sitzung in Stücken, Fortschritt in Bytes", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Grosses Foto");
    const big = await image("gross", 5_000_000);
    await h.change((d) => void placeTaskImage(d, t.id, big, "paste", "Bild"));
    await flushAll(h);
    expect(writes(h).some((w) => /Grosses Foto 1\.png:\/createUploadSession$/.test(w))).toBe(true);
    expect(refs(h, t)).toHaveLength(1);
    expect(lines.some((l) => /hochgeladen \(graph\) #[0-9a-f]{6} 4883 kB in \d+ ms, 16 Stücke$/.test(l)), lines.join("\n")).toBe(true);
  }, 60_000);

  it("uploadUrl dauerhaft nicht erreichbar, Graph sonst ok: nach drei Versuchen endgültig – Datei auf die Platte, Hinweis, keine weiteren Anfragen", async () => {
    const tried = { n: 0 };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/mock-upload/")) {
          tried.n += 1;
          throw new TypeError("Failed to fetch");
        }
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Ohne Upload-Adresse");
    const big = await image("cors", 5_000_000);
    await h.change((d) => void placeTaskImage(d, t.id, big, "paste", "Bild"));
    const file = () => h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    for (let i = 0; i < 8 && h.sync.queue.ops.some((o) => o.kind === "file.upload"); i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    // nie „offline“ ohne Ende: der Abgleich lief weiter, der Upload ist nach drei Versuchen endgültig gescheitert
    expect(h.sync.queue.ops.some((o) => o.kind === "file.upload")).toBe(false);
    expect(h.sync.queue.ops.some((o) => o.paused === "offline")).toBe(false);
    expect(file()).toMatchObject({ cloudFirst: true, cloudFailed: true });
    expect(writes(h).filter((w) => /createUploadSession$/.test(w))).toHaveLength(3);
    expect(getHinweise().find((x) => x.bereich === "dateien")?.erneut).toBeTypeOf("function");
    expect(getTransfers().find((x) => x.nodeId === file().id)).toMatchObject({ state: "error" });
    expect(lines.some((l) => /hochladen \(graph\) fehlgeschlagen #[0-9a-f]{6} HTTP offline/.test(l)), lines.join("\n")).toBe(true);
    // keine weiteren Anfragen
    const n = tried.n;
    const sessions = writes(h).filter((w) => /createUploadSession$/.test(w)).length;
    for (let i = 0; i < 3; i += 1) await h.sync.flush();
    expect(tried.n).toBe(n);
    expect(writes(h).filter((w) => /createUploadSession$/.test(w)).length).toBe(sessions);
  }, 120_000);
});

describe("Wache 10:13: einfacher PUT endet mit Status 0 (langsame Leitung), Graph sonst erreichbar", () => {
  it("dreimal Status 0 → endgültig: cloudFailed, Plattenweg, Hinweis, keine weitere Anfrage, keine Offline-Pause", async () => {
    const puts = { n: 0 };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        if (init?.method === "PUT" && /\.png:\/content/.test(url)) {
          puts.n += 1;
          throw new TypeError("Failed to fetch");
        }
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Langsame Leitung");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    const file = () => h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    for (let i = 0; i < 8 && h.sync.queue.ops.some((o) => o.kind === "file.upload"); i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(puts.n).toBe(3);
    expect(h.sync.queue.ops.some((o) => o.kind === "file.upload")).toBe(false);
    expect(h.sync.queue.ops.some((o) => o.paused === "offline")).toBe(false);
    expect(file()).toMatchObject({ cloudFirst: true, cloudFailed: true });
    expect(getHinweise().find((x) => x.bereich === "dateien")?.erneut).toBeTypeOf("function");
    expect(lines.some((l) => /hochladen \(graph\) fehlgeschlagen #[0-9a-f]{6} HTTP offline \(Upload nicht angekommen, 3\/3\)/.test(l)), lines.join("\n")).toBe(true);
    for (let i = 0; i < 3; i += 1) await h.sync.flush();
    expect(puts.n).toBe(3);
  }, 120_000);

  it("wirklich offline (Graph antwortet auch sonst nicht): zählt nicht, die Warteschlange pausiert wie bei jedem Schreibvorgang", async () => {
    const net = { off: false };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (net.off) throw new TypeError("Failed to fetch");
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Funkloch");
    net.off = true;
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    for (let i = 0; i < 5; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    const file = h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    expect(file.cloudFailed).toBeUndefined();
    expect(file.cloudChunkFails).toBeUndefined();
    net.off = false;
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);
  }, 120_000);
});

describe("Wache 08:43: Löschen nach dem Upload, Obergrenze beim Nachsehen", () => {
  it("Bild eingefügt, hochgeladen, sofort gelöscht (OneDrive hat es noch nicht gebracht): weg in Microsoft 365, taucht nach dem Sync nicht wieder auf", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Gleich wieder weg");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    await flushAll(h);
    expect(pngs(h)).toHaveLength(1);
    const file = h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    expect(file).toMatchObject({ cloudFirst: true });
    expect(file.graph?.id).toBeTruthy();
    // im Dateien-Reiter gelöscht (Lösch-Bremse freigegeben wie dort)
    allowDelete([file.id]);
    await h.change((d) => trashNodes(d, [file.id]));
    await flushAll(h);
    expect(pngs(h), JSON.stringify(writes(h).slice(-4))).toEqual([]);
    expect(writes(h).some((w) => w.startsWith("DELETE /drives/") && w.endsWith(file.graph!.id))).toBe(true);
    // OneDrive-Sync: Abgleich mit Microsoft 365 und Einlesen der (leeren) Platte bringen sie nicht zurück
    await h.pull();
    const s = structuredClone(h.store.getState());
    mergeScan(s, file.rootId, [], { known: new Set(), by: s.me });
    expect(s.files.filter((f) => f.name === file.name && !f.trashedAt)).toEqual([]);
    expect(h.store.getState().files.filter((f) => f.name === file.name && !f.trashedAt)).toEqual([]);
  }, 60_000);

  it("nach endgültigem Fehler „Erneut versuchen“, OneDrive lädt nie hoch (403): höchstens 10 Nachfragen mit wachsendem Abstand, dann Fehler mit „Erneut versuchen“ und Ruhe", async () => {
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        if (/\.png:\/(createUploadSession|content)/.test(url)) return new Response(JSON.stringify({ error: { code: "accessDenied" } }), { status: 403, headers: { "content-type": "application/json" } });
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop, wrapFetch: wrap });
    const t = await newTask(h, "Keine Rechte");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    await flushAll(h);
    const file = h.store.getState().files.find((f) => f.id === att(h, t).fileId)!;
    expect(file.cloudFailed).toBe(true);
    getHinweise().find((x) => x.bereich === "dateien")!.erneut!();
    const looks = () => h.mock.allRequests().filter((r) => r.method === "GET" && decodeURIComponent(r.path).includes(`${file.name}?`)).length;
    const gaps: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const op = h.sync.queue.ops.find((o) => o.kind === "file.upload" && o.ref === file.id);
      if (!op) break;
      if (op.nextAt) gaps.push(op.nextAt - Date.now());
      op.nextAt = 0;
      await h.sync.flush();
    }
    expect(looks()).toBe(10);
    // wachsender Abstand
    expect(gaps.length).toBeGreaterThanOrEqual(5);
    expect(gaps[4]!).toBeGreaterThan(gaps[1]!);
    // endgültig: Hinweis mit „Erneut versuchen“, kein Auftrag mehr, keine weitere Anfrage
    expect(h.sync.queue.ops.some((o) => o.kind === "file.upload" && o.ref === file.id)).toBe(false);
    expect(getHinweise().find((x) => x.bereich === "dateien")?.erneut).toBeTypeOf("function");
    for (let i = 0; i < 3; i += 1) await h.sync.flush();
    expect(looks()).toBe(10);
  }, 60_000);
});

describe("Wache 09:13: zurückholen, X am Bild", () => {
  it("einfügen, hochladen, löschen, zurückholen (Rückgängig/Papierkorb der App): Datei wieder in Microsoft 365, Verweis gültig", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Zurueckholen");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    await flushAll(h);
    const id = att(h, t).fileId!;
    allowDelete([id]);
    await h.change((d) => trashNodes(d, [id]));
    await flushAll(h);
    expect(pngs(h)).toEqual([]);
    await h.change((d) => restoreNodes(d, [id]));
    await resume(h);
    const file = h.store.getState().files.find((f) => f.id === id)!;
    expect(file.trashedAt).toBeUndefined();
    expect(pngs(h), JSON.stringify(writes(h).slice(-5))).toHaveLength(1);
    expect(file.graph?.webUrl).toBeTruthy();
    // Verweis zeigt auf die Datei, die jetzt in Microsoft 365 liegt
    const url = refs(h, t);
    expect(url).toHaveLength(1);
    expect(decodeURIComponent(url[0]!)).toBe(decodeURIComponent(file.graph!.webUrl!));
    expect(att(h, t).error).toBeUndefined();
  }, 60_000);

  it("sofort zurückgeholt, bevor das Löschen lief: kein Löschen in Microsoft 365, Datei und Verweis bleiben", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Gleich zurueck");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    await flushAll(h);
    const id = att(h, t).fileId!;
    allowDelete([id]);
    h.store.mutate("weg", (d: State) => trashNodes(d, [id]));
    h.store.mutate("zurück", (d: State) => restoreNodes(d, [id]));
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);
    expect(h.store.getState().files.find((f) => f.id === id)!.graph?.webUrl).toBeTruthy();
  }, 60_000);

  it("X am Vorschaubild entfernt nur den Verweis (wie in Planner): Bild weg an der Aufgabe und in Planner, Datei bleibt im Eingangsordner", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Nur Verweis");
    await h.change((d) => void placeTaskImage(d, t.id, img429, "paste", "Bild"));
    await flushAll(h);
    const a = att(h, t);
    // wie features/tasks/TaskImages.tsx (X am Vorschaubild)
    await h.change((d) => removeAttachment(d, t.id, a.id));
    await flushAll(h);
    await h.pull();
    await flushAll(h);
    expect(refs(h, t)).toEqual([]);
    expect(h.store.getState().tasks.find((x) => x.id === t.id)!.attachments ?? []).toEqual([]);
    // die Datei selbst bleibt (in Microsoft 365 und in der App)
    expect(pngs(h)).toHaveLength(1);
    expect(h.store.getState().files.find((f) => f.id === a.fileId && !f.trashedAt)).toBeTruthy();
  }, 60_000);
});

describe("andere Anhänge, die die App selbst ablegt (#308 Punkt 4)", () => {
  it("aus dem Explorer bzw. als Mailanhang auf die Aufgabe gezogen: ebenso direkt über Graph, Verweis ohne Warnung", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...desktop });
    const t = await newTask(h, "Aufmaß prüfen");
    blobs.set("k-aufmass", btoa("%PDF aufmass"));
    await h.change((d) => {
      // wie features/dnd/targets.tsx `storeAndAttach`: im Eingangsordner angelegt, im selben Schritt „zuerst in Microsoft 365“
      const f = createFile(d, { rootId: projectRootId(P), parentId: null, name: "Aufmass.pdf", content: { type: "blob", key: "k-aufmass" }, size: 12, mime: "application/pdf" });
      markCloudFirst(d, [f.id]);
      attachFilesToTask(d, t.id, [f.id]);
    });
    await flushAll(h);
    expect(refs(h, t)).toHaveLength(1);
    expect(att(h, t)).toMatchObject({ inM365: true });
    expect(att(h, t).error).toBeUndefined();
    expect(hints(t)).toEqual([]);
  }, 60_000);
});

let img429: IncomingImage;
beforeEach(async () => void (img429 = await image("drossel")));
