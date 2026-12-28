// Vertragstest Bilder an Aufgaben (#300, Rückmeldung 03.12.2026: Notizen an Aufgaben sollen Bilder aufnehmen).
// Wie Planner und Teams: ein eingefügtes oder gezogenes Bild wird eine Datei im Projektordner (Eingangsordner) und hängt
// als Verweis an der Planner-Aufgabe bzw. als Anhang an der To-Do-Aufgabe. Geprüft gegen den Mock-Graph: genau eine
// Datei, genau ein Verweis, auch bei wiederholtem Einfügen, Fehler beim Hochladen, offline und nach einem Neustart.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { fileBase, imageAttachments, isImageAttachment, placeTaskImage, type IncomingImage, type PlacedImage } from "../domain/task-images";
import { getTransfers, resetTransfers } from "../platform/transfers";
import { getHinweise } from "../platform/hinweise";
import type { State, Task } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { refKey, refUrl } from "./task-attachments";
import type { Json } from "./mock/store";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 10 && h.sync.queue.size; i += 1) await h.sync.flush();
};
afterAll(() => dumpRequests());
beforeEach(() => resetTransfers());

/** Web/Handy: jede Ablage wird über Microsoft 365 geführt, Dateien lädt die App hoch (graph/boot.ts `onlineRoots`) */
const web = { onlineRoots: (s: State) => new Set(s.fileRoots.filter((r) => r.storage).map((r) => r.id)) };

/** Gerätespeicher der Bilder (IndexedDB-Schlüssel → Base64), geteilt über Neustarts */
const blobs = new Map<string, string>();
const blob = async (key: string) => blobs.get(key) ?? null;

/** Bild wie aus der Zwischenablage (`image.png`): Inhalt im Gerätespeicher, Prüfsumme wie features/tasks/pasteImages.ts */
async function image(text: string, name = "image.png"): Promise<IncomingImage> {
  const bytes = new TextEncoder().encode(`\u0089PNG ${text}`);
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `img-${sha.slice(0, 40)}`;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  blobs.set(key, btoa(bin));
  return { name, mime: "image/png", size: bytes.length, sha, content: { type: "blob", key } };
}

async function paste(h: H, taskId: string, img: IncomingImage, how: "paste" | "drop" = "paste", flush = true): Promise<PlacedImage> {
  let out: PlacedImage = { kind: "none" };
  await h.change((d: State) => void (out = placeTaskImage(d, taskId, img, how, "Bild")));
  if (flush) await flushAll(h);
  return out;
}

/** wieder online bzw. nach dem Neustart: wartende Aufträge sofort statt nach ihrer Pause */
async function resume(h: H) {
  for (let i = 0; i < 5 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

async function newTask(h: H, title: string): Promise<Task> {
  await h.change((d) => void addTask(d, { projectId: P, title, assigneeIds: [d.me] }));
  await flushAll(h);
  const t = h.store.getState().tasks.find((x) => x.title === title)!;
  expect(t.graph?.id, "in Planner angelegt").toBeTruthy();
  return t;
}

/** Bilddateien im Mock-Mandanten (alle Ablagen), mit Ordnerpfad */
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
const refs = (h: H, t: Task) => Object.entries(((h.mock.tenant.details.get(t.graph!.id) as Json).references ?? {}) as Json).filter(([, v]) => v).map(([k, v]) => ({ url: refUrl(k), alias: (v as Json).alias as string }));
const diag = (h: H) =>
  JSON.stringify({
    ops: h.sync.queue.ops.map((o) => `${o.kind}:${o.paused ?? ""}:${o.error ?? ""}`),
    log: h.store.getState().sync.slice(-6).map((e) => e.text),
    writes: h.mock.allRequests().filter((r) => r.method !== "GET").slice(-8).map((r) => `${r.method} ${decodeURIComponent(r.path)}`),
  });
const atts = (h: H, id: string) => h.store.getState().tasks.find((x) => x.id === id)?.attachments ?? [];

describe("Planner: eingefügtes Bild = eine Datei im Projektordner + ein Verweis", () => {
  it("Strg+V: Datei „Aufgabentitel 1.png“ im Eingangsordner, Verweis in Planner; dasselbe Bild noch einmal → nichts doppelt; ein anderes → „… 2.png“", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...web });
    const t = await newTask(h, "Riss Nordwand: prüfen");
    const a = await image("riss");
    expect(await paste(h, t.id, a)).toMatchObject({ kind: "file", name: "Riss Nordwand prüfen 1.png" });
    expect(pngs(h), diag(h)).toHaveLength(1);
    expect(pngs(h)[0]).toMatch(/Eingang\/Riss Nordwand prüfen 1\.png$/);
    expect(refs(h, t)).toHaveLength(1);
    expect(refs(h, t)[0]!.alias).toBe("Riss Nordwand prüfen 1.png");
    expect(refs(h, t)[0]!.url.endsWith(encodeURIComponent("Riss Nordwand prüfen 1.png"))).toBe(true);
    expect(atts(h, t.id)).toMatchObject([{ inM365: true, sha: a.sha }]);
    expect(atts(h, t.id)[0]!.error).toBeUndefined();

    // dasselbe Bild noch einmal (Strg+V doppelt, nach dem Abgleich): keine zweite Datei, kein zweiter Verweis
    expect((await paste(h, t.id, await image("riss"))).kind).toBe("dup");
    await h.pull();
    expect((await paste(h, t.id, await image("riss"))).kind).toBe("dup");
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);

    // anderes Bild: nächste Nummer
    expect(await paste(h, t.id, await image("zweites"))).toMatchObject({ kind: "file", name: "Riss Nordwand prüfen 2.png" });
    expect(pngs(h)).toHaveLength(2);
    expect(refs(h, t).map((r) => r.alias).sort()).toEqual(["Riss Nordwand prüfen 1.png", "Riss Nordwand prüfen 2.png"]);
    // Fortschritt in der Übertragungsliste, still (klappt die Liste nicht auf), fertig
    expect(getTransfers().filter((x) => x.kind === "upload" && x.name.startsWith("Riss Nordwand")).map((x) => `${x.state}:${!!x.quiet}`)).toEqual(["done:true", "done:true"]);
    expect(h.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("aus dem Explorer gezogen: sprechender Name bleibt, Allerweltsname bekommt den Aufgabentitel", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...web });
    const t = await newTask(h, "Ortstermin");
    expect(await paste(h, t.id, await image("a", "Nordwand Detail.png"), "drop")).toMatchObject({ kind: "file", name: "Nordwand Detail.png" });
    expect(await paste(h, t.id, await image("b", "image.png"), "drop")).toMatchObject({ kind: "file", name: "Ortstermin 1.png" });
    expect(refs(h, t).map((r) => r.alias).sort()).toEqual(["Nordwand Detail.png", "Ortstermin 1.png"]);
  }, 60_000);

  it("Hochladen abgelehnt: Fehler in der Übertragungsliste und als Hinweis, kein Verweis; „Erneut versuchen“ → genau eine Datei, ein Verweis", async () => {
    const block = { on: true };
    const h = await harness({
      mock: createMockGraph({}),
      user: FLORIAN,
      blob,
      ...web,
      wrapFetch: (f) =>
        (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (block.on && /\.png:\/(content|createUploadSession)/.test(decodeURIComponent(url))) return new Response(JSON.stringify({ error: { code: "accessDenied", message: "denied" } }), { status: 403, headers: { "content-type": "application/json" } });
          return f(input, init);
        }) as typeof fetch,
    });
    const t = await newTask(h, "Fassade");
    await paste(h, t.id, await image("fassade"));
    expect(pngs(h)).toEqual([]);
    expect(refs(h, t)).toEqual([]);
    expect(getTransfers().find((x) => x.name === "Fassade 1.png")).toMatchObject({ kind: "upload", state: "error" });
    const hint = getHinweise().find((x) => x.bereich === "dateien");
    expect(hint, JSON.stringify(getHinweise().map((x) => x.key))).toBeDefined();
    expect(atts(h, t.id)[0]!.inM365).toBeUndefined();

    block.on = false;
    hint!.erneut?.();
    // der Planner-Verweis wartete auf die Datei (versucht es sonst nach einer Minute erneut)
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t)).toHaveLength(1);
  }, 60_000);

  it("offline eingefügt: wartet in der Warteschlange, danach genau eine Datei und ein Verweis", async () => {
    const net = { off: true };
    const offline = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (net.off) throw new TypeError("Failed to fetch");
        return f(input, init);
      }) as typeof fetch;
    net.off = false;
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...web, wrapFetch: offline });
    const t = await newTask(h, "Dachrinne");
    net.off = true;
    await paste(h, t.id, await image("dach"), "paste", false);
    await paste(h, t.id, await image("dach"), "paste", false);
    expect(atts(h, t.id)).toHaveLength(1);
    expect(pngs(h)).toEqual([]);
    expect(h.sync.queue.ops.map((o) => o.kind).sort()).toContain("file.upload");
    net.off = false;
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    expect(refs(h, t).map((r) => r.alias)).toEqual(["Dachrinne 1.png"]);
  }, 60_000);

  it("Neustart vor dem Hochladen: Warteschlange und Bild überstehen ihn, danach genau eine Datei und ein Verweis", async () => {
    const mock = createMockGraph({});
    const net = { off: false };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (net.off) throw new TypeError("Failed to fetch");
        return f(input, init);
      }) as typeof fetch;
    const h = await harness({ mock, user: FLORIAN, blob, ...web, wrapFetch: wrap });
    const t = await newTask(h, "Kellerfenster");
    net.off = true;
    await paste(h, t.id, await image("keller"), "paste", false);
    expect(pngs(h)).toEqual([]);
    // App beendet: gespeicherter Stand + Warteschlange (Schlüsselspeicher) auf dem nächsten Start
    const again = await harness({ mock, user: FLORIAN, blob, ...web, initial: structuredClone(h.store.getState()), kv: h.kv });
    await resume(again);
    expect(pngs(again), diag(again)).toHaveLength(1);
    expect(refs(again, t).map((r) => r.alias)).toEqual(["Kellerfenster 1.png"]);
    // dasselbe Bild nach dem Neustart noch einmal: nichts doppelt
    expect((await paste(again, t.id, await image("keller"))).kind).toBe("dup");
    expect(pngs(again)).toHaveLength(1);
  }, 60_000);

  it("Bilder, die in Planner/Teams angehängt wurden, sind Vorschaubilder; PDF und Weblink bleiben in der Anhangsliste", async () => {
    const h = await harness({ mock: createMockGraph({}), user: FLORIAN, blob, ...web });
    const t = await newTask(h, "Gegenrichtung");
    const d = h.mock.tenant.details.get(t.graph!.id) as Json;
    d.references ??= {};
    d.references[refKey("https://contoso.sharepoint.com/sites/Projekte/Dokumente/Fotos/Handy 1.jpg")] = { alias: "Handy 1.jpg", type: "Other", previewPriority: " !" };
    d.references[refKey("https://contoso.sharepoint.com/sites/Projekte/Dokumente/Plan.pdf")] = { alias: "Plan.pdf", type: "Pdf", previewPriority: " !" };
    d.references[refKey("https://example.com/bild.jpg")] = { alias: "Webseite", type: "Other", previewPriority: " !" };
    await h.pull();
    const task = h.store.getState().tasks.find((x) => x.id === t.id)!;
    expect(task.attachments).toHaveLength(3);
    expect(imageAttachments(task).map((a) => a.name)).toEqual(["Handy 1.jpg"]);
    expect(task.attachments!.filter((a) => !isImageAttachment(a)).map((a) => a.name).sort()).toEqual(["Plan.pdf", "Webseite"]);
  }, 60_000);
});

describe("To Do (persönliches Konto)", () => {
  async function personal() {
    const h = await harness({ kind: "personal", blob, ...web });
    const t = h.store.getState().tasks.find((x) => x.graph?.extra?.todoListId && !x.deleted)!;
    const todo = () => {
      for (const u of h.mock.tenant.todo.values()) for (const l of u.lists.values()) if (l.tasks.has(t.graph!.id)) return l.tasks.get(t.graph!.id)!;
      throw new Error("To-Do-Aufgabe fehlt");
    };
    const todoAtts = () => ((todo()._attachments ?? []) as Json[]).map((a) => `${a.name}:${a.contentType}`);
    return { h, t, todoAtts };
  }

  it("mit Projektablage: Datei im Projektordner und To-Do-Anhang, wie das vorhandene Anhängen; zweimal → einmal", async () => {
    const { h, t, todoAtts } = await personal();
    await paste(h, t.id, await image("todo-a"));
    await paste(h, t.id, await image("todo-a"));
    expect(todoAtts()).toEqual([`${fileBase(t.title, "Bild")} 1.png:image/png`]);
    expect(pngs(h)).toHaveLength(1);
  }, 60_000);

  it("ohne Projektablage: direkt als To-Do-Anhang (keine Datei), zweimal → einmal, nach Neustart unverändert", async () => {
    const { h, t, todoAtts } = await personal();
    h.store.applyExternal((s) => void (s.fileRoots = s.fileRoots.filter((r) => !(r.kind === "project" && r.projectId === t.projectId))));
    expect(await paste(h, t.id, await image("todo-b"))).toMatchObject({ kind: "todo" });
    expect((await paste(h, t.id, await image("todo-b"))).kind).toBe("dup");
    expect(todoAtts()).toHaveLength(1);
    expect(todoAtts()[0]).toMatch(/ 1\.png:image\/png$/);
    expect(pngs(h)).toEqual([]);
    await h.pull();
    const mine = atts(h, t.id).filter(isImageAttachment);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ inM365: true, todo: { kind: "file" } });
    // Inhalt bleibt auf dem Gerät (Vorschaubild ohne Abruf), Prüfsumme gegen doppeltes Einfügen
    expect(mine[0]!.blob).toBeTruthy();
    expect(mine[0]!.sha).toBeTruthy();
    await flushAll(h);
    expect(todoAtts()).toHaveLength(1);
  }, 60_000);
});
