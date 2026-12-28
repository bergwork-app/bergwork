// #378 Rückmeldung 21.12.2026 (Protokoll 0.1.93): in einem Microsoft 365 scheiterte seit dem 17.12. jede Upload-Sitzung im
// Laufwerk mit 400 invalidRequest – mit und ohne `fileSize` –, der einfache PUT in denselben Ordner ging. Aufgabenbilder
// über 4 MB und Chat-/Kanal-Anhänge kamen nie an („von Microsoft 365 abgelehnt“, „Nicht in Teams übernommen“).
// Hier mit erfundenen Daten: der Mock lehnt jede Upload-Sitzung so ab. Erwartet: einfacher PUT bis 250 MB (Graph-Doku
// driveitem-put-content), ab der zweiten Datei im Laufwerk ohne neuen Versuch, Protokoll mit Graph-Fehler, ohne Namen.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sendChat } from "../domain/chat";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { placeTaskImage, type IncomingImage } from "../domain/task-images";
import type { Attachment, ID, State, Task } from "../domain/types";
import { onAppLog } from "../platform/applog";
import { getHinweise } from "../platform/hinweise";
import { getTransfers, resetTransfers } from "../platform/transfers";
import * as exec from "./exec";
import { createMockGraph } from "./mock/server";
import type { Json } from "./mock/store";
import { harness } from "./testing";

type H = Awaited<ReturnType<typeof harness>>;
const FLORIAN = seed().people.find((p) => p.id === "u-tobias")!.email;
const P = "p-uferbogen";
const PROJECT = "p-sonnenhain";
/** Name, der nie im Protokoll stehen darf */
const GEHEIM = "Erfundener Bauherr";

/** wie im Büro: jede Upload-Sitzung 400 invalidRequest, mit innerError (so liefert Graph sie) */
const refuse = (h: H) =>
  h.mock.inject({
    method: "POST",
    path: /createUploadSession/,
    status: 400,
    times: 10_000,
    body: {
      error: {
        code: "invalidRequest",
        message: `Invalid request for '${GEHEIM}.zip'`,
        innerError: {
          code: "invalidArgument",
          message: "Invalid argument",
          "request-id": "0f0e-erfunden",
          date: "2026-12-21T11:09:58",
        },
      },
    },
  });
const sessions = (h: H) =>
  h.mock
    .allRequests()
    .filter((r) => r.method === "POST" && /createUploadSession/.test(r.path))
    .length;

let lines: string[] = [];
let untap: (() => void) | undefined;
beforeEach(() => {
  resetTransfers();
  // wie nach einem App-Neustart (fehlt vor #378 – die Rotprobe scheitert dann am Verhalten, nicht am Import)
  (exec as { forgetRefusedSessions?: () => void }).forgetRefusedSessions?.();
  lines = [];
  untap?.();
  untap = onAppLog((_l, text) => void lines.push(text));
});
afterEach(() => untap?.());

async function resume(h: H) {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const fehler = () =>
  getTransfers().filter((t) => t.state === "error" || t.error);
const keinName = () => {
  for (const l of lines) {
    expect(l).not.toContain(GEHEIM);
    expect(l).not.toContain("Erfundene");
  }
};

// ---------------------------------------------------------------- Aufgabenbild über 4 MB

const desktop = {
  localSync: (s: State) =>
    new Set<ID>(
      s.fileRoots
        .filter(
          (r) =>
            r.kind === "project" && r.storage && r.storage.kind !== "network",
        )
        .map((r) => r.id),
    ),
};
const blobs = new Map<string, string>();
const blob = async (key: string) => blobs.get(key) ?? null;
async function image(seedText: string, size: number): Promise<IncomingImage> {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1)
    bytes[i] = (i * 31 + seedText.charCodeAt(i % seedText.length)) & 0xff;
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const key = `img-${sha.slice(0, 40)}`;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  blobs.set(key, btoa(bin));
  return {
    name: "image.png",
    mime: "image/png",
    size,
    sha,
    content: { type: "blob", key },
  };
}
async function newTask(h: H, title: string): Promise<Task> {
  await h.change(
    (d) => void addTask(d, { projectId: P, title, assigneeIds: [d.me] }),
  );
  await resume(h);
  return h.store.getState().tasks.find((x) => x.title === title)!;
}
function pngs(h: H): { name: string; size: number }[] {
  const out: { name: string; size: number }[] = [];
  for (const d of h.mock.tenant.drives.values())
    for (const item of d.items.values())
      if (/\.png$/i.test(item.name) && !(item as Json).deleted)
        out.push({ name: item.name, size: item.content ? atob(item.content).length : 0 });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

describe("#378 Upload-Sitzung im Laufwerk immer 400: Aufgabenbild über 4 MB", () => {
  it("kommt per einfachem PUT an, ohne Fehler; zweites Bild ohne neuen Sitzungsversuch; Protokoll mit Graph-Fehler, ohne Namen", async () => {
    const h = await harness({
      mock: createMockGraph({}),
      user: FLORIAN,
      blob,
      ...desktop,
    });
    refuse(h);
    const t = await newTask(h, `${GEHEIM} Foto`);
    {
      const img = await image("erstes", 5_000_000);
      await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    }
    await resume(h);
    expect(pngs(h)).toEqual([
      { name: `${GEHEIM} Foto 1.png`, size: 5_000_000 },
    ]);
    const a = h.store.getState().tasks.find((x) => x.id === t.id)!
      .attachments![0]!;
    expect(
      h.store.getState().files.find((f) => f.id === a.fileId)!.graph?.id,
      "in SharePoint angelegt",
    ).toBeTruthy();
    expect(fehler()).toEqual([]);
    expect(sessions(h), "mit und ohne fileSize").toBe(2);
    expect(
      lines.some((l) =>
        /\[upload\] aufgaben: createUploadSession 400 auch ohne fileSize – code invalidRequest, Text „Invalid request for ‹…›“, innerError invalidArgument: Invalid argument, request-id 0f0e-erfunden; Laufwerk \S+: bis zum Neustart einfacher PUT bis 250 MB/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(
      lines.some((l) =>
        /\[upload\] aufgaben: createUploadSession 400 mit fileSize – .*Pfadtiefe \d+/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(
      lines.some((l) =>
        /\[upload\] aufgaben: hochgeladen per PUT \(Upload-Sitzung abgelehnt\) – 4883 kB/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);

    // zweites Bild derselben App-Sitzung: gleich der PUT, keine zwei 400 mehr
    const before = sessions(h);
    {
      const img = await image("zweites", 6_000_000);
      await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    }
    await resume(h);
    expect(pngs(h).map((x) => x.size)).toEqual([5_000_000, 6_000_000]);
    expect(sessions(h) - before, "kein neuer Sitzungsversuch").toBe(0);
    expect(
      lines.some((l) =>
        /\[upload\] aufgaben: hochgeladen per PUT \(Upload-Sitzungen im Laufwerk abgelehnt, gemerkt\) – 5859 kB/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(fehler()).toEqual([]);
    keinName();
    expect(h.mock.violations).toEqual([]);
  }, 120_000);

  it("nach App-Neustart wird die Upload-Sitzung wieder probiert – nimmt Microsoft sie dann an, in Stücken", async () => {
    const h = await harness({
      mock: createMockGraph({}),
      user: FLORIAN,
      blob,
      ...desktop,
    });
    refuse(h);
    const t = await newTask(h, "Neustart Foto");
    {
      const img = await image("vorher", 5_000_000);
      await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    }
    await resume(h);
    expect(pngs(h)).toHaveLength(1);
    h.mock.clearInjections();
    exec.forgetRefusedSessions();
    const before = sessions(h);
    {
      const img = await image("nachher", 5_000_000);
      await h.change((d) => void placeTaskImage(d, t.id, img, "paste", "Bild"));
    }
    await resume(h);
    expect(pngs(h)).toHaveLength(2);
    expect(sessions(h) - before).toBe(1);
    expect(
      lines.some((l) =>
        /\[upload\] aufgaben: hochgeladen per Upload-Sitzung – 4883 kB/.test(l),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(fehler()).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------- Kanal-Anhang

const zip = (id: string, name: string, size: number): Attachment => {
  const text = "x".repeat(size);
  return {
    id,
    name,
    mime: "application/zip",
    size,
    content: { type: "text", text },
  };
};

describe("#378 Upload-Sitzung im Laufwerk immer 400: Kanal-Anhang", () => {
  it("ZIP über 4 MB kommt an, ohne Fehlermeldung; der zweite Anhang ohne neuen Sitzungsversuch; belegter Name → „(2)“", async () => {
    const h = await harness();
    refuse(h);
    const ch = h.store
      .getState()
      .channels.find((c) => c.projectId === PROJECT)!;
    let mid: string | null = null;
    await h.change(
      (d) =>
        void (mid = sendChat(d, ch.id, "Unterlagen", {
          attachments: [zip("att-1", `${GEHEIM}.zip`, 5 * 1024 * 1024 + 7)],
        })),
    );
    await resume(h);
    const m = h.store.getState().chat.find((x) => x.id === mid)!;
    expect(m.sendError).toBeUndefined();
    expect(m.graph?.id, "in Teams angekommen").toBeTruthy();
    expect(sessions(h)).toBe(2);
    expect(
      lines.some((l) =>
        /\[upload\] chat: createUploadSession 400 auch ohne fileSize – code invalidRequest/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(
      lines.some((l) =>
        /\[upload\] chat: hochgeladen per PUT \(Upload-Sitzung abgelehnt\) – 5120 kB/.test(
          l,
        ),
      ),
      lines.join("\n"),
    ).toBe(true);
    expect(
      getHinweise().filter((x) =>
        /chat/.test(String((x as { bereich?: string }).bereich ?? "")),
      ),
    ).toEqual([]);

    // derselbe Name noch einmal (anderer Inhalt): nicht überschrieben, „(2)“ – und kein neuer Sitzungsversuch
    const before = sessions(h);
    let mid2: string | null = null;
    await h.change(
      (d) =>
        void (mid2 = sendChat(d, ch.id, "Nachtrag", {
          attachments: [zip("att-2", `${GEHEIM}.zip`, 6 * 1024 * 1024)],
        })),
    );
    await resume(h);
    const m2 = h.store.getState().chat.find((x) => x.id === mid2)!;
    expect(m2.sendError).toBeUndefined();
    expect(m2.graph?.id).toBeTruthy();
    expect(sessions(h) - before).toBe(0);
    const names = [...h.mock.tenant.drives.values()]
      .flatMap((d) => [...d.items.values()])
      .filter((i) => i.name.startsWith(GEHEIM) && !(i as Json).deleted)
      .map((i) => i.name)
      .sort();
    expect(names).toEqual([`${GEHEIM} (2).zip`, `${GEHEIM}.zip`]);
    keinName();
    expect(h.mock.violations).toEqual([]);
  }, 120_000);
});
